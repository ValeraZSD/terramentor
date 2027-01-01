// Counting the copies in use (docs/SECURITY.md, "Anonymous statistics").
//
// On a day somebody opens the app, this copy may send one small message to our
// own server, which adds it to its totals and drops it. The message has no ID:
// this copy remembers by itself when it was counted, in `install-count.json`
// beside the library, and says only what the totals need, such as "the first
// opening this month".
//
// Nothing is sent before the person was told, or said yes where the law wants a
// yes (`asksFirst`); never from a checkout, a build somebody made themselves, a
// hosted site or a CI machine (`countable`); and there is no timer, so an app
// nobody has open makes no connection.
//
// The memory is a file, not settings rows: a library restored from a backup or
// copied to another computer must not bring back a count, or undo a "no".

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { PRIVATE_FILE_MODE } from './privateFiles.js';

/** Counting starts on this day; before it nothing is asked, shown or sent. */
export const COUNT_FROM = '2027-02-05';
/** The one address the message goes to. */
export const COUNT_URL = 'https://learn.terramentor.com/site/count';
/** "Opened again this many days after its first day": each is said once. */
const MARKS = [1, 7, 30, 90, 365];
/** After a message that did not arrive, the wait before the next try. */
const RETRY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Days, weeks and months are UTC, as the server's totals are.
const dayOf = (/** @type {number} */ ms) => new Date(ms).toISOString().slice(0, 10);
const monthOf = (/** @type {string} */ day) => day.slice(0, 7);
const daysBetween = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
/** The Monday a day's week started on. */
const weekOf = (/** @type {string} */ day) => dayOf(Date.parse(day) - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS);

/**
 * Where a count like this needs a yes first: the EU and EEA countries whose law
 * has no exception for statistics, or whose regulator reads it as needing
 * consent (Spain's has an exception, for a closed list this count is not on). In
 * the Netherlands, France and Italy, and outside the EEA, telling people and
 * letting them switch it off is enough.
 */
const ASK_COUNTRIES = new Set(['AT', 'AX', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'GR', 'HR', 'HU', 'IE', 'IS', 'LI', 'LT', 'LU', 'LV', 'MT', 'NO', 'PL', 'PT', 'RO', 'SE', 'SI', 'SJ', 'SK']);
const ASK_ZONES = new Set([
    ...['Athens', 'Berlin', 'Bratislava', 'Brussels', 'Bucharest', 'Budapest', 'Busingen', 'Copenhagen', 'Dublin', 'Helsinki', 'Lisbon', 'Ljubljana', 'Luxembourg',
        'Madrid', 'Malta', 'Mariehamn', 'Nicosia', 'Oslo', 'Prague', 'Riga', 'Sofia', 'Stockholm', 'Tallinn', 'Vaduz', 'Vienna', 'Vilnius', 'Warsaw', 'Zagreb'].map(city => `Europe/${city}`),
    'Africa/Ceuta', 'Arctic/Longyearbyen', 'Asia/Famagusta', 'Asia/Nicosia', 'Atlantic/Azores', 'Atlantic/Canary', 'Atlantic/Jan_Mayen', 'Atlantic/Madeira', 'Atlantic/Reykjavik',
]);

/**
 * Whether the app must ask before it counts, from what the page knows about the
 * place: its time zone, and the regions of its languages (`languages` is the
 * Accept-Language header). Either one is enough (a computer in Brussels or
 * Copenhagen can report Paris), and a zone that names no place (UTC) asks. Used
 * here only; the place is never sent.
 * @param {{ zone?: unknown, languages?: string }} place
 */
export function asksFirst({ zone, languages = '' } = {}) {
    if (typeof zone !== 'string' || !zone.includes('/') || zone.startsWith('Etc/')) return true;
    return ASK_ZONES.has(zone) || languages.split(',').some(tag => {
        try {
            return ASK_COUNTRIES.has(new Intl.Locale(tag.split(';')[0].trim()).region ?? '');
        } catch { return false; }
    });
}

/**
 * Whether this copy is one to count: a released desktop app or the released
 * Docker image (the release workflow marks both). Not one `extended` by a site
 * that runs it for others (server/extension.js).
 * @param {{ deployment: string, build: { release?: unknown } | null, extended: boolean, env: Record<string, string | undefined>, day: string }} copy
 */
