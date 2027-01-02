// A photo taken out everywhere, when its author asks or its licence turns out
// wrong. Two lists name it: `removedPhotos.json`, which ships with the app and
// so reaches every copy with its next update, and the server's own
// (server/photoMemory.js), which reaches every library there within the hour:
//
//   node --env-file-if-exists=.env server/removedPhotos.js "File:Name on Commons.jpg"
//
// A file on either list is never found again (server/commonsArchive.js asks
// `isRemoved`), and server/photoRemoval.js takes it out of a library that holds it.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { removedHere, removePhoto } from './photoMemory.js';
export { removePhoto };

/** As Commons itself reads a title: spaces for underscores, the first letter a capital. @param {unknown} raw */
export const fileName = (raw) => {
    const name = String(raw ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().replace(/^File:\s*/i, '');
    return name ? `File:${name[0].toUpperCase()}${name.slice(1)}` : '';
};

/** @type {string[] | null} */
let shipped = null;
function shippedList() {
    let list = shipped;
    if (!list) {
        try { list = JSON.parse(readFileSync(new URL('./removedPhotos.json', import.meta.url), 'utf8')).map(fileName).filter(Boolean); }
        catch { list = []; }
        shipped = list;
    }
    return /** @type {string[]} */ (list);
}
/** @returns {Set<string>} */
export const removedFiles = () => new Set([...shippedList(), ...removedHere()]);
/** @param {unknown} title @param {Set<string>} [removed] */
export const isRemoved = (title, removed = removedFiles()) => removed.size > 0 && removed.has(fileName(title));

/** The file a page on Commons is of, by either form of its address. Empty: no such page. @param {unknown} address */
export function fileOfPage(address) {
    try {
        const u = new URL(String(address));
        const title = u.pathname === '/w/index.php' ? u.searchParams.get('title') ?? '' : decodeURIComponent(u.pathname.replace(/^\/wiki\//, ''));
        return u.host === 'commons.wikimedia.org' && /^File:/i.test(title) ? fileName(title) : '';
    } catch { return ''; }
}

/** What the command is given: a file's name, or the address of its page on Commons. Empty: neither. @param {unknown} raw */
export function namedFile(raw) {
    const text = String(raw ?? '').trim();
    if (!/^[a-z]+:\/\//i.test(text)) return /\.[a-z0-9]{2,5}$/i.test(text) ? fileName(text) : '';
    return fileOfPage(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const file = namedFile(process.argv[2]), memory = process.env.TERRAMENTOR_PHOTO_MEMORY || '';
    if (!file) { console.error('Which file? node --env-file-if-exists=.env server/removedPhotos.js "File:Name on Commons.jpg", or the address of its page there.'); process.exitCode = 2; }
    // A wrong path would make a new, empty memory that no library reads.
    else if (!isAbsolute(memory) || !existsSync(memory)) { console.error('TERRAMENTOR_PHOTO_MEMORY must be the full path of the file the libraries share. Nothing was removed.'); process.exitCode = 1; }
    else if (!removePhoto(file)) { console.error(`${memory} could not be written. Nothing was removed.`); process.exitCode = 1; }
    else console.log(`${file}: removed from ${memory}, and from each library that reads it within the hour.`);
}
