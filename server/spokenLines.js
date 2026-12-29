// server/spokenLines.js — a deck's marked lines read once by a voice on the server.
//
// A deployment that has such a voice names it in the `speech` hook
// (server/extension.js). With none, which is the app as it is, nothing here
// runs and the device's own voice reads the marked lines.
//
// The sound is kept as card media beside its line, so it plays on any device
// and travels with the card. A line that already has a recording (a person's,
// server/wordRecordings.js, or a deck's own) is left alone. It is an extra:
// nothing here fails the run that wrote the cards.

import db from './database.js';
import { extension } from './extension.js';
import { sniffMediaType } from './fileKinds.js';
import { parseCardMedia } from './ankiExport.js';
import { cardLines, lineKey, parseSpeechMarks } from './speechMarks.js';
import { keepFile } from './storageRoom.js';
import { statementCache } from './statements.js';

const stmt = statementCache();

/** How such a clip's file is named: what tells it from a recording once a course file has carried it. */
const PREFIX = 'voice-';
/** The whole name, so a person's own "voice-memo.mp3" is never taken for one. */
const CLIP = /^voice-[A-Za-z-]+-[0-9a-f]{12}\.\w+$/;
/** Lines in one call of the hook. */
const LINES_PER_CALL = 20;

/** @typedef {{ id: number, front: string, say: string, media: string | null }} Card */
/** @typedef {{ at: string, text: string }} Mark */
/** @typedef {{ kind: string, at?: string, name?: string }} Clip */

/** @param {Card} card */
function unheard(card) {
    const media = parseCardMedia(card.media);
    const heard = new Set(/** @type {Clip[]} */ ([...media.front, ...media.back]).filter(m => m.kind === 'audio').map(m => lineKey(m.at)));
    return (parseSpeechMarks(card.say) ?? []).filter(m => !heard.has(lineKey(m.at)));
}

/**
 * Give each marked line of the deck that has no recording the server voice's.
 * A card edited, given media or deleted while its lines were read gets none.
 * @param {number} projectId @param {string | null} language @param {{ signal?: AbortSignal }} [how]
 * @returns {Promise<number>} the clips added
 */
export async function speakDeck(projectId, language, { signal } = {}) {
    const { speech } = /** @type {{ speech?: (texts: string[], language: string, how: { signal?: AbortSignal }) => Promise<(Buffer | null)[] | null> }} */ (extension());
    if (!speech || !language) return 0;
    let added = 0;
    try {
        const cards = stmt(`SELECT f.id, f.front, f.say, f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
            JOIN live_projects p ON p.id = n.project_id WHERE p.id = ? AND f.say IS NOT NULL ORDER BY f.id`).all(projectId);
        const read = /** @type {Card[]} */ (cards);
        const queue = read.map(card => ({ card, marks: unheard(card) })).filter(c => c.marks.length);
        while (queue.length && !signal?.aborted) {
            // A deck deleted meanwhile is read no further.
            if (!stmt('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) break;
            const batch = queue.splice(0, 1);
            let lines = batch[0].marks.length;
            while (queue.length && lines + queue[0].marks.length <= LINES_PER_CALL) {
                lines += queue[0].marks.length;
                batch.push(...queue.splice(0, 1));
            }
            const sounds = await speech(batch.flatMap(c => c.marks.map(m => m.text)), language, { signal });
            if (!Array.isArray(sounds)) break;
            let at = 0;
            for (const { card, marks } of batch) added += keep(projectId, card, marks, sounds.slice(at, at += marks.length), language);
        }
    } catch (err) {
        if (!signal?.aborted) console.warn('[Deck] the server voice stopped:', err?.message);
    }
    return added;
}

/**
 * Store one card's clips, if it still reads and plays as it did.
 * @param {number} projectId @param {Card} card @param {Mark[]} marks @param {(Buffer | null)[]} sounds @param {string} language
 */
function keep(projectId, card, marks, sounds, language) {
    const same = stmt(`SELECT 1 FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id JOIN live_projects p ON p.id = n.project_id
        WHERE f.id = ? AND p.id = ? AND f.say = ? AND f.media IS ?`).get(card.id, projectId, card.say, card.media);
    if (!same) return 0;
    const media = parseCardMedia(card.media);
    let added = 0;
    try {
        for (const [i, mark] of marks.entries()) {
            const sound = sounds[i];
            const type = sound && sniffMediaType(sound);
            if (!sound || type?.kind !== 'audio') continue;
            const { hash, size } = keepFile('media', sound);
            const name = `${PREFIX}${language}-${hash.slice(0, 12)}.${type.ext}`;
            stmt(`INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size)
                VALUES (?, ?, ?, ?, 'audio', ?)`).run(projectId, hash, name, type.mime, size);
            const side = lineKey(mark.at) === lineKey(card.front) ? media.front : media.back;
            side.push({ hash, kind: 'audio', name, at: mark.at, say: mark.text });
            added++;
        }
    } finally {
        // No room for the next clip must not leave the ones already stored unattached.
        if (added) stmt('UPDATE flashcards SET media = ? WHERE id = ?').run(JSON.stringify(media), card.id);
    }
    return added;
}

/**
 * A `media` column after the card's text changed: the server voice's clip of a
 * line the card no longer has goes, since it would still say the old words.
 * @param {string | null} raw @param {Parameters<typeof cardLines>[0]} next the card as it now reads
 * @returns {string | null}
 */
export function dropStaleVoice(raw, next) {
    if (!raw?.includes(PREFIX)) return raw;
    const media = parseCardMedia(raw);
    const lines = new Set(cardLines(next).map(lineKey));
    const fits = (/** @type {Clip} */ m) => !CLIP.test(String(m.name ?? '')) || lines.has(lineKey(m.at));
    const front = media.front.filter(fits), back = media.back.filter(fits);
    if (front.length === media.front.length && back.length === media.back.length) return raw;
    return front.length || back.length ? JSON.stringify({ front, back }) : null;
}
