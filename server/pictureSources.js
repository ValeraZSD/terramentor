// server/pictureSources.js — pictures a learner looks for, from the archives the app may ask.
//
// One interface, so a second archive is one more entry in `SOURCES` and nothing
// else changes: the routes, the page and the credit line know only this file.
//
//   { id, name, host, search(phrases, ask), download(candidate, ask) }
//
// `search` answers candidates that are already allowed here: a free licence,
// an author where the licence asks for one, a page to link to. A source that
// cannot tell the licence of each picture has no place in the list.
//
// ## What leaves this computer
//
// The words in the search field, when the learner presses Search, or the short
// English searches a connected model wrote for them (server/pictureSearches.js),
// and the addresses of the pictures that came back. Nothing is asked for on its own.
//
// ## What is kept
//
// Nothing, until cards are made: a found picture waits in memory. The page
// sends its credit back with the cards, and it is held to the archive's rules
// again there (`checkedCredit`): the memory may be gone by then, and an hour of
// covering is not lost for it.

import { randomUUID } from 'node:crypto';
import { downloadPhoto, licenceLink, searchCommons } from './topicPhotos.js';
import { FREE_PHOTO_LICENCE, NOT_FREE } from './curriculumSchema.js';
import { pictureCredit } from './pictureCovers.js';
import { statusError } from './clientError.js';
import { writePictureSearches } from './pictureSearches.js';
import { findLabels } from './labelFinder.js';

/**
 * Commons for a few searches. First the files whose names say the words, in any
 * order: a diagram's name says what it shows, and the archive answers this even
 * when its full search is too busy. With few such names, names once more, less
 * strictly, then the full search, which also reads the pictures' pages. The
 * searches' answers are taken in turn, the best of each first. An archive that
 * refuses or fails on the way keeps what it gave. Refused with nothing found,
 * files are looked up by the start of their name, and last it waits and asks again.
 */
async function searchNamesFirst(phrases, ask) {
    const many = { ...ask, results: 20, shown: 20, byText: true };
    const unfit = lessUseful(phrases.join(' '), ask.language);
    const asked = new Set();
    let all = [], refused = false, failed = null;
    const enough = () => oneOfEach(closestFirst(all, phrases).filter(c => c.close && !unfit(c) && fitOf(c, phrases).named === 1)).length >= ENOUGH;
    /** One search for each phrase; after the first round no more of them than it takes. */
    const round = async (searches, how) => {
        const lists = [], before = all;
        for (const search of searches) {
            const asks = `${how?.titles ? 'titles' : 'text'} ${search}`;
            if (!search || asked.has(asks)) continue;
            asked.add(asks);
            try {
                lists.push(await searchCommons(search, { ...many, patient: false, ...how }));
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                if (err?.name === 'ArchiveBusy') refused = true; else failed = err;
                break;
            }
            all = inTurn([[...before, ...inTurn(lists)]]);
            if (before.length && enough()) break;
        }
        return failed != null || enough();
    };
    const names = phrases.map(nameSearches);
    let done = false;
    for (const searches of [names.map(n => n.strict), names.map(n => n.loose), phrases]) {
        // Refused already: the lookup below is the one thing that may still be answered.
        if (!done && !refused) done = await round(searches);
    }
    if (!done && refused && !all.length) await round(phrases.map(titleWords), { titles: true });
    if (all.length) return all;
    if (failed) throw failed;
    return refused ? searchCommons(phrases[0], many) : all;
}

/** The first of each list, then the second of each; a file met twice stays where it was met first. */
function inTurn(lists) {
    const seen = new Set();
    return Array.from({ length: Math.max(0, ...lists.map(l => l.length)) }, (_, i) => lists.flatMap(l => l[i] ?? [])).flat()
        .filter(c => !seen.has(c.title) && seen.add(c.title));
}

const commons = {
    id: 'commons',
    name: 'Wikimedia Commons',
    host: 'commons.wikimedia.org',
    // Diagrams come in many sizes of label; twenty asked leave about a dozen after the licence rules.
    search: searchNamesFirst,
    download: (candidate, ask) => downloadPhoto(candidate, { ...ask, onScreen: true }),
};

export const SOURCES = [commons];

/** Pictures one search shows. */
export const PICTURES_SHOWN = 12;
/** With this many that fit, those that only mention the words are left out. */
const ENOUGH = 4;
const WORDS_MAX = 120;
/** A found picture is kept in memory this long after it was last asked for. */
const KEEP_MS = 60 * 60 * 1000;
/** Downloaded pictures held at once; past it the oldest is let go, and asked for again when needed. */
const HELD_BYTES = 64 * 1024 * 1024;

