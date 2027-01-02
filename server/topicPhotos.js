// Real photos for topics learned BY SIGHT (buildings, species, artworks):
// the app finds them in Wikimedia Commons, keeps only freely licensed ones,
// stores them in the library and credits each one.
//
// ## Why Commons, and only Commons
//
// - Every file there is under a free licence or in the public domain, and the
//   licence, author and source page are machine-readable per file
//   (`extmetadata`), so the credit line is the archive's own record, never a
//   model's guess.
// - It needs no key and no account: nothing about the learner is sent, only
//   the name of the thing searched for.
// - It holds the named examples a by-sight course needs (a named temple, a
//   species, a painting) under their own names.
// - Wikimedia asks reusers to download rather than hotlink, which is also what
//   makes a course work offline.
//
// ## The archive's rules this follows (Wikimedia's API etiquette and robot
// policy): an identifying User-Agent with a contact URL, one request at a
// time, at least a second apart, `maxlag` on the API (this is background
// work), a 429 or a lag answer honoured with its Retry-After and never retried
// more than once (a search that alone is full is asked again after the others,
// with growing pauses), and only a standard thumbnail width (960) from the upload
// host, so no new thumbnail is rendered for us.
//
// ## What reaches the learner
//
// A model names the EXAMPLES and what each shows; the archive's search finds
// candidates; the licence and shape filters below drop the rest; a model picks
// among what is left by number; with a model that sees images, it looks at the
// downloaded photo before it is kept. A lesson places a photo by NUMBER
// (`[[photo:N]]`, ai.js `lessonPhotoBlock`), which this file turns into the
// photo's id; no address a model wrote is ever fetched or shown.

import db from './database.js';
import { AI_PROMPTS, aiMayWork, aiProvenance, getAISettings, transcribeImageToText, visionAvailability } from './ai.js';
import { firstChoice } from './aiJobs.js';
import { parseCreationJson } from './agentic.js';
import { structureCall } from './creationCalls.js';
import { safeFetch } from './netSafety.js';
import { boundedResponse, readCappedJson } from './httpBody.js';
import { makeThrottledQueue } from './searchBackends.js';
import { sha256 } from './vaultStorage.js';
import { NoRoomError, keepFile, noRoomBody } from './storageRoom.js';
import { sniffMediaType } from './ankiMedia.js';
import { appVersion, REPO_URL } from './version.js';
import { failureFacts, logActivity } from './activityLog.js';
import { keyed } from './clientError.js';
import * as tasks from './tasks.js';
import { getSetting } from './settingsStore.js';
import { getProjectLanguage } from './language.js';
import { WORK_LEAF } from './today.js';
import { syncPhotoCards } from './photoCards.js';
import { MAX_MARKED, MAX_MARKED_BESIDE, markPhoto, markVisionReady } from './photoMarks.js';
import { storedMarks } from './photoMarkShapes.js';
import { statementCache } from './statements.js';
import { parseJsonText } from './jsonRepair.js';
import { rewriteAskedFor } from './itemReports.js';

// Every statement compiled once: some run per topic, per photo and per lesson.
const stmt = statementCache();

export const PHOTO_SETTING = 'creation_find_photos';
export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
export const API_HOST = 'commons.wikimedia.org';
/** The longest source address a course file may carry (curriculumSchema.js `httpsUrl`). */
export const SOURCE_MAX = 600;
/**
 * Where the archive serves a file: the upload host or the thumbnail host;
 * either may answer or redirect.
 */
export const FILE_HOSTS = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org']);
/** One of the thumbnail widths Wikimedia keeps rendered; any other width is
 *  a new rendering on their servers and is answered 429. */
export const PHOTO_WIDTH = 960;
/** At most this many topics of one course get photos, and this many examples
 *  each: the bound on requests to the archive and on calls to the model. */
export const MAX_SIGHT_TOPICS = 12;
/** Topics one plan call reads, and the most plan calls one course run makes. */
const PLAN_SLICE = 60;
const MAX_PLAN_CALLS = 4;
export const MAX_EXAMPLES = 4;
const SEARCH_RESULTS = 8;
const CANDIDATES_SHOWN = 6;
const PICKS_PER_EXAMPLE = 2;
/** Photos a model looks at in one run, when the connection sees images. */
const MAX_VISION_CHECKS = 24;
const API_BODY_BYTES = 2 * 1024 * 1024;
export const PHOTO_BYTES = 4 * 1024 * 1024;
const REQUEST_GAP_MS = 1000;
/** One request to the archive, answer included; a stalled socket would hold
 *  every course's photo run behind it. */
const REQUEST_TIMEOUT_MS = 30_000;
const RETRY_AFTER_CAP_S = 120;
/** What the full search refused is asked again in the same run, after each of these pauses. */
const ROUND_PAUSES_MS = [10_000, 30_000, 60_000];
/** No further search in a run past this many requests, nor in a round begun this long after the first. */
const MAX_RUN_REQUESTS = 240;
const MAX_ROUNDS_MS = 15 * 60_000;
/** What is missing after that is looked for by itself this much later: as many tries as there are times. */
const LATER_MS = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const MIN_WIDTH = 640;
const MIN_HEIGHT = 400;
/** Width / height. A thin panorama or a tall strip shows the subject too small
 *  to learn from at the size a lesson draws it. */
const MIN_RATIO = 0.6;
const MAX_RATIO = 2.0;
export const PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Drawings (road signs, symbols, flags): the archive keeps them as SVG and
 *  serves a PNG rendering at the thumbnail width. Only that PNG is fetched,
 *  never the SVG itself, and it is laid on white before it is kept. */
const DRAWING_MIMES = new Set(['image/svg+xml']);
/** The largest drawing the app lays on white: the archive renders at the
 *  thumbnail width, so anything bigger is not its rendering. */
const DRAWING_MAX_SIDE = 2000;

