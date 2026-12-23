// The one writer of a client setting: `PUT /api/settings/:key` (routes/settings.js) and
// a change the assistant makes or prepares (server/settingChanges.js) both come here,
// so a value is judged by the same rules and the same things happen after it,
// whoever asked. A refusal is a KeyedError with its HTTP status.

import db from './database.js';
import { isSecretSettingKey } from './auth.js';
import { SettingValueError, settingSpec } from './settingsSchema.js';
import { extension } from './extension.js';
import { invalidateActivityLogSetting } from './activityLog.js';
import { ICON_SETTING_KEYS } from './iconArt.js';
import { refreshDesktopIcon } from './desktopIcon.js';
import { currentAppIcon } from './appIconSettings.js';
import { scheduleSearchWords } from './searchWords.js';
import { scheduleWordListResume } from './wordListDeck.js';
import { statusError } from './clientError.js';
import { webSearchEnabled, webSearchTurnedOff } from './webContext.js';
import { forgetRemovedLines } from './rememberLine.js';

/** The settings that decide which model answers (`getAISettings`). */
const AI_MODEL_KEYS = ['ai_enabled', 'ai_provider', 'ai_model', 'ai_openai_model', 'ai_openai_base_url', 'ai_ollama_url'];

/**
 * The value as it would be stored, or a refusal thrown. Writes nothing.
 * @param {string} key
 * @param {unknown} value
 * @param {{ owner?: boolean }} [who] `owner`: this computer, or the password (auth.js `ownerPresent`)
 * @returns {string}
 */
export function checkSetting(key, value, { owner = false } = {}) {
    // Secrets are managed only through their own endpoints (/api/auth/*, and
    // /api/ai/key for the provider key), so a client can't overwrite the
    // password hash, the session secret or the key here.
    if (isSecretSettingKey(key)) throw statusError(403, 'This setting is managed via the security or AI settings');
    // Only what server/settingsSchema.js lists as the client's, in the shape its
    // reader expects. An unknown name is refused, so a new row the server reads
    // must be decided there, never inherit "any client may write it".
    const spec = settingSpec(key);
    if (!spec) throw statusError(400, 'No such setting');
    if (spec.writable !== 'client' || !spec.validate) throw statusError(403, 'This setting is written by the app itself');
    // Where the app sends prompts and documents is the computer's to decide,
    // like quitting or updating it: a device let in without the password
    // reads these and changes the rest, not these.
    if (spec.sensitivity === 'network' && !owner) throw statusError(403, 'Only on the computer itself, or with the password');
    // An extension may keep rows of its own out of this writer (server/extension.js `settingRefusal`).
    const refusal = extension().settingRefusal?.(spec, key);
    if (refusal) throw statusError(403, String(refusal));
    try {
        return spec.validate(value);
    } catch (e) {
        if (e instanceof SettingValueError) throw Object.assign(e, { status: 400 });
        throw e;
    }
}

/** What has to happen once a row holds something else. */
function afterWrite(key) {
    // Pointing the app somewhere by hand (the welcome screen does) ends any
    // protocol a saved connection forced: a ChatGPT plan's format left behind
    // would send an OpenAI key's requests through the plan's route.
    if (key === 'ai_provider' || key === 'ai_openai_base_url') {
        db.prepare("DELETE FROM settings WHERE key = 'ai_api_format'").run();
    }
    // Requests still waiting to go to the web stay unsent, even if it is turned on again.
    if (key === 'ai_web_search' && !webSearchEnabled()) webSearchTurnedOff();
    // A line taken out of About you is gone from where Add kept it too.
    if (key === 'user_profile') forgetRemovedLines();
    // The log reads its own switch through a cache, so the switch has to say
    // when it moved. (Before any log line about the change, so turning it ON
    // records that it was turned on and turning it OFF records nothing.)
    if (key === 'activity_log_enabled') invalidateActivityLogSetting();
    // A model connected or changed: courses still without search words (or
    // that the last model gave up on) are asked now, not at the next start.
    // Word lists that waited for a model get their meanings and sentences.
    if (AI_MODEL_KEYS.includes(key)) { scheduleSearchWords(); scheduleWordListResume(); }
    // The three icon rows also own a file: on a packaged Windows install the tray
    // and shortcuts draw `<install>/Terramentor.ico`, so changing the icon must
    // rewrite it. Not awaited, so rasterising does not delay the answer; it
    // cannot throw (`desktopIcon.js` returns its failures).
    if (Object.values(ICON_SETTING_KEYS).includes(key)) void refreshDesktopIcon(currentAppIcon());
}

/**
 * Judge and store one setting. Returns the value as stored.
 * @param {string} key
 * @param {unknown} value
 * @param {{ owner?: boolean }} [who]
 */
export function writeSettingChecked(key, value, who = {}) {
    const stored = checkSetting(key, value, who);
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, stored);
    afterWrite(key);
    return stored;
}

/**
 * Put a row back to what it held, `null` meaning it was never written: a row left
 * at today's default would stop following the default when a release changes it.
 * @param {string} key
 * @param {string | null} value
 * @param {{ owner?: boolean }} [who]
 */
export function restoreSetting(key, value, who = {}) {
    if (value !== null) { writeSettingChecked(key, value, who); return; }
    // The same refusals as a write; the value judged is the one there now.
    const now = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    if (now === undefined) return;
    checkSetting(key, now, who);
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    afterWrite(key);
}