const found = new Map();

function sweep(now = Date.now()) {
    let held = 0;
    for (const [id, f] of [...found].reverse()) {
        if (now - f.at > KEEP_MS) { found.delete(id); continue; }
        held += f.file?.buf.length ?? 0;
        if (held > HELD_BYTES) f.file = null;
    }
}

/** The words as an archive is sent them: no search syntax, one line. */
export function searchWords(raw) {
    return String(raw ?? '')
        .replace(/["*|<>[\]{}()~\\/^!?]/g, ' ')
        .replace(/(?:(?<=^|[^\p{L}\p{N}])[a-z]+:(?=\S))+/giu, '')
        .replace(/(^|\s)-+/g, '$1')
        .replace(/\s+/g, ' ').trim()
        .slice(0, WORDS_MAX);
}

/** The words a file's name would start with: "The heart diagram" to "heart diagram". */
const titleWords = (words) => words.replace(/^(?:the|an?|de|het|een|der|die|das|le|la|les|el|los|las|il)\s+(?=\S)|^l['’]/iu, '') || words;

/** Words for the writing on a picture: hardly any file's name says it has some. */
const WRITING = /^(labell?ed|labels?|names?|named)$/i;
/** "Parts of a flower" is a drawing, "flower" alone any photo of one. */
const PARTS = /^(parts?|structure)$/i;
/**
 * Two searches for files by the words in their names. `strict`: every word that
 * tells something; one word alone gets "diagram" beside it. `loose`: only what
 * is on the picture, in any ending and not as a photo, so "Netherlands map with
 * province names" finds "Provinces of the Netherlands", and "volcano" finds
 * "Volcano scheme". A search for a photo has neither.
 */
export function nameSearches(words) {
    if (PHOTO.test(words)) return { strict: null, loose: null };
    const inNames = (list) => list.map(w => `intitle:${w}`).join(' ');
    const telling = (words.match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter(w => (PARTS.test(w) || !SMALL_WORDS.has(w.toLowerCase())) && !WRITING.test(w));
    const things = telling.filter(w => !PICTURE_WORD.test(w) && !PARTS.test(w));
    if (!things.length) return { strict: null, loose: null };
    const strict = inNames(telling.length > 1 ? telling : [...telling, 'diagram']);
    if (things.length > 1) return { strict, loose: `${inNames(things.map(w => (/^[\p{Script=Latin}\p{M}]{5,}$/u.test(w) ? `${w.replace(/s$/i, '')}*` : w)))} -filemime:jpeg` };
    const drawn = inNames([...things, 'diagram']);
    return { strict, loose: drawn === strict ? `${inNames(things)} -filemime:jpeg` : drawn };
}

/** A name of more words than this describes a page or a scene. */
const LONG_NAME = 12;
/** Words that say what kind of picture is meant, not what is on it. */
const PICTURE_WORD = /\b(diagrams?|maps?|charts?|schemes?|schematics?|drawings?|illustrations?|labell?ed|labels?|anatomy|cross[ -]sections?|photos?|photographs?|paintings?|posters?|plans?)\b/i;
/** A photo or a painting is what the learner wants, not a drawing. */
const PHOTO = /\b(photos?|photograph\w*|paintings?)\b/i;
/** Not shown to a learner who did not ask for it: archives file such pictures under everyday words.
 *  An animal, a virus or a seed that is called naked or nude is none of it. */
const EXPLICIT = /\b(nudes?(?![ -](?:mouse|mice|rats?)\b)|nudity|naked(?![ -](?:mole|virus(?:es)?|dna|seed(?:s|ed)?|barley|oats?|eye|singularit(?:y|ies))\b)|topless|erotic\w*|porn\w*|hentai|fetish\w*|masturbat\w*|ejaculat\w*|sex(?:ual)? (?:acts?|intercourse|positions?|toys?))\b/i;
/** A name with one of these goes last, unless the search or the course is about them. */
const INTIMATE = /\b(vulva\w*|vagina\w*|penis\w*|penile|clitor\w*|labia\w*|scrot\w*|testic\w*|genital\w*|breasts?|nipples?)\b/i;
const INTIMATE_FIELD = /\b(reproduct\w*|sex\w*|gyn[ae]\w*|urolog\w*|urogenital|uter\w*|ovar\w*|cervi\w*|pelvi\w*|birth|pregnan\w*|mammary|lactation)\b/i;
const saidIn = (re, texts) => texts.some(t => re.test(String(t ?? '').replace(/_/g, ' ')));
/** A sign for a thing, not a drawing of it. */
const SIGN = /\b(icons?|logos?|symbols?|emojis?|noun project|clip ?art|awesome)\b/i;
const SMALL_WORDS = new Set(('the an of in on at by to for from with and or its how what parts structure names named de het een van en der die das den dem und im am le la les du des et un une el los las '
    + 'il lo gli di del della e y o i a').split(' '));
/** The words of a text, small and without their accents: "Het Oog" to het, oog. */
const wordsOf = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
/** One and the same word, in one or in several. */
const sameWord = (a, b) => a === b || [[a, b], [b, a]].some(([one, more]) => more === `${one}s` || more === `${one}es` || (one.endsWith('y') && more === `${one.slice(0, -1)}ies`));

/**
 * How well a picture fits what was searched for, by its name, description and
 * categories: `share` of the words that say what is on it found anywhere there,
 * `named` of them in its name. An archive finds a word anywhere on a picture's
 * page, so "integration by substitution" brings a clean room for satellites.
 */
export function fitOf(c, searches) {
    const name = wordsOf(c.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '')), text = wordsOf(`${c.description ?? ''} ${(c.categories ?? []).join(' ')}`);
    // Scripts written without spaces are one long word: there a part of it counts.
    const has = (list, w) => list.some(x => sameWord(x, w) || (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w) && x.includes(w)));
    let best = { share: 0, named: 0 };
    for (const search of searches) {
        const all = wordsOf(search), telling = all.filter(w => !SMALL_WORDS.has(w) && !PICTURE_WORD.test(w));
        const wanted = telling.length ? telling : all;
        if (!wanted.length) continue;
        const named = wanted.filter(w => has(name, w)).length / wanted.length;
        const share = wanted.filter(w => has(name, w) || has(text, w)).length / wanted.length;
        if (share > best.share || (share === best.share && named > best.named)) best = { share, named };
    }
    return best;
}

/**
 * The search's answers by how well they fit. `close` is false for one that has
 * half of the words or less, or a photo whose name says none of them: it only
 * mentions them somewhere (`stray`: such a photo). Among the others a name that says the words goes
 * first, then a picture from the course's own field (`about`: its titles), then
 * a drawing, unless a photo was asked for.
 */
export function closestFirst(list, searches, about = []) {
    const asked = new Set(searches.flatMap(wordsOf));
    const photo = searches.some(s => PHOTO.test(s));
    const field = about.flatMap(wordsOf).filter(w => w.length > 3 && !SMALL_WORDS.has(w) && !asked.has(w));
    const explicit = saidIn(EXPLICIT, searches), intimate = saidIn(INTIMATE, [...searches, ...about]) || saidIn(INTIMATE_FIELD, [...searches, ...about]);
    // A painting the learner names is shown whatever its page is filed under.
    const fits = (c) => explicit || !saidIn(EXPLICIT, [c.title, ...(fitOf(c, searches).named === 1 ? [] : [c.description, ...(c.categories ?? [])])]);
    return list.filter(fits).map((c, i) => {
        const { share, named } = fitOf(c, searches);
        const own = wordsOf(`${c.title} ${c.description ?? ''} ${(c.categories ?? []).join(' ')}`);
        const title = c.title.replace(/[_-]/g, ' ');
        // In a name as long as a sentence the words may be anywhere: "Pump Control Panel, … Volcano, Hawaii County".
        const points = named - (wordsOf(title).length > LONG_NAME ? 0.75 : 0) + (field.some(w => own.some(x => sameWord(x, w))) ? 0.25 : 0) + (!photo && !SIGN.test(title) && (c.drawing || PICTURE_WORD.test(title)) ? 0.5 : 0);
        const aside = !intimate && INTIMATE.test(title) ? 1 : 0;
        const photoFile = !photo && /\.jpe?g$/i.test(title) && !PICTURE_WORD.test(title);
        return { c: { ...c, stray: photoFile && !named, close: share > 0.5 && !(photoFile && !named) }, i, points, aside };
    }).sort((a, b) => Number(b.c.close) - Number(a.c.close) || a.aside - b.aside || b.points - a.points || a.i - b.i).map(x => x.c);
}

/** What is searched for without a model: the words, and first the words with "diagram" when they name only a thing. */
export const plainSearches = (words) => (PICTURE_WORD.test(words) ? [words] : [`${words} diagram`, words]);

/** Languages by their English names and codes, as file names give them. */
const LANGUAGES = new Map(('ar az be bg bn bs ca cs cy da de el en eo es et eu fa fi fr ga gl gu he hi hr hu hy id is it ja ka kk km kn ko '
    + 'ku la lt lv mk ml mn mr ms nb ne nl nn no pa pl ps pt ro ru si sk sl sq sr sv sw ta te th tl tr uk ur uz vi zh').split(' ')
    .map(code => [new Intl.DisplayNames(['en'], { type: 'language' }).of(code).toLowerCase(), code]));
LANGUAGES.set('farsi', 'fa');
const CODES = new Set(LANGUAGES.values());
/** Three-letter codes that end a file name as an English word. */
const WORDS = new Set(['arm', 'cat', 'man', 'men', 'min', 'new', 'sun']);
const languageName = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const isLanguage = (code) => CODES.has(code) || (code.length === 3 && !WORDS.has(code) && !!languageName.of(code));

/** "Heart diagram-de.svg" is `{ base: 'heart diagram', lang: 'de' }`: one drawing kept once per language. */
export function languageOf(title) {
    const name = String(title).replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim();
    const m = name.match(/^(.{3,}?)(?:[\s-]+|\s*\()([a-z]{2,3})(?:-[a-z]{2,4})?\)?$/);
    return m && isLanguage(m[2]) ? { base: m[1].toLowerCase(), lang: m[2] } : { base: name.toLowerCase(), lang: null };
}

/**
 * The search's order, with the pictures of less use after the others: one that
 * says it has no labels has nothing to cover, one that moves cannot be covered,
 * one labelled in a language that is neither the course's nor English cannot be
 * read, and a JPEG whose name says no kind of drawing is mostly a photo. A word the learner typed counts against no picture.
 */
export function usefulFirst(list, words, language) {
    const less = lessUseful(words, language);
    return list.map((c, i) => ({ c, i, less: less(c) })).sort((a, b) => a.less - b.less || a.i - b.i).map(x => x.c);
}
function lessUseful(words, language = 'en') {
    const typed = new Set(words.toLowerCase().split(/\s+/));
    return (c) => {
        const { base, lang } = languageOf(c.title);
        const said = base.split(/[^\p{L}]+/u).find(w => LANGUAGES.has(w) && !typed.has(w));
        const inLang = lang ?? (said ? LANGUAGES.get(said) : null);
        const bare = /\b(unlabell?ed|blank|no labels?|(without|no) (labels?|text)|textless)\b|\(clean\)/.test(base) && !/\b(unlabell?ed|blank|without|textless)\b/i.test(words);
        const photo = /\.jpe?g$/i.test(c.title) && !PICTURE_WORD.test(base) && !/\b(photo\w*|pictures?|paintings?)\b/i.test(words);
        return (bare || /\.gif$/i.test(c.title) ? 2 : 0) + (inLang && inLang !== language && inLang !== 'en' ? 1 : 0) + (photo ? 1 : 0);
    };
}

/**
 * The same drawing in other languages is one picture: the course's language
 * first, then English, then the one the search liked best. A drawing whose
 * name states no language stands as itself.
 */
export function oneOfEach(list, language = 'en') {
    const best = new Map();
    const rank = (lang) => (lang === language ? 0 : lang === 'en' ? 1 : lang === null ? 2 : 3);
    for (const c of list) {
        const { base, lang } = languageOf(c.title);
        const had = best.get(base);
        if (!had) best.set(base, { c, lang });
        else if (rank(lang) < rank(had.lang)) { had.c = c; had.lang = lang; }
    }
    return [...best.values()].map(x => x.c);
}

/** A file's name for the page, without its ending and the code of a language the learner reads anyway. */
function nameOf(title, language) {
    const name = String(title).replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim();
    const { base, lang } = languageOf(title);
    return (lang && (lang === language || lang === 'en') ? name.slice(0, base.length) : name).slice(0, 120);
}

const creditOf = (c) => ({ author: c.author ?? null, licence: c.licence.name, licenceUrl: c.licence.url ?? null, sourceUrl: c.source });

/** What the page is told of a found picture. */
const shown = (id, f, language) => ({
    id, name: nameOf(f.candidate.title, language), width: f.candidate.width, height: f.candidate.height,
    source: f.source.name, credit: creditOf(f.candidate), close: f.candidate.close,
});

const ask = (signal) => ({ signal, stats: { requests: 0, waited: 0 } });

/** The archive's trouble, not this server's: `expose` keeps the sentence, which a 5xx otherwise loses. */
const archiveError = (status, key) => Object.assign(statusError(status, key), { expose: true });
const settle = (err) => {
    if (err?.name === 'AbortError') throw err;
    if (err?.name === 'ArchiveBusy') throw archiveError(503, 'The picture archive is busy. Try again in a minute.');
    throw archiveError(502, 'Could not reach the picture archive.');
};

/**
 * Pictures for the learner's words, from every source, best first: `pictures`
 * (`close` is false for one that only mentions the words), the `searches` made
 * for them, and `written`, whether a model wrote those. `about` holds the titles
 * the topic stands under, to rank by. Throws a sentence to show.
 */
export async function findPictures(raw, { language = 'en', nodeId = null, about = [], signal } = {}) {
    const words = searchWords(raw);
    if (!words) throw statusError(400, 'Type what the picture should show.');
    sweep();
    // Only the learner's own words may ask for an explicit picture, never a model's.
    const written = (await writePictureSearches(words, { nodeId, signal })).map(searchWords).filter(s => s && (saidIn(EXPLICIT, [words]) || !saidIn(EXPLICIT, [s])));
    const searches = written.length ? written : plainSearches(words);
    const lists = await Promise.allSettled(SOURCES.map(s => s.search(searches, { ...ask(signal), language }).then(list => list.map(c => ({ ...c, from: s })))));
    const good = lists.filter(l => l.status === 'fulfilled').flatMap(l => l.value);
    if (!good.length) {
        const failed = lists.find(l => l.status === 'rejected');
        if (failed) settle(failed.reason);
    }
    const ranked = usefulFirst(oneOfEach(closestFirst(good, [words, ...searches], about), language), `${words} ${searches.join(' ')}`, language);
    const close = ranked.filter(c => c.close);
    // A photo that only mentions the words helps nobody who has one that fits.
    const pictures = [...close, ...(close.length < ENOUGH ? ranked.filter(c => !c.close && !(c.stray && close.length)) : [])].slice(0, PICTURES_SHOWN).map(({ from, ...candidate }) => {
        const id = randomUUID();
        const f = { candidate, source: from, file: null, at: Date.now(), pending: null, labels: null };
        found.set(id, f);
        return shown(id, f, language);
    });
    return { pictures, searches, written: written.length > 0 };
}

/** A found picture's file, asked for once however many wait for it; null when it is no longer known here. */
export async function foundFile(id, { signal, now = Date.now() } = {}) {
    const f = found.get(String(id));
    if (!f) return null;
    // Asking keeps a picture; it does not bring back one whose time was over.
    if (now - f.at > KEEP_MS) { found.delete(String(id)); return null; }
    f.at = now;
    if (!f.file) {
        // One page closing its picture must not end the download another waits for, so it keeps no signal.
        f.pending ??= f.source.download(f.candidate, ask()).then(file => { f.file = file; sweep(); return file; }).finally(() => { f.pending = null; });
        try { return await f.pending; } catch (err) { if (signal?.aborted) return null; settle(err); }
    }
    return f.file;
}

/** The labels of a found picture (server/labelFinder.js), looked for once; null when it is no longer known here. */
export async function foundLabels(id, { signal } = {}) {
    const file = await foundFile(id, { signal });
    const f = found.get(String(id));
    if (!file || !f) return null;
    f.labels ??= (await findLabels(file.buf, { signal })).labels;
    return f.labels;
}

/**
 * The credit of a found picture as a card keeps it: a free licence, its page on
 * an archive the app asks, an author unless the licence needs none. Null for a
 * picture of the learner's own; throws for a credit that breaks a rule.
 */
export function checkedCredit(raw) {
    const credit = pictureCredit(raw);
    if (!credit) return null;
    const free = FREE_PHOTO_LICENCE.test(credit.licence ?? '') && !NOT_FREE.test((credit.licence ?? '').replace(/-/g, ' '));
    const named = !!credit.author || /^(cc0|public domain)\b/i.test(credit.licence ?? '');
    let host = null;
    try { host = new URL(credit.sourceUrl).host; } catch { /* no page */ }
    if (!free || !named || !SOURCES.some(s => s.host === host)) throw statusError(400, 'This picture cannot be used: its licence is not known.');
    return { ...credit, licenceUrl: licenceLink(credit.licenceUrl) };
}

/** For the suite. */
export const forgetFound = () => found.clear();
