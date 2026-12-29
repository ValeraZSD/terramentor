// What may pass between the server and the screen teacher's Windows helper
// (desktop/helper/LiveHelper.cs). The helper has no port: the server starts
// it and they talk in lines of JSON over its standard input and output, each
// line one message whose `t` names its kind. A question carries a number `q`;
// its answer names it in `re`.
//
// Server to helper, and nothing else (the helper refuses any other kind too):
//   windows                       which windows could be watched
//   watch { id, epoch, labels, look }  watch one of them, with the strip's words and colours
//   unwatch                       stop watching: the strip and the marks go
//   state { state, epoch, link, muted, limit }  the session's state, for the strip and the pictures;
//                                 `limit`: paused at its spending limit
//   mark { mark, n }              draw a mark, placed on the picture numbered n; `mark.exact`: its place
//                                 was found there, so only a control that fits it takes it over
//   clear { id }                  take a mark away (none named: all)
//   caption { text }              the teacher's words, for the strip
//   quit
//
// Helper to server:
//   ready { v, key }              started; `key` is the pause key it will hold
//   windows { list }              [{ id, title, app, icon }]
//   watching { ok, app, title, key, why }
//   frame { epoch, n, w, h, jpeg }  a changed picture of the window, base64
//   marked { id, shown, element, box, why }  what was drawn, and on which control
//   press { what, via }           pause, resume, mute, unmute or stop, by the key or the strip
//   held { on }                   a password field has the focus: no pictures
//   target { state }              the window was closed, minimised or shown again
//   error { why }
//
// A refusal says why in a few words and never quotes the line: it can hold a
// window's title or the words on it, and refusals go to the log.

/** @type {readonly string[]} */
export const TO_HELPER = Object.freeze(['windows', 'watch', 'unwatch', 'state', 'mark', 'clear', 'caption', 'quit']);
/** @type {readonly string[]} */
export const FROM_HELPER = Object.freeze(['ready', 'windows', 'watching', 'frame', 'marked', 'press', 'held', 'target', 'error']);

/** The longest line the server writes to the helper (the helper drops longer ones too). */
export const MAX_LINE_TO_HELPER = 64 * 1024;
/** The longest line taken from the helper: a picture of at most 1600 px a side, as base64. */
export const MAX_LINE_FROM_HELPER = 4 * 1024 * 1024;

const MAX_EDGE = 4096;
const PRESSES = ['pause', 'resume', 'mute', 'unmute', 'stop'];
const VIAS = ['key', 'strip'];
const TARGET_STATES = ['gone', 'minimised', 'shown'];

/**
 * The strip's words, in English; the page sends them in the learner's
 * language. `{app}` is the watched program's name, `{key}` the pause key.
 */
export const STRIP_LABELS = Object.freeze({
    name: 'Screen teacher',
    connecting: 'Connecting to the teacher…',
    reconnecting: 'Reconnecting…',
    live: 'Sharing {app} with the teacher',
    paused: 'Paused: the teacher sees and hears nothing',
    limit: 'Paused at your spending limit. Resume allows more.',
    held: 'Hidden while you type a password',
    muted: 'Your microphone is off',
    keyHint: '{key} pauses',
    mute: 'Mute',
    unmute: 'Unmute',
    pause: 'Pause',
    resume: 'Resume',
    end: 'End',
});
const MAX_LABEL = 80;
const DEFAULT_ACCENT = '#0369a1';

/**
 * One message for the helper, as a line. Throws for a kind it does not take
 * or a line too long: neither is ever written.
 * @param {string} t @param {Record<string, unknown>} [fields]
 */
export function lineToHelper(t, fields = {}) {
    if (!TO_HELPER.includes(t)) throw new Error(`the helper takes no "${t}"`);
    const line = `${JSON.stringify({ ...fields, t })}\n`;
    if (Buffer.byteLength(line) > MAX_LINE_TO_HELPER) throw new Error(`a "${t}" line is longer than the helper takes`);
    return line;
}

class Refused extends Error { }
/** @returns {never} */
const refuse = (/** @type {string} */ why) => { throw new Refused(why); };