export function plainText(html, max = 300) {
    return String(html ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}

const metaValue = (meta, key) => plainText(meta?.[key]?.value, 400);

/** A licence's deed, kept only on creativecommons.org: a credit link labelled
 *  with a licence opens that licence, never another site. */
export function licenceLink(raw) {
    try {
        const u = new URL(String(raw ?? '').trim().replace(/^http:/, 'https:'));
        if (u.protocol !== 'https:' || u.username || u.password || u.host !== 'creativecommons.org') return null;
        return u.toString().slice(0, 300);
    } catch { return null; }
}

/**
 * The licence a file may be used under here, or null. Kept: CC0, public
 * domain, CC BY and CC BY-SA (any version, ported or not). Dropped: anything
 * non-commercial or no-derivatives, GFDL-only (it asks for its whole text to
 * travel with the copy), fair use, and anything the archive marks non-free or
 * restricted (personality rights, trademarks, insignia): a learning app is
 * not the place to decide those are fine.
 */
export function licenceOf(meta) {
    if (!meta || typeof meta !== 'object') return null;
    if (/^true$/i.test(metaValue(meta, 'NonFree'))) return null;
    if (metaValue(meta, 'Restrictions')) return null;
    const code = metaValue(meta, 'License').toLowerCase();
    const short = metaValue(meta, 'LicenseShortName');
    if (/\b(nc|nd)\b/i.test(`${code} ${short}`.replace(/-/g, ' '))) return null;
    let kind = null;
    if (code === 'cc0' || /^cc0\b/i.test(short)) kind = 'cc0';
    else if (code === 'pd' || code.startsWith('pd-') || /^public domain\b/i.test(short)) kind = 'pd';
    else if (/^cc-by-sa-\d(\.\d)?(-[a-z]{2,3})?$/.test(code) || /^cc by-sa \d(\.\d)?\b/i.test(short)) kind = 'by-sa';
    else if (/^cc-by-\d(\.\d)?(-[a-z]{2,3})?$/.test(code) || /^cc by \d(\.\d)?\b/i.test(short)) kind = 'by';
    if (!kind) return null;
    // A short name the course file importer would refuse ("CC-BY 4.0"), or
    // none, gives way to one built from the code in the form it accepts
    // ("CC BY-SA 4.0"), so the photo survives a round trip.
    const fromCode = () => code.replace(/-[a-z]{2,3}$/, '').replace(/^cc-by-sa-/, 'CC BY-SA ').replace(/^cc-by-/, 'CC BY ');
    const importable = /^(cc0\b|public domain\b|cc by(-sa)? \d(\.\d)?\b)/i.test(short);
    return {
        kind,
        name: importable ? short : (kind === 'cc0' ? 'CC0' : kind === 'pd' ? 'Public domain' : fromCode()),
        url: licenceLink(metaValue(meta, 'LicenseUrl')),
    };
}

/** Who to credit: the archive's own attribution text when the file asks for
 *  one, else its author. A CC BY file with neither is not kept. A file with no
 *  author template carries the archive's own note around the uploader's name
 *  ("No machine-readable author provided. X assumed (based on copyright
 *  claims)."): the credit is the name. */
export function authorOf(meta) {
    const raw = metaValue(meta, 'Attribution') || metaValue(meta, 'Artist');
    const assumed = raw.match(/^No machine-readable author provided\.\s*(.+?)\s+assumed\s*\(based on copyright claims\)\.?$/i);
    if (/^No machine-readable author provided\b/i.test(raw) && !assumed) return null;
    const name = (assumed ? assumed[1] : raw).slice(0, 200);
    // Some uploads carry a script's empty value for a name.
    return /^(undefined|null|nan)?$/i.test(name) ? null : name;
}

export const httpsOn = (raw, hosts) => {
    try {
        const u = new URL(String(raw).replace(/^\/\//, 'https://'));
        // `host`, not `hostname`: an address with a port of its own is not
        // the archive's.
        if (u.protocol !== 'https:' || u.username || u.password
            || !(typeof hosts === 'string' ? u.host === hosts : hosts.has(u.host))) return null;
        // The archive tags addresses with campaign parameters; they are
        // stripped.
        for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
        return u.toString();
    } catch { return null; }
};

/**
 * One search result as a candidate, or null with nothing kept: the licence,
 * author, type, size and shape rules, and both addresses on the archive's own
 * hosts. Exported for the gate.
 */
export function candidateOf(page) {
    const ii = page?.imageinfo?.[0];
    const title = String(page?.title || '');
    if (!ii || !title.startsWith('File:')) return null;
    const drawing = DRAWING_MIMES.has(ii.mime);
    if (!drawing && !PHOTO_MIMES.has(ii.mime)) return null;
    // A drawing has no size of its own: its rendering's is the one shown. One
    // the archive did not render is not kept, since the SVG is never fetched.
    if (drawing && (!ii.thumburl || ii.thumburl === ii.url)) return null;
    const w = Number(drawing ? ii.thumbwidth : ii.width), h = Number(drawing ? ii.thumbheight : ii.height);
    // A sign is often taller than wide or square: a drawing is judged by its
    // longer side, and its shape only against the strips no lesson can show.
    if (drawing ? !(Math.max(w, h) >= MIN_WIDTH && Math.min(w, h) >= MIN_HEIGHT / 2) : !(w >= MIN_WIDTH && h >= MIN_HEIGHT)) return null;
    const ratio = w / h;
    if (ratio < (drawing ? 1 / MAX_RATIO : MIN_RATIO) || ratio > MAX_RATIO) return null;
    const meta = ii.extmetadata || {};
    const licence = licenceOf(meta);
    if (!licence) return null;
    const author = authorOf(meta);
    if (!author && (licence.kind === 'by' || licence.kind === 'by-sa')) return null;
    const thumb = httpsOn(drawing ? ii.thumburl : (ii.thumburl || ii.url), FILE_HOSTS);
    if (!thumb) return null;
    const source = httpsOn(ii.descriptionurl, API_HOST)
        || httpsOn(`https://${API_HOST}/wiki/${encodeURIComponent(title.replace(/ /g, '_')).replace(/^File%3A/i, 'File:')}`, API_HOST);
    // Only a source the course file importer takes back (curriculumSchema.js
    // `httpsUrl`): a long title in another script escapes to more than its
    // limit, and that photo would be kept here and dropped on import.
    if (!source || source.length > SOURCE_MAX || !new URL(source).pathname.startsWith('/wiki/File:')) return null;
    return {
        title: title.slice(0, 300),
        thumb,
        source,
        width: Number(ii.thumbwidth) || Math.min(w, PHOTO_WIDTH),
        height: Number(ii.thumbheight) || Math.round(Math.min(w, PHOTO_WIDTH) / ratio),
        licence,
        author,
        description: metaValue(meta, 'ImageDescription').slice(0, 160),
        categories: metaValue(meta, 'Categories').split('|').map(s => s.trim()).filter(Boolean).slice(0, 6),
        order: Number(page.index) || 0,
        drawing,
    };
}

/** How a candidate is shown to the model that picks: words only. */
const candidateLabel = (c) => {
    const name = c.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');
    const bits = [c.drawing ? `${name} (drawing)` : name];
    if (c.description) bits.push(`description: ${c.description}`);
    if (c.categories.length) bits.push(`categories: ${c.categories.join('; ')}`);
    bits.push(`${c.width}x${c.height}`);
    return bits.join(' | ').slice(0, 420);
};

/** Wikimedia refuses generic agents; this one names the app and where to
 *  reach its maintainers, and nothing about the person using it. */
export function commonsUserAgent() {
    let version = '0';
    try { version = appVersion().version || '0'; } catch { }
    return `Terramentor/${version} (${REPO_URL}; photo search for course topics) Node.js/${process.versions.node}`;
}

let fetchImpl = safeFetch;
let queue = makeThrottledQueue(REQUEST_GAP_MS);
/** Files a learner is looking at on the screen: one at a time, with no pause. With the queue above
 *  that is two at once, the most the archive allows (wikitech.wikimedia.org/wiki/Robot_policy). */
const shownLane = makeThrottledQueue(0);
export let waitFor = (ms, signal) => new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
    if (signal?.aborted) return stop();
    const onAbort = () => { clearTimeout(t); stop(); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
});

/** For the gate: answer the archive's requests from a stub, with no gap. */
export function setPhotoFetchForTest(fn, { gapMs = 0, wait = () => Promise.resolve() } = {}) {
    fetchImpl = fn || safeFetch;
    queue = makeThrottledQueue(fn ? gapMs : REQUEST_GAP_MS);
    waitFor = fn ? wait : waitFor;
}

/** The search's own "I am full", which it gives to one search and not to the next. */
const SEARCH_FULL = 'cirrussearch-too-busy-error';
class ArchiveBusy extends Error {
    /** @param {string} msg @param {boolean} [searchFull] only the search is full, not the archive */
    constructor(msg, searchFull = false) { super(msg); this.name = 'ArchiveBusy'; this.searchFull = searchFull; }
}
class ArchiveOff extends Error {
    constructor() { super('web search was turned off'); this.name = 'ArchiveOff'; }
}

/**
 * A queued request's wait ends with its signal: a Stop never waits out the
 * other jobs' requests ahead of it (a course finding photos for a dozen topics).
 * The queued task still checks the signal when its turn comes and does nothing.
 */
export function untilAborted(signal, pending) {
    if (!signal) return pending;
    return new Promise((resolve, reject) => {
        const stop = () => reject(signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        if (signal.aborted) { pending.catch(() => { }); return stop(); }
        signal.addEventListener('abort', stop, { once: true });
        pending.then(
            (v) => { signal.removeEventListener('abort', stop); resolve(v); },
            (e) => { signal.removeEventListener('abort', stop); reject(e); },
        );
    });
}

const onArchive = (next) => next.protocol === 'https:' && !next.username && !next.password
    && (next.host === API_HOST || FILE_HOSTS.has(next.host));

/**
 * One request, in the queue. A 429, a 503 or a lag answer is waited out once
 * for its Retry-After; a second one stops the run (`ArchiveBusy`), so the app
 * never hammers a server that asked it to slow down. `mayAsk()` is asked when
 * the request's turn comes, not when it is queued, and again before each
 * connection (after the name lookup, and at a redirect): a permission taken back
 * by then sends nothing more (`ArchiveOff`). `patient: false` stops at the first
 * "slow down", for a caller with another way to ask; `patient: 'archive'` only
 * where the search alone is full.
 * @param {string} url
 * @param {{ signal?: AbortSignal, read: string, stats: any, maxBytes?: number, mayAsk?: () => boolean, patient?: boolean | string, lane?: (task: () => Promise<any>) => Promise<any> }} how
 */
export async function archiveRequest(url, { signal, read, stats, maxBytes = PHOTO_BYTES, mayAsk, patient = true, lane = queue }) {
    const attempts = patient ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
        // Stopped already: take no place in the queue, which would hold the next job up.
        if (signal?.aborted) throw signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        const out = await untilAborted(signal, lane(async () => {
            if (signal?.aborted) throw signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' });
            if (mayAsk && !mayAsk()) throw new ArchiveOff();
            stats.requests++;
            let connected = false;
            const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
            const res = await fetchImpl(url, {
                headers: { 'User-Agent': commonsUserAgent(), 'Api-User-Agent': commonsUserAgent(), Accept: read === 'json' ? 'application/json' : read === 'audio' ? 'audio/*' : 'image/*' },
                allowRedirect: onArchive,
                beforeConnect: () => {
                    if (mayAsk && !mayAsk()) {
                        if (!connected) stats.requests--; // counted, but never sent
                        throw new ArchiveOff();
                    }
                    connected = true;
                },
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
            const retryAfter = Math.min(Math.max(Number(res.headers.get('retry-after')) || 5, 1), RETRY_AFTER_CAP_S);
            if (res.status === 429 || res.status === 503) {
                await res.body?.cancel?.().catch(() => { });
                return { busy: retryAfter, status: res.status };
            }
            if (!res.ok) {
                await res.body?.cancel?.().catch(() => { });
                throw Object.assign(new Error(`the photo archive answered ${res.status}`), { status: res.status });
            }
            if (read === 'json') {
                const json = await readCappedJson(res, API_BODY_BYTES);
                // The search has a queue of its own and says so with a 200 when it is full.
                if (json?.error?.code === 'maxlag' || json?.error?.code === SEARCH_FULL) return { busy: retryAfter, status: json.error.code };
                if (json?.error) throw Object.assign(new Error(`the photo archive refused the search (${plainText(json.error.code, 40)})`), { refused: true });
                return { json };
            }
            const len = Number(res.headers.get('content-length'));
            if (len > maxBytes) {
                await res.body?.cancel?.().catch(() => { });
                throw new Error('the file is larger than the app keeps');
            }
            // Bounded while it streams: a body with no length is cut off at
            // the cap instead of being read whole first.
            const buf = Buffer.from(await boundedResponse(res, { bodyBytes: maxBytes }).arrayBuffer());
            if (buf.length > maxBytes) throw new Error('the file is larger than the app keeps');
            return { buf };
        }));
        if (!out.busy) return out;
        stats.waited++;
        const searchFull = out.status === SEARCH_FULL;
        if (attempt === attempts - 1 || (searchFull && patient === 'archive')) throw new ArchiveBusy(`the photo archive asked to slow down (${out.status})`, searchFull);
        await waitFor(out.busy * 1000, signal);
    }
    throw new ArchiveBusy('the photo archive asked to slow down');
}

/**
 * The archive's photos for one search, filtered; best search match first.
 * `results` are asked for and at most `shown` come back. `titles: true` finds
 * only files whose name starts with the words, through the lookup behind the
 * archive's search box: it still answers when the full search is too busy to.
 * `byText: true` ranks by the words alone. The archive's own ranking of files is
 * dear, and it lets few programs use that at once; this one is answered more often.
 */
export async function searchCommons(search, { signal, stats, mayAsk, patient, titles = false, byText = false, results = SEARCH_RESULTS, shown = CANDIDATES_SHOWN }) {
    const url = new URL(COMMONS_API);
    const params = {
        action: 'query', format: 'json', formatversion: '2', maxlag: '5',
        ...(titles
            ? { generator: 'prefixsearch', gpssearch: search, gpsnamespace: '6', gpslimit: String(results) }
            : { generator: 'search', gsrsearch: `${search} filetype:bitmap|drawing`, gsrnamespace: '6', gsrlimit: String(results), ...(byText ? { gsrqiprofile: 'classic_noboostlinks' } : {}) }),
        prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: String(PHOTO_WIDTH),
        iiextmetadatafilter: 'LicenseShortName|License|LicenseUrl|Artist|Attribution|NonFree|Restrictions|ImageDescription|Categories',
        iiextmetadatalanguage: 'en',
    };
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const { json } = await archiveRequest(url.toString(), { signal, read: 'json', stats, mayAsk, patient });
    const pages = Array.isArray(json?.query?.pages) ? json.query.pages : [];
    return pages.map(candidateOf).filter(Boolean).sort((a, b) => a.order - b.order).slice(0, shown);
}

/**
 * A drawing's rendering laid on white, as a PNG. Its corners are see-through
 * (a round sign), and on a dark theme a black symbol on nothing would vanish.
 * The size is read off the header before anything is decoded.
 */
async function onWhite(buf) {
    const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
    if (!(width > 0 && height > 0 && width <= DRAWING_MAX_SIDE && height <= DRAWING_MAX_SIDE)) {
        throw new Error('the drawing is larger than the app keeps');
    }
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(buf);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toBuffer('image/png');
}

export async function downloadPhoto(candidate, { signal, stats, mayAsk, onScreen = false }) {
    let { buf } = await archiveRequest(candidate.thumb, { signal, read: 'bytes', stats, mayAsk, ...(onScreen ? { lane: shownLane } : {}) });
    let type = sniffMediaType(buf);
    if (!type || !PHOTO_MIMES.has(type.mime)) throw new Error('the archive sent something that is not a photo');
    if (candidate.drawing) {
        // The archive renders a drawing as PNG; anything else is not that.
        if (type.mime !== 'image/png') throw new Error('the archive sent something that is not a drawing\'s rendering');
        buf = await onWhite(buf);
        type = sniffMediaType(buf);
    }
    return { buf, type };
}

const cleanLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
/** A model's words about an example, without any address in them: a name is
 *  shown and searched for, never followed. */
const modelLine = (s, n) => cleanLine(String(s ?? '').replace(/\b(?:https?|ftp|data|file):\S*/gi, ' ').replace(/\bwww\.\S+/gi, ' '), n);

/**
 * Which topics are learned by sight, and their examples, from one call.
 * Returns `[{ nodeId, examples: [{ name, search, shows, answer }] }]`, only for
 * the topics given, at most MAX_SIGHT_TOPICS of them. `known`: the answers the
 * course's photos already carry; the model is shown them and their spelling wins.
 * `taken`: the searches the course already lists, lower case; an example
 * searched the same is dropped, and the ones this call keeps are added to it.
 */
export async function planPhotos(project, topics, { signal, answered, known = [], taken = new Set() } = {}) {
    if (!topics.length) return [];
    const prompt = AI_PROMPTS.photo_plan(project.name, project.description || '', topics,
        { lang: getProjectLanguage(project.id), known });
    const raw = await structureCall(prompt, { signal, label: 'photo plan', answered, callId: 'photos.plan' });
    const parsed = parseCreationJson(raw);
    const list = Array.isArray(parsed?.topics) ? parsed.topics : [];
    const seen = new Set();
    const out = [];
    // One spelling per answer across the course: the first one met, so
    // "Great tit" and "great tit" are one option in practice.
    const spelling = new Map(known.map(a => cleanLine(a, 80)).filter(Boolean).map(a => [a.toLowerCase(), a]));
    // An answer that is the example's own name ("koolmees" for "Koolmees")
    // takes the name's spelling, so an option reads like a name.
    const answerOf = (raw, name) => {
        let a = modelLine(raw, 80);
        if (!a) return null;
        const key = a.toLowerCase();
        if (key === name.toLowerCase()) a = name;
        if (!spelling.has(key)) spelling.set(key, a);
        return spelling.get(key);
    };
    // An example is listed under one topic only: the first that names it,
    // in this call or an earlier one for the same course.
    const names = taken;
    for (const t of list) {
        const idx = Number(t?.topic);
        if (!Number.isInteger(idx) || idx < 1 || idx > topics.length || seen.has(idx)) continue;
        const examples = [];
        for (const e of Array.isArray(t.examples) ? t.examples : []) {
            const name = modelLine(e?.name, 160);
            const search = modelLine(e?.search, 160).replace(/["*|<>\[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
            if (!name || !search || names.has(search.toLowerCase())) continue;
            names.add(search.toLowerCase());
            examples.push({ name, search, shows: modelLine(e?.shows, 300), answer: answerOf(e?.answer, name) });
            if (examples.length >= MAX_EXAMPLES) break;
        }
        if (!examples.length) continue;
        seen.add(idx);
        out.push({ nodeId: topics[idx - 1].id, examples });
        if (out.length >= MAX_SIGHT_TOPICS) break;
    }
    // Once the course names its photos, one the model gave no answer would be
    // named by its topic's title in practice, an option beside the species
    // or styles that no learner could tell from a photo: it is not kept.
    if (!spelling.size) return out;
    return out.map(t => ({ ...t, examples: t.examples.filter(e => e.answer) })).filter(t => t.examples.length);
}

/** For each example, the candidates the model picked, best first, by number; null when its answer cannot be read. */
export async function choosePhotos(topicTitle, examples, { signal, answered } = {}) {
    const prompt = AI_PROMPTS.photo_choice(topicTitle, examples.map(e => ({
        subject: e.subject, shows: e.shows, candidates: e.candidates.map(c => ({ label: candidateLabel(c) })),
    })));
    const raw = await structureCall(prompt, { signal, label: 'photo choice', answered, callId: 'photos.choose' });
    const parsed = parseCreationJson(raw);
    if (!Array.isArray(parsed?.picks)) return null;
    const picks = examples.map(() => []);
    for (const p of parsed.picks) {
        const e = Number(p?.example);
        if (!Number.isInteger(e) || e < 1 || e > examples.length) continue;
        for (const c of Array.isArray(p.candidates) ? p.candidates : []) {
            const k = Number(c);
            // Checked first: an example named twice cannot grow past the limit.
            if (picks[e - 1].length >= PICKS_PER_EXAMPLE) break;
            if (!Number.isInteger(k) || k < 1 || k > examples[e - 1].candidates.length) continue;
            if (!picks[e - 1].includes(k - 1)) picks[e - 1].push(k - 1);
        }
    }
    return picks;
}

/** How often a call to mark a photo failed since the app started, by photo id
 *  (for the file it held then). One that keeps failing goes behind the
 *  course's other photos, and after MARK_TRIES waits for the next start: it
 *  never holds the others back nor costs a call in every run. */
const markFailures = new Map();
const MARK_TRIES = 3;
/** This many photos in a row whose model gave no answer end a run's marks pass:
 *  it is down or refuses the key, and each further call may wait out its timeout. */
const MARK_DOWN = 3;
const failuresOf = (r) => { const f = markFailures.get(r.id); return f?.hash === r.hash ? f.n : 0; };

/** True only when the vision job's model is known to see images ('yes'), for
 *  the look at each photo before it is kept: up to two looks per example, so a
 *  catalogue entry alone ('listed') never sends this many photos to a billed
 *  model. The marks pass after the search takes 'listed' as well, on at most
 *  MAX_MARKED photos (server/photoMarks.js). A model that only might see would
 *  also invent what it was shown. `listed`: for a run the learner started
 *  themselves (a deck they asked for), which takes the catalogue's word.
 *  `signal`: the run asking. */
async function visionReady({ signal = null, listed = false } = {}) {
    try {
        const head = firstChoice('vision');
        if (!head?.enabled || !head.model) return false;
        const cap = await visionAvailability(head.model, head, { signal });
        return cap === 'yes' || (listed && cap === 'listed');
    } catch { return false; }
}

/** Does the photo show the example? `{ ok, by }`; a failed look is `ok: null`
 *  (unchecked, kept as the archive and the picker chose it). */
async function lookAtPhoto(buf, mime, row, { signal, drawing = false, listed = false }) {
    const answered = {};
    try {
        const what = `${cleanLine(row.subject, 160)}${row.shows ? `, showing ${cleanLine(row.shows, 240)}` : ''}`;
        // A drawing is kept only for a flat design (a sign, a symbol, a flag),
        // which a clean drawing shows better than a photo of it in the street.
        const prompt = drawing
            ? `Is this a clear drawing of ${what}? `
                + 'Answer "yes" only when the subject is itself a flat design (a sign, symbol, flag, logo or emblem) and this is that exact design, whole and readable; '
                + 'answer "no" for a different design, a similar one from another country or set, or a drawing standing in for a real building, animal, plant or other thing. '
                + 'Output ONLY a JSON object: {"ok": true} or {"ok": false}.'
            : `Is this a photograph of ${what}? `
                + 'Answer "no" for a drawing, map, plan, model, postcard, a different building or thing, or a photo where it is too small or hidden to learn its look from; '
                + 'when the subject is itself a drawing, painting or other artwork, a clear picture of that work is a "yes"; '
                + 'when it is a sign or symbol, a clear photo where it can be read is a "yes". '
                + 'Output ONLY a JSON object: {"ok": true} or {"ok": false}.';
        const text = await transcribeImageToText(buf, { prompt, mime, timeout: 60_000, signal, answered, seenOnly: listed ? 'listed' : true, callId: 'photos.look' });
        const m = String(text || '').match(/"ok"\s*:\s*(true|false)/i);
        if (!m) return { ok: null, by: null };
        return { ok: m[1].toLowerCase() === 'true', by: aiProvenance({ job: 'vision', answered }) };
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { ok: null, by: null };
    }
}

const fileNameFor = (candidate, ext) => {
    const base = candidate.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, '_').slice(0, 120) || 'photo';
    return `${base}.${ext}`;
};

/**
 * Store a photo in the library under the words that say what it shows (`alt`),
 * with the model that wrote them named. Returns its hash and file name.
 * @param {number} projectId @param {{ candidate: any, buf: Buffer, type: { mime: string, ext: string } }} photo
 * @param {{ alt: string, generatedBy?: string | null }} words
 */
export function storePhoto(projectId, { candidate, buf, type }, { alt, generatedBy = null }) {
    const { hash, size } = keepFile('media', buf);
    const name = fileNameFor(candidate, type.ext);
    stmt(`INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size)
        VALUES (?, ?, ?, ?, 'image', ?)`).run(projectId, hash, name, type.mime, size);
    // The file carries the course's words for it (the same text the screen
    // uses as its alt), so a screen reader has it and the describe-pictures
    // sweep does not send the photo to a model as an undescribed card picture.
    stmt(`UPDATE media_files SET description = ?, described_by = 'author', generated_by = ?
        WHERE project_id = ? AND hash = ? AND (description IS NULL OR description = '')`).run(alt.slice(0, 1000), generatedBy, projectId, hash);
    return { hash, name };
}

function keepPhoto(projectId, row, candidate, buf, type, checkedBy) {
    const { hash } = storePhoto(projectId, { candidate, buf, type }, {
        alt: row.shows ? `${row.subject}. ${row.shows}` : row.subject, generatedBy: row.generated_by ?? null,
    });
    stmt(`UPDATE node_photos SET status = 'found', hash = ?, width = ?, height = ?, file_title = ?,
            author = ?, licence = ?, licence_url = ?, source_url = ?, checked_by = ?, marks = NULL, marked_by = NULL
        WHERE id = ?`).run(hash, candidate.width, candidate.height, candidate.title, candidate.author,
        candidate.licence.name, candidate.licence.url, candidate.source, checkedBy, row.id);
}

/** The examples still to be searched for, of a topic that was not deleted meanwhile. */
const pendingOf = (nodeId) => stmt(`SELECT p.* FROM node_photos p JOIN live_nodes n ON n.id = p.node_id JOIN live_projects c ON c.id = n.project_id
    WHERE p.node_id = ? AND p.status = 'pending' ORDER BY p.position, p.id`).all(nodeId);
const rowsOf = (nodeId) => stmt('SELECT * FROM node_photos WHERE node_id = ? ORDER BY position, id').all(nodeId);

/** Runs in progress, by project: `{ controller, nodes: Set<nodeId> }`. */
const running = new Map();
/** The searches, one after the other: the archive takes one request at a time.
 *  A run leaves it once its topics are searched, before it marks anything. */
let chain = Promise.resolve();
/** The photos waiting for the vision model, one at a time across every course:
 *  a search looking at one and a marks pass marking one take turns, photo by
 *  photo, so neither spends its call's time waiting behind the other's on a
 *  model that answers one call at a time, and neither waits for more than the
 *  photos already in line. */
let visionLine = Promise.resolve();
/** Run `fn` when this photo's turn comes. A run stopped while it waits throws
 *  at once; its place is given up only when its turn has come, so nobody
 *  behind it passes the photo still out. */
export async function inVisionTurn(signal, fn) {
    const turn = visionLine;
    let leave;
    visionLine = new Promise((r) => { leave = () => { turn.then(r); }; });
    let onStop;
    const stopped = new Promise((r) => { onStop = r; signal.addEventListener('abort', r, { once: true }); });
    try {
        if (!signal.aborted) await Promise.race([turn, stopped]);
        if (signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        return await fn();
    } finally {
        signal.removeEventListener('abort', onStop);
        leave();
    }
}

export const photosRunning = (projectId) => running.has(Number(projectId));
/**
 * How each course's last whole-course run ended, since the server started: `{
 * outcome, topics, found }`.
 */
const lastRuns = new Map();
export function lastPhotoRun(projectId) {
    const run = lastRuns.get(Number(projectId)) ?? null;
    // Its promise to look again ends with the last search the app makes by itself.
    if (run?.refusal?.messageKey !== BUSY.messageKey || Object.keys(owedIn(Number(projectId))).length) return run;
    const { refusal: _, ...rest } = run;
    return rest;
}
/** Topics whose last search ended for want of room, since the server started: id -> what the learner reads. */
const noRoomFor = new Map();

/** What the learner reads where a busy archive left photos for later. */
const BUSY = keyed("The photo archive was too busy to answer. Your course is fine, and the app will look for its photos again by itself.");

/** Examples a busy archive gave no answer for: ONE settings row, `{ [example id]:
 *  { p, tries, at, asked } }`: the course, the tries made by itself, when the next
 *  is due, and whether the learner had asked for that search. */
const OWED_KEY = 'photos_owed';
function owedPhotos() {
    try {
        const all = JSON.parse(stmt('SELECT value FROM settings WHERE key = ?').get(OWED_KEY)?.value || '{}');
        // An entry with no time or course could never come due, and would keep the timer going.
        return Object.fromEntries(Object.entries(all).filter(([, o]) => [o?.p, o?.tries, o?.at].every(Number.isFinite)));
    } catch { return {}; }
}
const owedIn = (projectId) => Object.fromEntries(Object.entries(owedPhotos()).filter(([, o]) => o?.p === projectId));
/** Still without a photo, also while it is being searched for; found or deleted is not. */
const isOwed = (projectId, id) => !!stmt(`SELECT 1 FROM node_photos p
    JOIN live_nodes n ON n.id = p.node_id JOIN live_projects c ON c.id = n.project_id
    WHERE p.id = ? AND n.project_id = ? AND p.status IN ('none', 'pending')`).get(Number(id), projectId);
/** `mine`: all that is owed to this course from now on. */
function keepOwed(projectId, mine) {
    const all = Object.entries(owedPhotos());
    const others = all.filter(([, o]) => o?.p !== projectId);
    const kept = Object.entries(mine).filter(([id]) => isOwed(projectId, id));
    if (!kept.length && others.length === all.length) return;
    stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(OWED_KEY, JSON.stringify(Object.fromEntries([...others, ...kept])));
}
/** A run is over: what it leaves for later. What an earlier run left on topics
 *  this one did not search stays as it was. A run the app made itself (`auto`, its
 *  examples) has its try counted already; stopped by the learner, it was the last. */
function settleOwed(projectId, { outcome, owed = [], searched = [] }, { auto, asked }) {
    const mine = owedIn(projectId);
    if (auto) { for (const id of auto) if (!owed.includes(id)) delete mine[id]; }
    else if (outcome !== 'cancelled') {
        const nodeOf = stmt('SELECT node_id FROM node_photos WHERE id = ?');
        if (outcome !== 'failed') for (const id of Object.keys(mine)) if (searched.includes(nodeOf.get(Number(id))?.node_id)) delete mine[id];
        for (const id of owed) mine[id] = { p: projectId, tries: 0, at: Date.now() + LATER_MS[0], asked };
    }
    keepOwed(projectId, mine);
    resumeOwedPhotos();
}
let laterTimer = null;
/** No search by itself in the server's first minute. Counted from the start, so
 *  runs that end one after another never push back one that is due. */
const FIRST_LATER = Date.now() + 60_000;
/** Wait for the next search that is due; also as the server starts. */
export function resumeOwedPhotos() {
    clearTimeout(laterTimer);
    const due = Object.values(owedPhotos()).map(o => Number(o?.at) || 0);
    if (!due.length) return;
    laterTimer = setTimeout(() => { try { lookForOwed(); } catch { /* looked for at the next start */ } }, Math.min(Math.max(Math.min(...due), FIRST_LATER, Date.now() + 1000) - Date.now(), 24 * 60 * 60_000));
    laterTimer.unref();
}
/** Search again, in the background, for the photos that are due. */
export function lookForOwed(now = Date.now()) {
    const aiOff = !getAISettings().enabled || !aiMayWork();
    const due = Object.entries(owedPhotos()).filter(([, o]) => o?.at <= now);
    for (const projectId of new Set(due.map(([, o]) => o.p))) {
        const mine = owedIn(projectId);
        const rows = [];
        // Not now, and no try spent on it.
        const wait = aiOff || running.has(projectId);
        for (const [id, o] of due.filter(([, o]) => o.p === projectId)) {
            if (wait) { mine[id] = { ...o, at: now + LATER_MS[1] }; continue; }
            // The setting turned off meanwhile ends what creation began, not what the learner asked for.
            if ((o.asked || photosWanted()) && isOwed(projectId, id)) rows.push(Number(id));
            // Counted before it starts, so one cut off with the app is not made without end.
            const tries = o.tries + 1;
            if (rows.includes(Number(id)) && tries < LATER_MS.length) mine[id] = { ...o, tries, at: now + LATER_MS[tries] };
            else delete mine[id];
        }
        keepOwed(projectId, mine);
        if (rows.length) startPhotos(projectId, { rows });
    }
    resumeOwedPhotos();
}

/** Courses a whole-course run went through to the end: ONE settings row
 *  holding their ids (as `placement_dismissed`). Their page stops offering
 *  Find photos, so a course with no topic learned by sight is not offered it
 *  again; a topic's own Look again still works. */
const LOOKED_KEY = 'photos_looked_for';
function lookedIds() {
    try {
        const list = JSON.parse(stmt('SELECT value FROM settings WHERE key = ?').get(LOOKED_KEY)?.value || '[]');
        return Array.isArray(list) ? list.filter(Number.isInteger) : [];
    } catch { return []; }
}
export const photosLookedFor = (projectId) => lookedIds().includes(Number(projectId));
function markLookedFor(projectId) {
    const ids = new Set(lookedIds());
    if (ids.has(projectId)) return;
    ids.add(projectId);
    stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(LOOKED_KEY, JSON.stringify([...ids]));
}
const nodeRunning = (nodeId, projectId) => !!running.get(Number(projectId))?.nodes.has(Number(nodeId));

export function topicsInOrder(projectId) {
    return stmt(`
        WITH RECURSIVE ordered AS (
            SELECT id, printf('%08d-%010d', COALESCE(position, 0), id) AS path
            FROM live_nodes nodes WHERE project_id = ? AND parent_id IS NULL
            UNION ALL
            SELECT c.id, o.path || '/' || printf('%08d-%010d', COALESCE(c.position, 0), c.id)
            FROM live_nodes c JOIN ordered o ON c.parent_id = o.id
        )
        SELECT n.id, n.title, n.description
        FROM ordered o JOIN live_nodes n ON n.id = o.id
        WHERE ${WORK_LEAF}
        ORDER BY o.path
    `).all(projectId);
}

/**
 * The first of an example's picked candidates that can be kept: not used yet,
 * downloaded, and not refused by the look where a model sees images. Null when
 * none is left. `used`: the file titles and hashes taken already.
 */
async function firstGoodPhoto({ about, candidates, picks }, run, used) {
    for (const k of picks) {
        const candidate = candidates[k];
        if (used.files.has(candidate.title)) continue;
        let photo;
        try { photo = await downloadPhoto(candidate, run); }
        catch (err) { if (err instanceof ArchiveBusy || err?.name === 'AbortError') throw err; run.stats.failed++; continue; }
        const hash = sha256(photo.buf);
        if (used.hashes.has(hash)) continue;
        let checkedBy = null;
        if (run.vision && run.stats.looked < (run.maxLooks ?? MAX_VISION_CHECKS)) {
            run.stats.looked++;
            const look = await inVisionTurn(run.signal, () => lookAtPhoto(photo.buf, photo.type.mime, about, { signal: run.signal, drawing: candidate.drawing, listed: run.listed }));
            if (look.ok === false) { run.stats.refusedByLook++; continue; }
            if (look.ok === true) checkedBy = look.by;
        }
        used.hashes.add(hash);
        used.files.add(candidate.title);
        return { candidate, ...photo, checkedBy };
    }
    return null;
}

/** The words a file's name would start with: "The heart diagram" to "heart diagram". */
export const titleWords = (words) => words.replace(/^(?:the|an?|de|het|een|der|die|das|le|la|les|el|los|las|il)\s+(?=\S)|^l['’]/iu, '') || words;

/**
 * One search, asked another way each time the archive says its search is full:
 * by the words alone, then by the start of a file's name, which the example's
 * own name is likelier to be than the longer words of its search. `byTitle`:
 * only that last way answered, so nothing found is no proof that there is nothing.
 * `e.named`: this run looked the names up already, and a minute later they say
 * the same; a later run starts afresh.
 */
export async function searchAnyWay(e, run) {
    for (const how of [{}, { byText: true }]) {
        try { return { candidates: await searchCommons(e.search, { ...run, ...how, patient: 'archive' }), byTitle: false }; }
        catch (err) { if (!(err instanceof ArchiveBusy && err.searchFull)) throw err; }
    }
    const names = e.named ? [] : [...new Set([e.search, e.name ?? e.subject].map(titleWords))];
    for (const name of names) {
        const candidates = await searchCommons(name, { ...run, titles: true, patient: 'archive' });
        if (candidates.length) return { candidates, byTitle: true, named: true };
    }
    e.named = true;
    throw new ArchiveBusy(`the photo archive asked to slow down (${SEARCH_FULL})`, true);
}

/**
 * Search the archive for each example; `failed` counts searches with no answer.
 * A search the archive was too full for costs that example only (`busy`).
 */
async function searchEach(examples, run) {
    let failed = 0;
    let error = null;
    for (const e of examples) {
        e.candidates = [];
        e.picks = [];
        if (run.spent?.()) { e.failed = e.busy = true; failed++; continue; }
        try { Object.assign(e, await searchAnyWay(e, run)); }
        catch (err) {
            if ((err instanceof ArchiveBusy && !err.searchFull) || err?.name === 'AbortError') throw err;
            e.failed = true;
            e.busy = err instanceof ArchiveBusy;
            failed++;
            error = err;
        }
    }
    return { failed, error };
}

/** Have the model pick among what was found, into each example's `picks`. */
async function pickFor(title, examples, run) {
    const withCandidates = examples.filter(e => e.candidates.length);
    if (!withCandidates.length) return;
    const chosen = await choosePhotos(title, withCandidates, { signal: run.signal });
    // An answer nobody can read picked nothing: a deck asks again, a course goes on without.
    withCandidates.forEach((e, i) => { e.picks = chosen?.[i] ?? []; if (!chosen) e.failed = true; });
}

/** Search, pick, look and keep, for one topic's pending examples. One the archive was
 *  too full for stays pending and goes on `run.owed`, to be asked for again. */
async function findForTopic(projectId, node, run) {
    const rows = pendingOf(node.id);
    if (!rows.length) return;
    const examples = rows.map(r => ({ row: r, about: r, subject: r.subject, shows: r.shows, search: r.search || r.subject, named: run.named.has(r.id) }));
    const searched = await searchEach(examples, run);
    const busy = examples.filter(e => e.busy);
    for (const e of busy) run.owed.add(e.row.id);
    for (const e of examples) if (e.named) run.named.add(e.row.id);
    // Not one search reached the archive (offline, the archive failing): the
    // topic failed, which the run counts, so a run where every topic did ends
    // failed instead of saying no photo fit.
    if (searched.failed === rows.length && !busy.length) throw searched.error;
    run.stats.failed += searched.failed - busy.length;
    await pickFor(node.title, examples, run);
    // One picture is kept once in a course: practice and cards ask it once,
    // so a second copy under another topic would only take an example's place.
    const inCourse = stmt(`SELECT p.hash, p.file_title FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
        WHERE n.project_id = ? AND p.hash IS NOT NULL`).all(projectId);
    const used = { hashes: new Set(inCourse.map(r => r.hash)), files: new Set(inCourse.map(r => r.file_title).filter(Boolean)) };
    for (const e of examples) {
        const photo = await firstGoodPhoto(e, run, used);
        // Looked up by file name alone: that nothing fits is not known.
        if (!photo && e.byTitle) run.owed.add(e.row.id);
        if (photo) {
            keepPhoto(projectId, e.row, photo.candidate, photo.buf, photo.type, photo.checkedBy);
            run.stats.found++;
        } else if (!run.owed.has(e.row.id) || !(e.failed || e.byTitle)) {
            stmt(`UPDATE node_photos SET status = 'none' WHERE id = ? AND status = 'pending'`).run(e.row.id);
            run.stats.none++;
        }
    }
}

const folded = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const wordsOf = (s) => folded(s).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Does the archive itself say the photo shows this? True when its title,
 * description or categories hold every word of one of the `names`.
 */
export function archiveNames(candidate, names) {
    const said = ` ${wordsOf([candidate.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''), candidate.description, ...candidate.categories].join(' ')).join(' ')} `;
    // A script written without spaces has no word edges to hold on to.
    const holds = (w) => (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w) ? said.includes(w) : said.includes(` ${w} `));
    return names.some(n => { const w = wordsOf(n); return w.length > 0 && w.every(holds); });
}

/** @typedef {{ candidate: NonNullable<ReturnType<typeof candidateOf>>, buf: Buffer, type: { mime: string, ext: string }, checkedBy: string | null }} FoundPhoto */

/**
 * One photo for each thing on a deck's cards, or none (server/deckSubject.js).
 * `things` are `{ name, search }`; `used` the file titles, source pages and
 * hashes the deck has. A photo is taken only when the archive's own words name
 * the thing, the model picked it among the results, and the vision model, where
 * one is known to see, did not refuse it. Resolves with one entry per thing:
 * `{ photo }`, `{ none: true }` or `{ failed: true }` (not asked, or no answer),
 * and `down` when the archive asked to slow down or cannot be reached.
 * @param {string} title @param {{ name: string, search?: string }[]} things
 * @param {{ hashes: Set<string>, files: Set<string>, sources: Set<string> }} used @param {{ signal?: AbortSignal }} [how]
 * @returns {Promise<{ out: { photo?: FoundPhoto, none?: boolean, failed?: boolean }[], down: boolean, error?: any, stats: object }>}
 */
export async function photosForThings(title, things, used, { signal } = {}) {
    const run = { signal, stats: { requests: 0, waited: 0, failed: 0, looked: 0, refusedByLook: 0 }, vision: await visionReady({ signal, listed: true }), listed: true, maxLooks: Infinity };
    const out = things.map(() => ({ failed: true }));
    const examples = things.map(t => {
        const both = t.search && folded(t.search) !== folded(t.name) ? `${t.name} (${t.search})` : t.name;
        return { name: t.name, names: [t.name, t.search].filter(Boolean), about: { subject: both }, subject: both, search: t.search || t.name };
    });
    try {
        const { failed, error } = await searchEach(examples, run);
        // A search it refuses is about that thing; any other failure of every search is the archive's.
        if (failed === examples.length && !error?.refused) return { out, down: true, error, stats: run.stats };
        for (const e of examples) e.candidates = e.candidates.filter(c => !used.files.has(c.title) && !used.sources.has(c.source) && archiveNames(c, e.names));
        await pickFor(title, examples, run);
        for (const [i, e] of examples.entries()) {
            if (e.failed) continue;
            const before = run.stats.failed;
            const photo = await firstGoodPhoto(e, run, used);
            // A download that failed, or a search by title only, is no verdict on the thing: asked again.
            out[i] = photo ? { photo } : run.stats.failed > before || e.byTitle ? { failed: true } : { none: true };
        }
    } catch (err) {
        if (!(err instanceof ArchiveBusy)) throw err;
        return { out, down: true, error: err, stats: run.stats };
    }
    return { out, down: false, stats: run.stats };
}

/** Who made a kept photo, as a card or a page prints it. */
export const creditOf = (candidate) => ({
    author: candidate.author ?? null, licence: candidate.licence.name, licenceUrl: candidate.licence.url ?? null, sourceUrl: candidate.source,
});

/**
 * Find photos for a course (`nodeIds` null) or again for some of its topics.
 * A course run asks the model which topics are learned by sight first; a topic
 * run re-searches the examples it already has. Resolves with the run's
 * numbers; never throws (a failure is logged and leaves no row pending).
 * `searched` is called once the run needs the archive no more, so the next
 * course's search starts while this one's photos are marked, or while it waits
 * to ask again. `owed`: the examples a busy archive gave no answer for.
 */
async function runPhotos(projectId, { nodeIds = null, rows = null, markNodes = [], controller, handle, searched } = {}) {
    const started = performance.now();
    const project = stmt('SELECT id, name, description FROM live_projects projects WHERE id = ?').get(projectId);
    const run = {
        signal: controller.signal,
        stats: { requests: 0, waited: 0, failed: 0, found: 0, none: 0, looked: 0, refusedByLook: 0, marked: 0, marksKept: 0, marksRefused: 0, markFailed: 0 },
        vision: false,
        // Examples the archive gave no answer for (all of them, in a run that looks for
        // those again: no connection is no answer either), and those whose file names were looked up.
        owed: new Set(rows),
        named: new Set(),
        until: Infinity,
        spent: () => run.stats.requests >= MAX_RUN_REQUESTS || Date.now() > run.until,
    };
    const waitsIn = (nodeId) => pendingOf(nodeId).filter(r => run.owed.has(r.id));
    let owed = [];
    let searchedIds = [];
    // Whether the photos kept are marked after the search (server/photoMarks.js):
    // the search then takes the first 80% of the task's bar.
    let marking = false;
    const state = running.get(projectId);
    let topics = 0;
    let outcome = 'done';
    let reason = null;
    let facts = null;
    let full = false;
    try {
        // A run stopped while it waited behind another says so, even when
        // its course went to Recently deleted meanwhile.
        if (run.signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        if (!project) return { outcome, reason, topics, ...run.stats };
        // A run stopped while it asks whether its model sees ends then, not
        // after the probe's timeout: the runs queued behind it wait on it.
        run.vision = await visionReady({ signal: run.signal });
        if (run.signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        marking = await markVisionReady({ signal: run.signal });
        if (run.signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        // Until the marks pass is over, a topic page showing photos with no
        // marks yet checks back: a topic searched early is found well before
        // the pass starts, once every topic is searched. The run said it might
        // mark from the moment it was started (startPhotos); now it knows.
        if (state) state.marking = marking;
        let nodes;
        if (nodeIds) {
            // startPhotos already marked these topics pending.
            nodes = nodeIds.map(id => stmt('SELECT id, title, description FROM live_nodes nodes WHERE id = ? AND project_id = ?').get(id, projectId)).filter(Boolean);
        } else {
            // Topics that already have examples keep them (a course continued
            // after a stop); the rest are asked about.
            const ordered = topicsInOrder(projectId);
            const hasExamples = stmt('SELECT 1 FROM node_photos WHERE node_id = ? LIMIT 1');
            const all = ordered.filter(n => !hasExamples.get(n.id));
            // A course whose earlier run stopped before it kept a single photo
            // (stopped, or the archive asked for a pause): the topics that run
            // planned are searched again, as planned, so pressing Find photos
            // again finishes its work instead of skipping them.
            const kept = stmt(`SELECT 1 FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
                WHERE n.project_id = ? AND p.status = 'found' LIMIT 1`).get(projectId);
            const again = new Set(kept ? [] : ordered.filter(n => hasExamples.get(n.id)).map(n => n.id));
            const reopen = stmt(`UPDATE node_photos SET status = 'pending' WHERE node_id = ? AND status = 'none'`);
            for (const id of again) reopen.run(id);
            const answered = {};
            const known = stmt(`SELECT MIN(p.id) AS first, p.answer FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
                WHERE n.project_id = ? AND p.answer IS NOT NULL GROUP BY lower(p.answer) ORDER BY first`).all(projectId).map(r => r.answer);
            // One plan call reads PLAN_SLICE topics; a longer course is asked in
            // slices, in study order, so its later chapters are asked about too.
            // An answer planned in one slice keeps its spelling in the next, and
            // an example one slice listed is not listed again by the next.
            const taken = new Set(stmt(`SELECT DISTINCT p.search FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
                WHERE n.project_id = ? AND p.search IS NOT NULL`).all(projectId).map(r => r.search.toLowerCase()));
            const plan = [];
            const room = MAX_SIGHT_TOPICS - again.size;
            for (let at = 0, asked = 0; at < all.length && asked < MAX_PLAN_CALLS && plan.length < room; at += PLAN_SLICE, asked++) {
                let part;
                try {
                    part = await planPhotos(project, all.slice(at, at + PLAN_SLICE), { signal: run.signal, answered, known, taken });
                } catch (err) {
                    // A later slice that fails keeps what the earlier ones
                    // planned, and topics searched again go on without a plan.
                    if ((!plan.length && !again.size) || err?.name === 'AbortError' || run.signal.aborted) throw err;
                    break;
                }
                for (const p of part.slice(0, room - plan.length)) {
                    plan.push(p);
                    for (const e of p.examples) {
                        if (e.answer && !known.some(a => a.toLowerCase() === e.answer.toLowerCase())) known.push(e.answer);
                    }
                }
            }
            const by = aiProvenance({ job: 'courses', answered });
            const insert = stmt(`INSERT INTO node_photos (node_id, position, subject, search, shows, answer, status, generated_by)
                VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`);
            // The plan took a model call: a topic or the course deleted
            // meanwhile gets no examples and is not searched for.
            const live = stmt(`SELECT 1 FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
                WHERE n.id = ? AND n.project_id = ?`);
            const planned = new Set();
            db.transaction(() => {
                for (const p of plan) {
                    if (!live.get(p.nodeId, projectId)) continue;
                    p.examples.forEach((e, i) => insert.run(p.nodeId, i, e.name, e.search, e.shows, e.answer ?? null, by));
                    planned.add(p.nodeId);
                }
            })();
            if (state) state.planned = true;
            nodes = ordered.filter(n => again.has(n.id) || planned.has(n.id));
        }
        topics = nodes.length;
        searchedIds = nodes.map(n => n.id);
        for (const n of nodes) { state?.nodes.add(n.id); noRoomFor.delete(n.id); }
        const done = new Set();
        // Topics whose last try failed (the chooser threw, no connection), with why.
        const broke = new Map();
        let round = nodes;
        const searchRound = async () => {
            for (const n of round) {
                if (run.signal.aborted) break;
                try {
                    await findForTopic(projectId, n, run);
                    if (broke.delete(n.id)) run.stats.failed--;
                } catch (err) {
                    // The archive itself, not its search alone: everything still waiting is for later.
                    if (err instanceof ArchiveBusy) {
                        outcome = 'busy';
                        for (const r of nodes.flatMap(left => pendingOf(left.id))) run.owed.add(r.id);
                        break;
                    }
                    // The next photo would not fit either.
                    if (err instanceof NoRoomError) {
                        outcome = 'failed'; reason = noRoomBody(err); facts = 'no room'; full = true;
                        // Said now, not after the marks: these topics are searched no more.
                        for (const left of round.slice(round.indexOf(n))) {
                            state?.nodes.delete(left.id);
                            // Asked for again meanwhile: the next run answers for it.
                            if (state?.followUp?.ids.has(left.id)) continue;
                            noRoomFor.set(left.id, reason);
                            stmt(`UPDATE node_photos SET status = 'none' WHERE node_id = ? AND status = 'pending'`).run(left.id);
                        }
                        break;
                    }
                    if (err?.name === 'AbortError' || run.signal.aborted) break;
                    if (!broke.has(n.id)) run.stats.failed++;
                    broke.set(n.id, err);
                } finally {
                    state?.nodes.delete(n.id);
                }
                if (!waitsIn(n.id).length) done.add(n.id);
                const pct = Math.round((done.size / nodes.length) * (marking ? 80 : 100));
                handle?.update({ progress: pct, percent: pct, message: `${run.stats.found} photos found`, messageKey: '{{count}} photos found', params: { count: run.stats.found } });
                await new Promise(r => setImmediate(r));
            }
        };
        await searchRound();
        run.until = Date.now() + MAX_ROUNDS_MS;
        // The topics whose search was refused, once the others had their turn.
        for (const pause of ROUND_PAUSES_MS) {
            round = nodes.filter(n => !done.has(n.id));
            // Look again was pressed on a topic: that search goes first, and these are for later.
            if (!round.length || outcome !== 'done' || run.spent() || state?.followUp || run.signal.aborted) break;
            // The next course's search need not wait for this one's pause.
            searched?.();
            // ...also when it is pressed during the pause, which it ends.
            const asked = new AbortController();
            if (state) state.onFollowUp = () => asked.abort();
            try { await waitFor(pause, AbortSignal.any([run.signal, asked.signal])); } catch { break; }
            await searchRound();
        }
        // The archive is free for the next course's search.
        searched?.();
        // The photos this run kept are marked once every topic is searched, so
        // no lesson waits on it; one already marked keeps its marks. Then up to
        // MAX_MARKED_BESIDE other photos of the course not marked yet (kept
        // before marks existed, or a call failed last time), so no photo is
        // left out for good and a search for one topic stays short.
        // A run the archive paused marks only the photos an earlier run left to
        // it, which need no search: that run is over, and no other owes them.
        // One stopped because a photo did not fit marks as a finished run does:
        // marks take no file, and a full library would leave them for good.
        const paused = outcome === 'busy';
        if (marking && (outcome === 'done' || full || (paused && markNodes.length)) && !run.signal.aborted) {
            const lang = getProjectLanguage(projectId);
            // The topics searched, then those whose marks an earlier run left to this one.
            const first = new Map([...new Set([...(paused ? [] : nodes.map(n => n.id)), ...markNodes])].map((id, i) => [id, i]));
            const waiting = stmt(`SELECT p.* FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
                WHERE n.project_id = ? AND p.status = 'found' AND p.hash IS NOT NULL AND p.marks IS NULL
                ORDER BY p.node_id, p.position, p.id`).all(projectId);
            // Photos whose call failed go behind the ones not tried yet, then
            // in study order (the sort is stable): the cut below takes from the end.
            const own = waiting.filter(r => first.has(r.node_id) && failuresOf(r) < MARK_TRIES)
                .sort((a, b) => failuresOf(a) - failuresOf(b) || first.get(a.node_id) - first.get(b.node_id));
            const beside = paused ? [] : waiting.filter(r => !first.has(r.node_id) && failuresOf(r) < MARK_TRIES)
                .sort((a, b) => failuresOf(a) - failuresOf(b)).slice(0, MAX_MARKED_BESIDE);
            const todo = [...own, ...beside].slice(0, MAX_MARKED);
            // The photos found become cards now: no lesson waits on the marks.
            if (todo.length) { try { syncPhotoCards(projectId); } catch { /* made again below */ } }
            // A photo is marked only while its topic is live: one whose topic went
            // to Recently deleted during the pass is not sent, nor written to.
            const owed = `FROM node_photos p WHERE p.id = ? AND p.hash = ? AND p.marks IS NULL
                AND p.node_id IN (SELECT id FROM live_nodes nodes)`;
            const stillOwed = stmt(`SELECT 1 ${owed}`);
            const save = stmt(`UPDATE node_photos SET marks = ?, marked_by = ? WHERE id IN (SELECT p.id ${owed})`);
            let down = 0;
            for (let i = 0; i < todo.length && !run.signal.aborted && down < MARK_DOWN; i++) {
                // Look again was pressed on a topic: its search goes first, and
                // the run that makes it marks the photos left here.
                if (state?.followUp) {
                    state.followUp.markNodes = [...new Set(todo.slice(i).map(r => r.node_id))];
                    break;
                }
                const pct = 80 + Math.round((i / todo.length) * 20);
                handle?.update({ progress: pct, percent: pct, message: `Marking photo ${i + 1} of ${todo.length}`, messageKey: 'Marking photo {{n}} of {{total}}', params: { n: i + 1, total: todo.length } });
                const owedNow = () => !!stillOwed.get(todo[i].id, todo[i].hash);
                if (!owedNow()) continue;
                // Asked again before each of the two looks is sent.
                const result = await inVisionTurn(run.signal, () => markPhoto(todo[i], { lang, signal: run.signal, live: owedNow }));
                // A failed call leaves the photo unmarked, for a later run. One
                // whose topic went meanwhile is skipped, with no failure counted.
                if (!result?.marks) {
                    if (!owedNow()) continue;
                    down = result?.down ? down + 1 : 0;
                    markFailures.set(todo[i].id, { hash: todo[i].hash, n: failuresOf(todo[i]) + 1 });
                    run.stats.markFailed++;
                    continue;
                }
                down = 0;
                markFailures.delete(todo[i].id);
                // Its topic deleted while it was marked: nothing is written, nor counted.
                if (!save.run(JSON.stringify(result.marks), JSON.stringify(result.by), todo[i].id, todo[i].hash).changes) continue;
                run.stats.marked++;
                run.stats.marksKept += result.marks.length;
                run.stats.marksRefused += result.refused;
            }
        }
        // The pass is over, or skipped (a run stopped or paused marks nothing).
        if (state) state.marking = false;
        if (run.signal.aborted) outcome = 'cancelled';
        // Every topic failed (the chooser threw each time): the task says
        // failed, not finished. A search where nothing fit is not a failure.
        else if (outcome === 'done' && nodes.length && broke.size === nodes.length) {
            outcome = 'failed';
            reason = 'Finding photos failed';
            facts = failureFacts([...broke.values()].at(-1));
        } else if (outcome === 'done' && nodes.some(n => waitsIn(n.id).length)) outcome = 'busy';
        if (outcome === 'busy') reason = BUSY;
    } catch (err) {
        outcome = err?.name === 'AbortError' || run.signal.aborted ? 'cancelled' : 'failed';
        if (outcome === 'failed') {
            reason = err?.message || 'Finding photos failed';
            facts = failureFacts(err);
        }
    } finally {
        // Nothing is left waiting: what a stopped run did not reach is "none",
        // and the topic page offers to look again.
        // A topic asked for again while this run went on stays pending: the
        // run after this one searches it.
        const next = state?.followUp?.ids || new Set();
        if (outcome === 'busy' || (outcome === 'failed' && !full)) {
            owed = stmt(`SELECT p.id, p.node_id FROM node_photos p JOIN live_nodes n ON n.id = p.node_id
                WHERE n.project_id = ? AND p.status = 'pending' ORDER BY p.id`).all(projectId)
                .filter(r => run.owed.has(r.id) && !next.has(r.node_id)).map(r => r.id);
        }
        for (const { node_id: id } of stmt(`SELECT DISTINCT node_id FROM node_photos WHERE status = 'pending'
            AND node_id IN (SELECT id FROM nodes WHERE project_id = ? /* with deleted */)`).all(projectId)) {
            if (!next.has(id)) stmt(`UPDATE node_photos SET status = 'none' WHERE node_id = ? AND status = 'pending'`).run(id);
        }
        // Each photo kept becomes a card (server/photoCards.js). A failure here
        // costs nothing kept: the pass at the next start makes the cards.
        try { syncPhotoCards(projectId); } catch { /* made at the next start */ }
    }
    const s = run.stats;
    logActivity({
        area: 'project', event: `photos.${outcome}`, level: outcome === 'done' || outcome === 'cancelled' ? 'info' : 'warn',
        detail: `${topics} topics · ${s.found} found · ${s.none} none · ${s.requests} requests${owed.length ? ` · ${owed.length} left for later` : ''}${s.failed ? ` · ${s.failed} topics failed` : ''}${s.waited ? ` · ${s.waited} waits` : ''}${s.looked ? ` · ${s.looked} looked at` : ''}${s.marked ? ` · ${s.marked} marked · ${s.marksKept} marks kept · ${s.marksRefused} marks refused` : ''}${s.markFailed ? ` · ${s.markFailed} not marked (a call failed)` : ''}${facts ? ` · ${facts}` : ''}`,
        ms: performance.now() - started, projectId,
    });
    return { outcome, reason, topics, owed, searched: searchedIds, ...s };
}

/**
 * Start finding photos in the background. Returns `{ started }`; a project
 * with a run already going gets `{ started: false }`. The run is a task the
 * learner sees and can stop; their searches queue behind each other, because
 * the archive asks for one request at a time from each user. A run marking its
 * photos holds up no search but its own course's. `rows`: the examples the app
 * looks for again by itself, and no others of their topics (`lookForOwed`).
 */
export function startPhotos(projectId, { nodeIds = null, markNodes = [], origin, rows = null } = {}) {
    projectId = Number(projectId);
    if (rows) nodeIds = [...new Set(rows.map(id => stmt('SELECT node_id FROM node_photos WHERE id = ?').get(id)?.node_id).filter(Boolean))];
    if (!getAISettings().enabled || !aiMayWork()) return { started: false, reason: 'ai_off' };
    // Asked again, so what the last search said is over, even if this one is stopped before it starts.
    for (const id of nodeIds ?? []) noRoomFor.delete(Number(id));
    const current = running.get(projectId);
    if (current) {
        if (!nodeIds?.length) return { started: false, reason: 'running' };
        // Look again while the course's run goes on: the topic is marked now
        // and searched by a run that starts when this one ends.
        current.followUp ??= { ids: new Set(), origin };
        const mark = stmt(`UPDATE node_photos SET status = 'pending' WHERE node_id = ? AND status = 'none'
            AND node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?)`);
        for (const id of nodeIds) { current.followUp.ids.add(Number(id)); mark.run(id, projectId); }
        current.onFollowUp?.();
        return { started: true, queued: true };
    }
    const controller = new AbortController();
    // `marking` from the start: while the run waits behind another, or asks
    // whether its model sees, it may still mark a photo already shown, so a
    // topic page showing one keeps checking back (runPhotos settles it).
    const state = { controller, nodes: new Set(nodeIds || []), planned: !!nodeIds, done: null, marking: true };
    // Registered first: if that throws, nothing is left marked as running, and
    // the course creation that called this still finishes.
    let handle;
    try {
        handle = tasks.registerExternal({
            kind: 'find_photos',
            label: 'Finding photos',
            labelKey: 'Finding photos',
            origin: origin || { surface: 'app', job: 'find_photos', projectId },
            projectId,
            cancel: () => controller.abort(Object.assign(new Error('Cancelled'), { name: 'AbortError' })),
        });
    } catch (err) {
        logActivity({ area: 'project', event: 'photos.failed', level: 'warn', detail: failureFacts(err), projectId });
        return { started: false, reason: 'failed' };
    }
    running.set(projectId, state);
    // Marked before the run starts, so the answer to "look again" already
    // says pending and the screen keeps checking until the run is over.
    if (nodeIds) {
        const mark = stmt(`UPDATE node_photos SET status = 'pending' WHERE ${rows ? 'id' : 'node_id'} = ? AND status = 'none'
            AND node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?)`);
        for (const id of rows ?? nodeIds) mark.run(id, projectId);
    }
    let searched;
    const searchOver = new Promise((r) => { searched = r; });
    const p = chain.then(() => runPhotos(projectId, { nodeIds, rows, markNodes, controller, handle, searched }))
        .then((result) => {
            if (!nodeIds && result) {
                lastRuns.set(projectId, {
                    outcome: result.outcome, topics: result.topics, found: result.found,
                    // Kept for the button that asked: with no photo kept it can be pressed again,
                    // else each topic left out says so itself and has its own Look again.
                    ...(result.reason?.messageKey ? { refusal: result.reason } : {}),
                });
                if (result.outcome === 'done') { try { markLookedFor(projectId); } catch { /* offered again: harmless */ } }
            }
            if (result) { try { settleOwed(projectId, result, { auto: rows, asked: !!origin }); } catch { /* its topics offer Look again */ } }
            // A run that failed, or got no photo from a busy archive, says so in
            // the task list instead of reading as finished. One the app made by
            // itself leaves the list: the topic says it, and there is nothing to press.
            if (result?.outcome === 'cancelled') { try { handle.cancelled?.(); } catch { } }
            else if (result?.outcome === 'failed' || (result?.outcome === 'busy' && !result.found)) {
                try { if (rows) handle.withdraw(); else handle.fail(result.reason); } catch { }
            }
            else try { handle.finish(); } catch { }
            return result;
        })
        .catch((err) => { try { handle.fail(err.message); } catch { } })
        .finally(() => {
            running.delete(projectId);
            const next = state.followUp;
            if (!next?.ids.size) return;
            // A follow-up that cannot start (AI turned off meanwhile, the task
            // list refused it) leaves nothing marked as waiting.
            if (!startPhotos(projectId, { nodeIds: [...next.ids], markNodes: next.markNodes, origin: next.origin }).started) {
                const unmark = stmt(`UPDATE node_photos SET status = 'none' WHERE node_id = ? AND status = 'pending'`);
                for (const id of next.ids) unmark.run(id);
            }
        });
    state.done = p;
    // The run's end counts too: one that failed or stopped never says it searched.
    chain = Promise.race([searchOver, p.catch(() => { })]);
    return { started: true, done: p };
}

/** Is the setting on that lets course creation look for photos? (On by default.) */
export const photosWanted = () => getSetting(PHOTO_SETTING, 'true') !== 'false';

/**
 * At startup no run exists, so a row a stopped process left waiting is
 * 'none', and its topic offers Look again. Returns how many rows changed;
 * with a run going (called late), nothing is touched.
 */
export function settleStalePhotos() {
    if (running.size) return 0;
    return stmt(`UPDATE node_photos SET status = 'none' WHERE status = 'pending'`).run().changes;
}

/**
 * A topic's photo state: null when it is not learned by sight (no examples),
 * else 'pending' while a run still works on it, 'found' with at least one
 * photo, 'none' when it has none.
 */
export function photoState(nodeId, rows = null) {
    const list = rows || rowsOf(nodeId);
    if (!list.length) return null;
    if (list.some(r => r.status === 'found')) {
        return list.some(r => r.status === 'pending') && runningFor(nodeId) ? 'pending' : 'found';
    }
    return list.some(r => r.status === 'pending') && runningFor(nodeId) ? 'pending' : 'none';
}

const runningFor = (nodeId) => {
    const row = stmt('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
    return !!row && running.has(row.project_id);
};

/** What a screen shows for one photo: the stored file and the archive's credit. */
export function photoView(r) {
    return {
        uuid: r.uuid,
        hash: r.hash,
        subject: r.subject,
        shows: r.shows || '',
        width: r.width,
        height: r.height,
        author: r.author,
        licence: r.licence,
        licenceUrl: r.licence_url,
        sourceUrl: r.source_url,
        checked: !!r.checked_by,
        // The parts a model marked on it and a second look passed (server/photoMarks.js).
        marks: storedMarks(r.marks) ?? [],
    };
}

/** A topic's photos for a screen: `{ state, photos, planning, marking, refusal? }`.
 *  `planning`: the course's run has not yet decided which topics are learned
 *  by sight, so a topic with no examples may still get some. `marking`: the
 *  run may mark, will mark or is marking photos, and some of this topic's
 *  have no marks yet. Either way the screen checks back. `refusal`: none,
 *  because a photo found for it did not fit, or the archive was too busy and
 *  the app will look again. */
export function topicPhotos(nodeId) {
    const rows = rowsOf(nodeId);
    const state = photoState(nodeId, rows);
    const row = stmt('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
    const owed = state === 'none' && rows.length ? owedPhotos() : null;
    const refusal = state === 'none' ? noRoomFor.get(Number(nodeId)) ?? (owed && rows.some(r => owed[r.id]) ? BUSY : undefined) : undefined;
    const run = row ? running.get(row.project_id) : null;
    const shown = rows.filter(r => r.status === 'found' && r.hash);
    return {
        state,
        photos: shown.map(photoView),
        planning: !rows.length && !!run && !run.planned,
        marking: !!run?.marking && shown.some(r => r.marks == null),
        ...(refusal ? { refusal } : {}),
    };
}

/** For the lesson writer: null (not by sight), [] (none to show) or the photos. */
export function lessonPhotos(nodeId) {
    const rows = rowsOf(nodeId);
    if (!rows.length) return null;
    return rows.filter(r => r.status === 'found' && r.hash);
}

/**
 * Wait, up to `timeoutMs`, while a run is still finding this topic's photos,
 * so a lesson opened right after creation is written with them. Returns
 * what `lessonPhotos` returns once it is settled or the wait is over.
 */
export async function awaitTopicPhotos(nodeId, { timeoutMs = 45_000, signal } = {}) {
    const row = stmt('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
    const until = Date.now() + timeoutMs;
    while (row && Date.now() < until && !signal?.aborted) {
        const state = running.get(row.project_id);
        if (!state) break;
        const rows = rowsOf(nodeId);
        // Planning has not reached this topic yet, or it is being searched.
        const pending = state.nodes.has(Number(nodeId)) || rows.some(r => r.status === 'pending')
            || (!rows.length && !state.planned);
        if (!pending) break;
        await new Promise(r => setTimeout(r, 400));
    }
    return lessonPhotos(nodeId);
}

const PHOTO_REF = /\[\[photo:(\d{1,2})\]\]/g;
/** A marker as the app stores it: the photo's uuid, on a line of its own. */
export const STORED_PHOTO_MARKER = /^\[\[photo:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]$/;
const MARKDOWN_IMAGE = /!\[[^\]\n]*\]\([^)\n]*\)/g;
const HTML_IMAGE = /<img\b[^>\n]*>/gi;

/**
 * Turn the writer's `[[photo:N]]` into the photo's id on a line of its own,
 * for the photos it was given (`photos`, numbered from 1). A number not on
 * the list, or used a second time, is dropped. For a topic learned by sight
 * any image the model wrote itself is dropped too: what it shows is a photo
 * from the archive, or nothing. Returns `{ text, placed: Set<uuid> }`.
 */
export function placePhotoMarkers(text, photos) {
    const placed = new Set();
    let out = String(text ?? '');
    if (Array.isArray(photos)) out = out.replace(MARKDOWN_IMAGE, '').replace(HTML_IMAGE, '');
    out = out.replace(PHOTO_REF, (_, n) => {
        const p = Array.isArray(photos) ? photos[Number(n) - 1] : null;
        if (!p?.uuid || placed.has(p.uuid)) return '';
        placed.add(p.uuid);
        return `\n\n[[photo:${p.uuid}]]\n\n`;
    });
    if (placed.size || Array.isArray(photos)) out = out.replace(/\n{3,}/g, '\n\n').trim();
    return { text: out, placed };
}

export function placedPhotoIds(text) {
    return [...String(text ?? '').matchAll(/\[\[photo:([0-9a-f-]{36})\]\]/g)].map(m => m[1]);
}

/**
 * A topic's lesson parts as written so far: `[{ part, content, reported,
 * again }]`, from the stream's rows (part i at seq i * 2 - 1) and the saved
 * ones (server/savedLessons.js), so a finished topic counts too. `reported`:
 * the learner reported it wrong, so it is shown nowhere and its markers
 * place nothing. `again`: a new version of it is asked for, or, reported, its
 * rewrite is (`rewriteAskedFor`); a part reported with none asked is not
 * written again.
 */
function lessonPartRows(nodeId) {
    return stmt(`SELECT id, node_id, result, (seq + 1) / 2 AS part, content,
            CASE WHEN json_valid(result) THEN COALESCE(json_extract(result, '$.reported'), 0) ELSE 0 END AS reported,
            CASE WHEN json_valid(meta) AND json_extract(meta, '$.newVersionAsked') IS NOT NULL THEN 1 ELSE 0 END AS again
        FROM feed_items WHERE node_id = ? AND kind = 'lesson'
        UNION ALL SELECT NULL AS id, node_id, NULL AS result, part_index AS part, content, reported, 0 AS again
        FROM lessons WHERE node_id = ? AND superseded_at IS NULL`).all(nodeId, nodeId)
        .map(r => ({
            part: r.part, content: r.content, reported: r.reported,
            again: r.again || (r.reported && r.id != null && rewriteAskedFor(r) != null) ? 1 : 0,
        }));
}

/**
 * Which part of the lesson shows each photo, as the topic's plan records it
 * (`photoParts.map`, photo uuid → part number; feedGen.js `givePhotosParts`),
 * or null when it records none (a lesson of one part, a plan written before).
 */
export function photoPartsOf(nodeId) {
    const meta = parseJsonText(stmt(`SELECT meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId)?.meta);
    const map = meta?.photoParts?.map;
    return map && typeof map === 'object' && !Array.isArray(map) ? map : null;
}

/**
 * What the plan has yet to decide before part `partIndex` of `partCount` is
 * written: `{ pinned, todo, open, shownIn }`.
 * - `pinned`: a photo a part already places that the plan gives no part (a
 *   part written before plans gave any), to that part, so the plan agrees
 *   with the page. This part's own count too: written again, it keeps them.
 * - `todo`: the photos (`lessonPhotos`) no part has.
 * - `open`: the parts `todo` may go to: this one, any not written yet, and
 *   any whose new version is asked for. A written part is not given a photo
 *   its text never mentions.
 * - `shownIn`: by part, the subjects of the photos each written part places.
 */
export function photoPartsTodo(nodeId, photos, partIndex, partCount) {
    const map = photoPartsOf(nodeId) || {};
    const pinned = {};
    const given = (u) => Object.hasOwn(map, u) || Object.hasOwn(pinned, u);
    const subject = new Map(photos.map(p => [p.uuid, p.subject]));
    const rows = lessonPartRows(nodeId);
    const shownIn = {};
    for (const r of rows) {
        if (r.reported || r.part < 1 || r.part > partCount) continue;
        for (const u of placedPhotoIds(r.content)) {
            if (!subject.has(u)) continue;
            if (!given(u)) pinned[u] = r.part;
            if (r.part === partIndex) continue;
            const list = (shownIn[r.part] ??= []);
            if (!list.includes(subject.get(u))) list.push(subject.get(u));
        }
    }
    const todo = photos.filter(p => !given(p.uuid));
    // A part's saved row never carries the new-version mark its stream row does.
    const again = new Set(rows.filter(r => r.again).map(r => r.part));
    const written = new Set(rows.map(r => r.part));
    const open = [];
    for (let i = 1; i <= partCount; i++) if (i === partIndex || !written.has(i) || again.has(i)) open.push(i);
    return { pinned, todo, open, shownIn };
}

/**
 * `photos` given to the `open` parts in their order, as evenly as they go
 * (uuid → part): what the plan records when no answer placed them, so the
 * first part never takes them all.
 */
export function spreadPhotos(photos, open) {
    return Object.fromEntries(photos.map((p, k) => [p.uuid, open[Math.floor(k * open.length / photos.length)]]));
}

/**
 * The photos a lesson part may place, as `{ offer, shown }` (`shown`: how
 * many were left out): the topic's photos (`lessonPhotos`) the plan gives
 * this part (`photoPartsOf`), less any another part already shows. Offered
 * every photo, part 1 of a three-part lesson placed them all and parts 2
 * and 3 had none. The part's own earlier version does not count, so a part
 * written again keeps its photos; a part reported wrong is shown nowhere and
 * does not count either. With no plan record (one part), every photo no
 * other part shows. `offer` is null for a topic not learned by sight.
 */
export function photosForPart(nodeId, photos, partIndex) {
    if (!Array.isArray(photos)) return { offer: null, shown: 0 };
    const elsewhere = new Set(lessonPartRows(nodeId).filter(r => r.part !== partIndex && !r.reported).flatMap(r => placedPhotoIds(r.content)));
    const map = photoPartsOf(nodeId);
    const ours = (u) => !map || !Object.hasOwn(map, u) || map[u] === partIndex;
    const offer = photos.filter(p => !elsewhere.has(p.uuid) && ours(p.uuid));
    return { offer, shown: photos.length - offer.length };
}

/**
 * A lesson card's photos: the ones its text places (`photos`, drawn where
 * their markers stand) and, on one part of the topic, the ones no part
 * places (`photoStrip`, drawn after the text): on the first part while no
 * part places any, else on the last. A photo the plan gives a part not yet
 * written waits for that part while the topic is taught: in the strip it
 * would be shown twice, there and then in its part. So does one the plan
 * gives no part yet while a part is still to be written, which will be given
 * it. A topic with no photos adds nothing.
 */
export function lessonPhotoFields(nodeId, content, { partIndex = 1, partCount = 1 } = {}) {
    const rows = rowsOf(nodeId).filter(r => r.status === 'found' && r.hash);
    if (!rows.length) return {};
    const views = new Map(rows.map(r => [r.uuid, photoView(r)]));
    const here = [...new Set(placedPhotoIds(content))].filter(u => views.has(u));
    const parts = lessonPartRows(nodeId);
    const placedAnywhere = new Set(parts.filter(r => !r.reported).flatMap(r => placedPhotoIds(r.content)));
    const map = photoPartsOf(nodeId);
    // A part written again (`again`) is still to be written: its new version places its photos.
    const awaiting = new Set(parts.filter(r => r.again).map(r => r.part));
    const written = new Set(parts.filter(r => !awaiting.has(r.part)).map(r => r.part));
    // A lesson of several parts holds photos back with or without a map yet:
    // the next part's writer gives them parts (feedGen.js `givePhotosParts`).
    const taught = partCount > 1 && !['completed', 'skipped'].includes(stmt('SELECT status FROM live_nodes nodes WHERE id = ?').get(nodeId)?.status);
    // A photo the plan gives no part yet goes to a part still to be written, if one is left.
    let unwritten = false;
    for (let i = 1; i <= partCount; i++) if (!written.has(i)) unwritten = true;
    const waits = (u) => taught && (map && Object.hasOwn(map, u) ? !written.has(map[u]) : unwritten);
    const unplaced = rows.filter(r => !placedAnywhere.has(r.uuid) && !waits(r.uuid)).map(r => views.get(r.uuid));
    const stripHere = placedAnywhere.size === 0 ? partIndex === 1 : partIndex === partCount;
    return {
        ...(here.length ? { photos: here.map(u => views.get(u)) } : {}),
        ...(stripHere && unplaced.length ? { photoStrip: unplaced } : {}),
    };
}

/**
 * A topic's photos as a course file carries them: every example with what it
 * shows, and for each photo found its credit (author, licence, source page)
 * and, in a bundle, the name of its file under `media/`. A plain JSON export
 * has no files, so it carries the credit and the examples only; the library
 * that imports it can look for them again. An example a model wrote says
 * which (`generated_by`, the model alone), as a card does.
 */
const modelOf = (stored) => {
    try { const m = JSON.parse(stored || 'null')?.model; return typeof m === 'string' && m.trim() ? m.trim() : undefined; } catch { return undefined; }
};
/** The model that placed a photo's marks (`placed`) or passed them (`checked`). */
const markModelOf = (stored, look) => {
    try {
        const m = JSON.parse(stored || 'null')?.[look]?.model;
        return typeof m === 'string' && m.trim() ? m.trim() : undefined;
    } catch { return undefined; }
};
export function exportedPhotos(nodeId, names = null) {
    return rowsOf(nodeId).map((r) => {
        const out = { subject: r.subject, search: r.search || undefined, shows: r.shows || undefined, answer: r.answer || undefined, generated_by: modelOf(r.generated_by) };
        if (r.status === 'found' && r.hash) {
            const marks = storedMarks(r.marks);
            Object.assign(out, {
                // The marks travel with the photo they sit on, with the model
                // that placed them and the one that checked them, as an
                // example's words do. An empty list
                // travels too: the photo was marked with none, not left to mark.
                marks: marks ?? undefined,
                marked_by: marks ? markModelOf(r.marked_by, 'placed') : undefined,
                marks_checked_by: marks ? markModelOf(r.marked_by, 'checked') : undefined,
                file_title: r.file_title || undefined,
                author: r.author || undefined,
                licence: r.licence || undefined,
                licence_url: r.licence_url || undefined,
                source_url: r.source_url || undefined,
                width: r.width || undefined,
                height: r.height || undefined,
                media: names?.get(r.hash) || undefined,
            });
        }
        Object.keys(out).forEach(k => { if (out[k] === undefined) delete out[k]; });
        return out;
    });
}