export function countable({ deployment, build, extended, env, day }) {
    const released = deployment === 'desktop' ? build?.release === true
        : deployment === 'docker' && env.TERRAMENTOR_RELEASE === '1';
    return released && !extended && !env.CI && day >= (env.TERRAMENTOR_COUNT_FROM || COUNT_FROM);
}

/**
 * The system in one word and its major version. A container says only that it is
 * one: what it runs on is not ours to look up.
 * @param {{ deployment: string, platform: string, release?: string, macos?: string | null }} computer
 */
export function systemName({ deployment, platform, release = '', macos = null }) {
    if (deployment === 'docker') return 'Docker';
    // Windows 11 still calls itself 10.0; its builds start at 22000.
    if (platform === 'win32') return Number(release.split('.')[2]) >= 22000 ? 'Windows 11' : 'Windows 10';
    if (platform === 'darwin') return macos ? `macOS ${macos.split('.')[0]}` : 'macOS';
    return platform === 'linux' ? 'Linux' : 'other';
}

/** The version without the build: one night's build has few copies. @param {string} version */
export function versionName(version) {
    const m = /^(\d+\.\d+\.\d+)(-nightly)?/.exec(version);
    return m ? m[1] + (m[2] ?? '') : 'other';
}

/**
 * What this copy remembers.
 * @typedef {object} CountMemory
 * @property {boolean} [earlier] it was in use before it could be counted
 * @property {string} [first] the first day it was counted
 * @property {string} [last] the last day it was counted
 * @property {number[]} [marks] which of MARKS were said
 * @property {boolean} [asked] a window was opened where a yes is needed, so one is needed everywhere
 * @property {string} [told] when the line about counting first came on the screen, or 'done' once it was read or answered
 * @property {'on' | 'off'} [choice] what the person chose
 */

/**
 * The message for `day`, and what to remember once it has arrived. The version,
 * system, chip and language go once a month: the totals use them only then.
 * @param {CountMemory} memory
 * @param {string} day
 * @param {Record<string, string>} details
 */
function messageFor(memory, day, details) {
    const { first = day, last, marks = [] } = memory;
    const passed = MARKS.filter(m => !marks.includes(m) && daysBetween(first, day) >= m);
    const newThisMonth = !last || monthOf(last) !== monthOf(day);
    return {
        message: {
            first: !memory.first,
            newThisWeek: !last || weekOf(last) !== weekOf(day),
            newThisMonth,
            openedAfterDays: passed,
            ...(!memory.first || passed.length ? { since: memory.earlier ? 'earlier' : monthOf(first) } : {}),
            ...(newThisMonth ? details : {}),
        },
        next: { ...memory, first, last: day, marks: [...marks, ...passed] },
    };
}

/**
 * What the page says about itself: its time zone, its languages (the
 * Accept-Language header) and the one the app is read in.
 * @typedef {{ zone?: string, languages?: string, language: string }} Place
 */

/**
 * The counter of one copy.
 * @param {object} deps
 * @param {string} deps.file where this copy remembers
 * @param {Record<string, string | undefined>} deps.env
 * @param {() => number} [deps.now]
 * @param {() => { version: string, system: string, chip: string }} deps.details
 * @param {() => boolean} deps.mayCount `countable`, for this copy today
 * @param {() => boolean} deps.welcomed whether the first-run screens are over
 * @param {(message: object, stillOn: () => void) => Promise<number>} deps.post
 *   sends it and resolves to the HTTP status; calls `stillOn` just before the
 *   connection, which throws once counting was switched off
 */
