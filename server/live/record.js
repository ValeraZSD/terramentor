// A record of one screen-teacher session, kept on this computer only when the
// learner turned on "Keep a record of each session" (setting
// `labs_screen_teacher_record`). It holds what was said both ways, the marks
// and the teacher's other tools, pauses and level changes, and the picture of
// the window the teacher had last been sent as each of its replies began: the
// things that explain a session afterwards (why it spoke so often, why it drew
// nothing). Nothing goes anywhere else.
//
// Held in memory while the session runs and written when it ends, one folder
// per session in a folder beside the library's database file:
//   live-records/<library>/<live_sessions.id>/record.json   { version, entries: [...] }
//   live-records/<library>/<live_sessions.id>/<n>.jpg       the pictures, from 1
// <library> is the database's file name. Every library numbers its sessions from 1, and none may
// show or remove another's records. Beside the database and named after it, as its credentials
// file is (`secretsFileFor` in ../paths.js): a library moved with its folder keeps its records.
// Each entry has `t`, milliseconds since the session started, and a `kind`:
// `you` / `teacher` (words; the engine's transcript pieces joined into lines),
// `picture` (`n`), `mark` (`mark`, whose place is on the picture before it), `clear` (`id`), `note` (`text`), `look`
// (`box`), `missed` (`what`: a thing the teacher wanted to mark that was not found), `cut` (the
// learner spoke over the reply before it), `usage` (`usage`, the engine's token counts of one turn),
// `state` (`state`, `why`, `level`).

import fs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { dataPaths } from '../paths.js';
import { makePrivateDir } from '../privateFiles.js';

/** A session of ten hours at one reply every ten seconds stays under these. */
const MAX_ENTRIES = 20_000;
/** Token counts take at most this many of them, so they never crowd out what was said. */
const MAX_USAGE = MAX_ENTRIES / 2;
const MAX_PICTURES = 4_000;
/** The pictures wait in memory until the end; past this many bytes a reply keeps no new one. */
const MAX_PICTURE_BYTES = 256 * 1024 * 1024;

export const recordsDir = () => {
    const { dbPath } = dataPaths();
    return join(dirname(dbPath), 'live-records', basename(dbPath));
};

/** The folder of one session's record; null for an id that is not a positive whole number. @param {unknown} id */
function folderOf(id) {
    const n = Number(id);
    return Number.isSafeInteger(n) && n > 0 ? join(recordsDir(), String(n)) : null;
}

/** @typedef {{ t: number, kind: string, [k: string]: unknown }} RecordEntry */

export function createRecorder() {
    /** @type {RecordEntry[]} */
    const entries = [];
    /** @type {Buffer[]} */
    const pictures = [];
    let bytes = 0, counted = 0;
    return {
        /**
         * One thing that happened. A piece of words carries on the line before it when that line
         * is the same speaker's and nothing came between; `turn` only ends the line.
         * @param {RecordEntry & { jpeg?: Buffer }} e
         */
        add(e) {
            if (entries.length >= MAX_ENTRIES) return;
            if (e.kind === 'usage' && ++counted > MAX_USAGE) return;
            // Counts arrive in the middle of a sentence; they do not end it.
            const last = entries.findLast(x => x.kind !== 'usage');
            if ((e.kind === 'you' || e.kind === 'teacher') && last?.kind === e.kind) {
                last.text = String(last.text) + String(e.text ?? '');
                return;
            }
            if (e.kind === 'mark') {
                // The window may have changed since the reply began: the picture the mark was placed on goes before it.
                const { jpeg, ...mark } = e;
                const isLast = () => { const prev = pictures.at(-1); return !!prev && !!jpeg && (prev === jpeg || prev.equals(jpeg)); };
                if (jpeg && !isLast()) this.add({ t: e.t, kind: 'picture', jpeg });
                // `n`: the picture it belongs on. A picture there was no room for leaves the mark in words only.
                if (entries.length < MAX_ENTRIES) entries.push(isLast() ? { ...mark, n: pictures.length } : mark);
                return;
            }
            if (e.kind === 'turn') { entries.push({ t: e.t, kind: 'turn' }); return; }
            if (e.kind === 'picture') {
                if (!e.jpeg) return;
                // The window did not change since the last reply: point at the picture already kept.
                const prev = pictures.at(-1);
                if (prev && (prev === e.jpeg || prev.equals(e.jpeg))) {
                    entries.push({ t: e.t, kind: 'picture', n: pictures.length });
                    return;
                }
                if (pictures.length >= MAX_PICTURES || bytes + e.jpeg.length > MAX_PICTURE_BYTES) return;
                pictures.push(e.jpeg);
                bytes += e.jpeg.length;
                entries.push({ t: e.t, kind: 'picture', n: pictures.length });
                return;
            }
            entries.push({ ...e });
        },
        /** Whether anything worth keeping happened. */
        get empty() { return !entries.some(e => !['turn', 'state', 'usage', 'cut'].includes(e.kind)); },
        /** Writes the record as the session numbered `id`. @param {number} id */
        save(id) {
            const dir = folderOf(id);
            if (!dir) throw new Error('a record needs the id of its session');
            // A folder an earlier library left under this number goes first, so no old picture stays in it.
            fs.rmSync(dir, { recursive: true, force: true });
            makePrivateDir(dir);
            pictures.forEach((jpeg, i) => fs.writeFileSync(join(dir, `${i + 1}.jpg`), jpeg));
            const kept = entries.filter(e => e.kind !== 'turn').map(e => (typeof e.text === 'string' ? { ...e, text: e.text.trim() } : e));
            fs.writeFileSync(join(dir, 'record.json'), JSON.stringify({ version: 1, entries: kept }));
        },
    };
}

/** The record of session `id`, or null when there is none. @param {unknown} id */
export function readRecord(id) {
    const dir = folderOf(id);
    if (!dir) return null;
    try { return JSON.parse(fs.readFileSync(join(dir, 'record.json'), 'utf8')); } catch { return null; }
}

/** The picture `n` of session `id`, or null. @param {unknown} id @param {unknown} n */
export function readPicture(id, n) {
    const dir = folderOf(id);
    const k = Number(n);
    if (!dir || !Number.isSafeInteger(k) || k < 1) return null;
    try { return fs.readFileSync(join(dir, `${k}.jpg`)); } catch { return null; }
}

/** Removes the record of session `id`, if there is one. @param {unknown} id */
export function deleteRecord(id) {
    const dir = folderOf(id);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
