// server/wordRecordings.js — a person's recording of a single word, from Wikimedia Commons.
//
// The cards of a list the assistant chose words for get one where the archive
// holds it (server/wordListDeck.js calls `addRecordings` after the cards are
// written; the offer card names the lookup before the press). A card with none is said
// by the device's own voice, from its speech mark.
//
// Two ways of finding one, the cheap way first:
//   1. the file names Wiktionary's recordings go by (`Nl-huis.ogg`), asked for
//      in one request for the whole batch;
//   2. for the rest, a search among Lingua Libre's recordings
//      (`LL-Q7411 (nld)-<speaker>-huis.wav`), one request a word.
// The same licence rules and request queue as the photos (server/topicPhotos.js).
// The archive's MP3 rendering is what is kept: every browser and Anki play it.
//
// A recording is an extra: nothing here fails the run that wrote the cards.

import { archiveRequest, API_HOST, authorOf, COMMONS_API, FILE_HOSTS, httpsOn, licenceOf, SOURCE_MAX } from './topicPhotos.js';
import { sniffMediaType } from './fileKinds.js';
import { keepFile } from './storageRoom.js';
import { statementCache } from './statements.js';
import { bareWord } from './wordChoice.js';

const stmt = statementCache();

/** The languages Lingua Libre names files by (ISO 639-3). @type {Record<string, string>} */
const ISO3 = {
    en: 'eng', nl: 'nld', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por', pl: 'pol', ro: 'ron', uk: 'ukr',
    ru: 'rus', cs: 'ces', sv: 'swe', da: 'dan', nb: 'nob', fi: 'fin', hu: 'hun', el: 'ell', tr: 'tur', bg: 'bul',
    sr: 'srp', ja: 'jpn', zh: 'cmn', ko: 'kor', ar: 'ara', he: 'heb', hi: 'hin', fa: 'fas', th: 'tha', vi: 'vie', id: 'ind',
};
/**
 * The start of Wiktionary's file names. None for a language whose files name a
 * variant (Portuguese, Chinese, Norwegian): a wrong one would say another word.
 * @type {Record<string, string>}
 */
const PREFIX = {
    en: 'En-us', nl: 'Nl', de: 'De', fr: 'Fr', es: 'Es', it: 'It', pl: 'Pl', ro: 'Ro', uk: 'Uk', ru: 'Ru', cs: 'Cs',
    sv: 'Sv', da: 'Da', fi: 'Fi', hu: 'Hu', el: 'El', tr: 'Tr', bg: 'Bg', sr: 'Sr', ja: 'Ja', ko: 'Ko', ar: 'Ar',
    he: 'He', hi: 'Hi', fa: 'Fa', th: 'Th', vi: 'Vi', id: 'Id',
};
/** A word said takes a second or two; a longer file is something else. */
const MAX_SECONDS = 8;
const MAX_BYTES = 512 * 1024;
/** Titles one request may name. */
const TITLES_PER_REQUEST = 50;

/** @param {string} a @param {string} b */
const same = (a, b) => a.normalize('NFC').toLocaleLowerCase() === b.normalize('NFC').toLocaleLowerCase();

/** Who spoke: Lingua Libre writes "Speaker: A Recorder: B", which is A, and B when it is another. @param {any} meta */
function speakerOf(meta) {
    const name = authorOf(meta);
    const two = /^Speaker: (.+?) Recorder: (.+)$/.exec(name ?? '');
    return two ? (two[1] === two[2] ? two[1] : `${two[1]}, ${two[2]}`) : name;
}

/** One file as a recording the app may keep, or null. @param {any} page */
function recordingOf(page) {
    const info = page?.videoinfo?.[0];
    if (!info || page.missing || !(Number(info.duration) > 0 && Number(info.duration) <= MAX_SECONDS)) return null;
    const meta = info.extmetadata ?? {};
    const licence = licenceOf(meta);
    if (!licence) return null;
    const author = speakerOf(meta);
    if (!author && (licence.kind === 'by' || licence.kind === 'by-sa')) return null;
    const mp3 = info.derivatives?.find((/** @type {any} */ d) => d.type === 'audio/mpeg')?.src ?? (info.mime === 'audio/mpeg' ? info.url : null);
    const url = mp3 ? httpsOn(mp3, FILE_HOSTS) : null;
    const source = httpsOn(info.descriptionurl, API_HOST);
    // Only a source the course file importer takes back, as for a photo.
    return url && source && source.length <= SOURCE_MAX ? { title: String(page.title), url, source, licence, author } : null;
}

/** Whether a Lingua Libre file is this word said in this language, and nothing else.
 *  @param {string} title @param {string} iso3 @param {string} word @param {string | null} author */
function isLinguaLibreOf(title, iso3, word, author) {
    const m = /^File:LL-Q\d+ \(([a-z]{3})\)-(.+)\.(?:wav|ogg|oga|mp3|flac)$/i.exec(title.normalize('NFC'));
    if (!m || m[1].toLowerCase() !== iso3 || !same(m[2].slice(-word.length - 1), `-${word}`)) return false;
    // "boter-stroop" ends in "-stroop" too: a hyphen before the word is a speaker's only when the file names that speaker.
    const speaker = m[2].slice(0, -word.length - 1);
    return !speaker.includes('-') || !!author?.normalize('NFC').includes(speaker);
}