export function createInstallCount({ file, env, now = Date.now, details, mayCount, welcomed, post }) {
    /** @type {Promise<void> | null} */
    let sending = null;
    let notBefore = 0;
    const byEnvironment = /^(off|no|false|0)$/i.test(env.TERRAMENTOR_COUNT?.trim() ?? '') || !/^(|no|false|0)$/i.test(env.DO_NOT_TRACK?.trim() ?? '');

    /** @returns {CountMemory | null} null when there is no file yet */
    const read = () => {
        try {
            const kept = JSON.parse(readFileSync(file, 'utf8'));
            if (kept && typeof kept === 'object' && !Array.isArray(kept)) return kept;
        } catch (err) {
            if (/** @type {{ code?: string }} */ (err).code === 'ENOENT') return null;
        }
        // A file that is there and cannot be read may have held a "no".
        return { choice: 'off' };
    };
    /** @param {CountMemory} memory */
    const write = (memory) => {
        try {
            const tmp = `${file}.${process.pid}.tmp`;
            writeFileSync(tmp, JSON.stringify(memory), { mode: PRIVATE_FILE_MODE });
            renameSync(tmp, file);
            return true;
        } catch { return false; }
    };
    /** @param {CountMemory | null} memory @param {Place} place */
    const needsYes = (memory, place) => !!memory?.asked || asksFirst(place);
    /** @param {CountMemory | null} memory @param {Place} place */
    const isOn = (memory, place) => !byEnvironment && (memory?.choice === 'on' || (memory?.choice !== 'off' && !needsYes(memory, place)));

    /** @param {Place} place */
    function status(place) {
        if (!mayCount()) return { counts: false };
        const memory = read();
        const open = !byEnvironment && !memory?.choice;
        return {
            counts: true,
            on: isOn(memory, place),
            byEnvironment,
            ask: open && needsYes(memory, place) ? 'question' : open && memory?.told !== 'done' ? 'notice' : null,
            details: details(),
        };
    }

    /** @param {Place} place */
    function sendIfDue(place) {
        if (sending || !mayCount() || !welcomed() || now() < notBefore) return;
        const memory = read();
        const day = dayOf(now());
        const allowed = () => {
            const m = read();
            // A line nobody answered counts as read a day later: time to turn it off.
            const told = m?.told === 'done' || now() - Date.parse(m?.told ?? '') >= DAY_MS;
            return isOn(m, place) && (m?.choice === 'on' || told);
        };
        // `last` is tomorrow when the clock was set back over midnight, as two
        // systems on one computer can do.
        const counted = memory?.last && [0, 1].includes(daysBetween(day, memory.last));
        // Written once before anything is sent: a copy that cannot remember
        // would count itself at every opening.
        if (!memory || counted || !allowed() || !write(memory)) return;
        const { message, next } = messageFor(memory, day, { ...details(), language: place.language });
        sending = post(message, () => { if (!allowed()) throw new Error('counting was switched off'); })
            .then(code => {
                if (code < 200 || code > 299) throw new Error(`HTTP ${code}`);
                // What the person pressed meanwhile stands.
                const { asked, told, choice } = read() ?? {};
                write({ ...next, asked, told, choice });
            })
            .catch(() => { notBefore = now() + RETRY_MS; })
            .finally(() => { sending = null; });
    }

    /** @param {(memory: CountMemory) => CountMemory} change */
    function remember(change) {
        return write(change(read() ?? { earlier: welcomed() }));
    }

    return {
        status,
        /** The app was opened in a window somebody can see. @param {Place} place */
        opened(place) {
            if (mayCount() && !byEnvironment) {
                const before = read();
                const asked = needsYes(before, place);
                if (!before || asked !== !!before.asked) remember(m => ({ ...m, asked }));
                sendIfDue(place);
            }
            return status(place);
        },
        /**
         * The line about counting was shown, or is done with: read in the welcome, or answered with OK.
         * @param {'shown' | 'done'} how @param {Place} place
         */
        told(how, place) {
            if (mayCount() && !byEnvironment && !needsYes(read(), place)) {
                remember(m => ({ ...m, told: how === 'done' ? how : m.told ?? new Date(now()).toISOString() }));
                if (how === 'done') sendIfDue(place);
            }
            return status(place);
        },
        /** The switch, and the answer to the question. @param {boolean} on @param {Place} place */
        choose(on, place) {
            // A yes the environment overrules is not kept for the day it is taken out.
            if (mayCount() && !(on && byEnvironment)) {
                if (!remember(m => ({ ...m, choice: on ? 'on' : 'off' }))) throw new Error('The answer about counting could not be saved');
                if (on) { notBefore = 0; sendIfDue(place); }
            }
            return status(place);
        },
        /** Resolves when no message is under way. */
        settled: async () => { await sending; },
    };
}
