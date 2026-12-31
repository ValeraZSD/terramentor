// server/courseLook.js — an icon and a colour that suit a course's title.
//
// The New course form asks once the learner leaves the title and has not chosen
// a look. It adds nothing that is needed: with no model, a slow one, a title
// that names no subject or an answer the app cannot draw, the form keeps the
// look it has.

import { AI_PROMPTS, generateResponse } from './ai.js';
import { normalizeHex } from './iconArt.js';
import { readReplyObject } from './jsonRepair.js';
import { NAME_MAX, PROJECT_PALETTE, projectIconName } from './projectFields.js';
import { statementCache } from './statements.js';

const stmt = statementCache();

/** Nobody waits for it: long enough for a local model that has to load first. */
export const COURSE_LOOK = { limitMs: 45_000 };

/** The two greys are for a course that wants no colour: never offered. */
const HUES = PROJECT_PALETTE.filter(c => c.name !== 'Silver' && c.name !== 'Slate');

/** Fewer colours than this leave a model none that suits. */
const OFFER_MIN = 5;
/** What a course has that nobody gave a colour (database.js): it counts as worn once more than it is. */
const UNCHOSEN = '#3b82f6';

/**
 * The palette's hues the library wears least (`freeColour` picks by the same count): the unworn ones,
 * and the next least worn while those are few.
 * @param {unknown[]} worn every course's colour, one entry per course
 */
export function coloursToOffer(worn) {
    const times = new Map(HUES.map(c => [c.hex, c.hex === UNCHOSEN ? 1 : 0]));
    for (const c of worn) {
        const hex = normalizeHex(typeof c === 'string' ? c : '');
        if (hex && times.has(hex)) times.set(hex, (times.get(hex) ?? 0) + 1);
    }
    const counts = HUES.map(c => times.get(c.hex) ?? 0).sort((a, b) => a - b);
    return HUES.filter(c => (times.get(c.hex) ?? 0) <= counts[OFFER_MIN - 1]);
}

/**
 * A model's reply as `{ icon, color }`, or null: both must be ones it was offered, and the folder says nothing.
 * @param {unknown} raw
 * @param {{ name: string, hex: string }[]} offered
 */
export function readLook(raw, offered) {
    const reply = readReplyObject(raw, undefined, o => 'icon' in o);
    const icon = projectIconName(reply?.icon);
    const said = typeof reply?.colour === 'string' ? reply.colour.trim().toLowerCase() : '';
    const color = offered.find(c => c.name.toLowerCase() === said)?.hex;
    return icon && icon !== 'folder' && color ? { icon, color } : null;
}

/**
 * `{ icon, color }` for a course's title, or null.
 * @param {unknown} title
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function suggestCourseLook(title, { signal } = {}) {
    const name = typeof title === 'string' ? title.replace(/["\s]+/g, ' ').trim().slice(0, NAME_MAX * 2) : '';
    if (!/[\p{L}\p{N}]/u.test(name)) return null;
    const offered = coloursToOffer(stmt('SELECT color FROM live_projects projects').all().map((/** @type {any} */ r) => r.color));
    const { system, user } = AI_PROMPTS.course_look({ name, colours: offered.map(c => c.name) });
    try {
        return readLook(await generateResponse(user, system, [], {
            callId: 'create.look', job: 'small', operation: 'search_words', temperature: 0.2, timeout: COURSE_LOOK.limitMs, signal,
        }), offered);
    } catch (err) {
        if (signal?.aborted) throw err;
        return null;
    }
}