/** @param {Record<string, string>} params @param {{ signal?: AbortSignal, stats: object }} how @returns {Promise<any[]>} */
async function ask(params, { signal, stats }) {
    const url = new URL(COMMONS_API);
    const all = {
        action: 'query', format: 'json', formatversion: '2', maxlag: '5', prop: 'videoinfo', viprop: 'url|mime|size|extmetadata|derivatives',
        viextmetadatafilter: 'LicenseShortName|License|LicenseUrl|Artist|Attribution|NonFree|Restrictions', ...params,
    };
    for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
    const { json } = await archiveRequest(url.toString(), { signal, read: 'json', stats });
    return Array.isArray(json?.query?.pages) ? json.query.pages : [];
}

/**
 * A recording for each of `words` that has one, asked for as long as `live` says the deck is there.
 * A search that gets no answer ends the asking (`how.failed`), and what was found before it is kept.
 * @param {string[]} words @param {string} language @param {{ signal?: AbortSignal, stats: object, live: () => boolean, failed?: any }} how
 */
async function find(words, language, how) {
    const found = new Map();
    const prefix = PREFIX[language];
    for (let i = 0; prefix && i < words.length; i += TITLES_PER_REQUEST) {
        const slice = words.slice(i, i + TITLES_PER_REQUEST);
        const pages = await ask({ titles: slice.map(w => `File:${prefix}-${w}.ogg`).join('|') }, how);
        for (const page of pages) {
            const word = slice.find(w => page.title === `File:${prefix}-${w}.ogg`);
            const got = word && recordingOf(page);
            if (got) found.set(word, got);
        }
    }
    const iso3 = ISO3[language];
    for (const word of words.filter(w => iso3 && !found.has(w) && !w.includes('"'))) {
        if (!how.live()) break;
        let pages;
        try { pages = await ask({ generator: 'search', gsrsearch: `filetype:audio intitle:"${iso3}" intitle:"${word}"`, gsrnamespace: '6', gsrlimit: '10' }, how); } catch (err) {
            if (how.signal?.aborted) throw err;
            how.failed = err;
            break;
        }
        const fits = pages.map(recordingOf).flatMap(c => c && isLinguaLibreOf(c.title, iso3, word, c.author) ? [c] : []);
        // The one spelled as the card spells it, where there are two ("Weg" and "weg").
        const best = fits.find(c => c.title.normalize('NFC').includes(`-${word}.`)) ?? fits[0];
        if (best) found.set(word, best);
    }
    return found;
}

/** @param {{ url: string }} recording @param {{ signal?: AbortSignal, stats: object }} how */
async function download(recording, { signal, stats }) {
    const { buf } = await archiveRequest(recording.url, { signal, read: 'audio', stats, maxBytes: MAX_BYTES });
    const type = sniffMediaType(buf);
    if (type?.mime !== 'audio/mpeg') throw new Error('the archive sent something that is not a short recording');
    return { buf, type };
}

/**
 * Give each of `cards` (its id and front) whose word has a recording that
 * recording, beside its front line, with its speaker and licence. A card that
 * has media by now, or another front, is left alone. `state.silent` is set when
 * the archive cannot be asked, and nothing is asked after that.
 * @param {number} projectId @param {{ cardId: number, front: string }[]} cards @param {string} language
 * @param {{ signal?: AbortSignal, state: { silent?: boolean, added: number } }} how
 */
export async function addRecordings(projectId, cards, language, { signal, state }) {
    const stats = { requests: 0, waited: 0 };
    const wanted = cards.flatMap(c => {
        const word = bareWord(c.front, language);
        return word ? [{ ...c, word }] : [];
    });
    const live = () => !!stmt('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId);
    if (!wanted.length || state.silent || !live()) return;
    /** @type {{ signal?: AbortSignal, stats: object, live: () => boolean, failed?: any }} */
    const how = { signal, stats, live };
    try {
        const found = await find([...new Set(wanted.map(c => c.word))], language, how);
        for (const card of wanted) {
            // A deck deleted meanwhile asks for nothing more.
            if (!live()) return;
            const recording = found.get(card.word);
            if (!recording) continue;
            let file;
            try { file = await download(recording, { signal, stats }); } catch (err) {
                // One file that cannot be had costs its card only.
                if (signal?.aborted || err?.name === 'ArchiveBusy') throw err;
                continue;
            }
            // Edited, given media or deleted while the file came: nothing is stored for it.
            if (!stmt(`SELECT 1 FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id JOIN live_projects p ON p.id = n.project_id
                WHERE f.id = ? AND p.id = ? AND f.media IS NULL AND f.front = ?`).get(card.cardId, projectId, card.front)) continue;
            const { hash, size } = keepFile('media', file.buf);
            const name = `${card.word.replace(/[^\p{L}\p{M}\p{N}-]+/gu, '_').slice(0, 60)}-${language}.${file.type.ext}`;
            stmt(`INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size)
                VALUES (?, ?, ?, ?, 'audio', ?)`).run(projectId, hash, name, file.type.mime, size);
            const clip = {
                hash, kind: 'audio', name, at: card.front, say: card.word,
                credit: { author: recording.author, licence: recording.licence.name, licenceUrl: recording.licence.url, sourceUrl: recording.source },
            };
            state.added += stmt('UPDATE flashcards SET media = ? WHERE id = ?').run(JSON.stringify({ front: [clip], back: [] }), card.cardId).changes;
        }
        if (how.failed) throw how.failed;
    } catch (err) {
        state.silent = true;
        if (!signal?.aborted) console.warn('[Deck] recordings left out:', err?.message);
    }
}