const isInt = (/** @type {unknown} */ v, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && /** @type {number} */ (v) >= min && /** @type {number} */ (v) <= max;
/** @param {unknown} v @param {number} max @param {string} what */
function text(v, max, what) {
    if (typeof v !== 'string') refuse(`${what} is not text`);
    if (/** @type {string} */ (v).length > max) refuse(`${what} is longer than ${max} characters`);
    return /** @type {string} */ (v);
}
/** @param {unknown} v @param {string} what */
function int(v, what, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!isInt(v, min, max)) refuse(`${what} is not a whole number from ${min} to ${max}`);
    return /** @type {number} */ (v);
}
/** @param {unknown} v @param {string} what */
function bool(v, what) {
    if (typeof v !== 'boolean') refuse(`${what} is not true or false`);
    return /** @type {boolean} */ (v);
}
/** @param {unknown} v @param {readonly string[]} allowed @param {string} what */
function oneOf(v, allowed, what) {
    if (typeof v !== 'string' || !allowed.includes(v)) refuse(`${what} is not one the server knows`);
    return /** @type {string} */ (v);
}
const isObject = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** @param {any} m */
function check(m) {
    switch (m.t) {
        case 'ready':
            return { t: 'ready', v: int(m.v, 'v', 1, 1000), key: m.key == null ? null : text(m.key, 40, 'key') };
        case 'windows': {
            if (!Array.isArray(m.list) || m.list.length > 200) refuse('list is not a list of at most 200 windows');
            const list = m.list.map((/** @type {any} */ w) => {
                if (!isObject(w)) refuse('a window is not an object');
                if (typeof w.id !== 'string' || !/^\d{1,20}$/.test(w.id)) refuse('a window id is not a handle');
                const icon = w.icon == null ? null : text(w.icon, 16 * 1024, 'icon');
                if (icon !== null && !BASE64.test(icon)) refuse('an icon is not base64');
                return { id: w.id, title: text(w.title, 300, 'title'), app: text(w.app, 120, 'app'), icon };
            });
            return { t: 'windows', re: int(m.re, 're'), list };
        }
        case 'watching':
            return {
                t: 'watching', re: int(m.re, 're'), ok: bool(m.ok, 'ok'),
                app: m.app == null ? '' : text(m.app, 120, 'app'), title: m.title == null ? '' : text(m.title, 300, 'title'),
                key: m.key == null ? null : text(m.key, 40, 'key'), why: m.why == null ? '' : text(m.why, 40, 'why'),
            };
        case 'frame': {
            const jpeg = text(m.jpeg, MAX_LINE_FROM_HELPER, 'jpeg');
            if (!jpeg || !BASE64.test(jpeg)) refuse('jpeg is not base64');
            return { t: 'frame', epoch: int(m.epoch, 'epoch'), n: int(m.n, 'n', 1), w: int(m.w, 'w', 1, MAX_EDGE), h: int(m.h, 'h', 1, MAX_EDGE), jpeg };
        }
        case 'marked': {
            let element = null;
            if (m.element != null) {
                if (!isObject(m.element)) refuse('element is not an object');
                element = { role: text(m.element.role, 40, 'element.role'), name: text(m.element.name, 120, 'element.name') };
            }
            let box = null;
            if (m.box != null) {
                if (!isObject(m.box)) refuse('box is not an object');
                box = { left: int(m.box.left, 'box', 0, 1000), top: int(m.box.top, 'box', 0, 1000), right: int(m.box.right, 'box', 0, 1000), bottom: int(m.box.bottom, 'box', 0, 1000) };
            }
            return { t: 'marked', re: int(m.re, 're'), id: text(m.id ?? '', 20, 'id'), shown: bool(m.shown, 'shown'), element, box, why: m.why == null ? '' : text(m.why, 40, 'why') };
        }
        case 'press':
            return { t: 'press', what: oneOf(m.what, PRESSES, 'what'), via: oneOf(m.via, VIAS, 'via') };
        case 'held':
            return { t: 'held', on: bool(m.on, 'on') };
        case 'target':
            return { t: 'target', state: oneOf(m.state, TARGET_STATES, 'state') };
        case 'error':
            return { t: 'error', re: m.re == null ? null : int(m.re, 're'), why: text(m.why ?? '', 200, 'why') };
    }
    return refuse('a kind the server does not take');
}

/**
 * One line from the helper: `{ msg }` with only the fields the kind has, or
 * `{ refused }` saying what was wrong with it, never what it held (for the log).
 * @param {string} line
 * @returns {{ msg: any, refused?: undefined } | { refused: string, msg?: undefined }}
 */
export function readHelperLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return { refused: 'not JSON' }; }
    if (!isObject(m)) return { refused: 'not a JSON object' };
    if (typeof m.t !== 'string' || !FROM_HELPER.includes(m.t)) return { refused: 'a kind the server does not take' };
    try { return { msg: check(m) }; } catch (e) {
        if (e instanceof Refused) return { refused: `a "${m.t}" with ${e.message}` };
        throw e;
    }
}

/**
 * The strip's words from the page: every key one the strip shows, every word
 * at most 80 characters; the ones left out are English. Null when anything
 * else was sent.
 * @param {unknown} v
 * @returns {Record<keyof typeof STRIP_LABELS, string> | null}
 */
export function readStripLabels(v) {
    if (v == null) return { ...STRIP_LABELS };
    if (!isObject(v)) return null;
    const out = { ...STRIP_LABELS };
    for (const [k, w] of Object.entries(/** @type {Record<string, unknown>} */ (v))) {
        if (!Object.hasOwn(STRIP_LABELS, k) || typeof w !== 'string' || !w.trim() || w.length > MAX_LABEL) return null;
        out[/** @type {keyof typeof STRIP_LABELS} */ (k)] = w;
    }
    return out;
}

/**
 * The page's theme, accent and text direction for the strip; anything not
 * understood falls back to light, the default accent and left to right.
 * @param {unknown} v
 */
export function readLook(v) {
    const o = isObject(v) ? /** @type {Record<string, unknown>} */ (v) : {};
    return {
        theme: o.theme === 'dark' ? 'dark' : 'light',
        accent: typeof o.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.accent) ? o.accent.toLowerCase() : DEFAULT_ACCENT,
        dir: o.dir === 'rtl' ? 'rtl' : 'ltr',
    };
}
