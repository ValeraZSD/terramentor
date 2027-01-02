// Wikimedia Commons as server/topicPhotos.js asks it: what a file there must be
// to be used here (`candidateOf`), the one queue its requests stand in, a search
// and a download. The rules it follows are said at the top of that file.
//
// A file of its own so that the phone's study engine goes without it
// (tools/lib/studyEngine.mjs): a phone shows photos and never looks for one.

import { safeFetch } from './netSafety.js';
import { boundedResponse, readCappedJson } from './httpBody.js';
import { makeThrottledQueue } from './searchBackends.js';
import { sniffMediaType } from './ankiMedia.js';
import { appVersion, REPO_URL } from './version.js';
import { isRemoved, removedFiles } from './removedPhotos.js';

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
const SEARCH_RESULTS = 8;
const CANDIDATES_SHOWN = 6;
const API_BODY_BYTES = 2 * 1024 * 1024;
export const PHOTO_BYTES = 4 * 1024 * 1024;
const REQUEST_GAP_MS = 1000;
/** One request to the archive, answer included; a stalled socket would hold
 *  every course's photo run behind it. */
const REQUEST_TIMEOUT_MS = 30_000;
const RETRY_AFTER_CAP_S = 120;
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

/** @param {any} html */
export function plainText(html, max = 300) {
    return String(html ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ' '; })
        // Last, so that a text about `&lt;` keeps it.
        .replace(/&amp;/g, '&')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}

const metaValue = (/** @type {any} */ meta, /** @type {string} */ key) => plainText(meta?.[key]?.value, 400);

/** A licence's deed, kept only on creativecommons.org: a credit link labelled
 *  with a licence opens that licence, never another site.
 *  @param {unknown} raw */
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
 * @param {any} meta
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
 *  claims)."): the credit is the name.
 *  @param {any} meta */
export function authorOf(meta) {
    const raw = metaValue(meta, 'Attribution') || metaValue(meta, 'Artist');
    const assumed = raw.match(/^No machine-readable author provided\.\s*(.+?)\s+assumed\s*\(based on copyright claims\)\.?$/i);
    if (/^No machine-readable author provided\b/i.test(raw) && !assumed) return null;
    const name = (assumed ? assumed[1] : raw).slice(0, 200);
    // Some uploads carry a script's empty value for a name.
    return /^(undefined|null|nan)?$/i.test(name) ? null : name;
}

export const httpsOn = (/** @type {unknown} */ raw, /** @type {string | Set<string>} */ hosts) => {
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
 * @param {any} page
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
export const candidateLabel = (/** @type {any} */ c) => {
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
export let waitFor = (/** @type {number} */ ms, /** @type {AbortSignal | undefined} */ signal) => /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    const stop = () => reject(signal?.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
    if (signal?.aborted) return stop();
    const onAbort = () => { clearTimeout(t); stop(); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
}));

/** For the gate: answer the archive's requests from a stub, with no gap.
 *  @param {any} fn @param {{ gapMs?: number, wait?: (ms: number, signal?: AbortSignal) => Promise<void> }} [options] */
export function setPhotoFetchForTest(fn, { gapMs = 0, wait = () => Promise.resolve() } = {}) {
    fetchImpl = fn || safeFetch;
    queue = makeThrottledQueue(fn ? gapMs : REQUEST_GAP_MS);
    waitFor = fn ? wait : waitFor;
}

/** The search's own "I am full", which it gives to one search and not to the next. */
export const SEARCH_FULL = 'cirrussearch-too-busy-error';
export class ArchiveBusy extends Error {
    /** @param {string} msg @param {boolean} [searchFull] only the search is full, not the archive */
    constructor(msg, searchFull = false) { super(msg); this.name = 'ArchiveBusy'; this.searchFull = searchFull; }
}
export class ArchiveOff extends Error {
    constructor() { super('web search was turned off'); this.name = 'ArchiveOff'; }
}

/**
 * A queued request's wait ends with its signal: a Stop never waits out the
 * other jobs' requests ahead of it (a course finding photos for a dozen topics).
 * The queued task still checks the signal when its turn comes and does nothing.
 * @param {AbortSignal | undefined} signal @param {Promise<any>} pending @returns {Promise<any>}
 */
export function untilAborted(signal, pending) {
    if (!signal) return pending;
    return new Promise((resolve, reject) => {
        const stop = () => reject(signal.reason || Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        if (signal.aborted) { pending.catch(() => { }); return stop(); }
        signal.addEventListener('abort', stop, { once: true });
        pending.then(
            (/** @type {any} */ v) => { signal.removeEventListener('abort', stop); resolve(v); },
            (/** @type {unknown} */ e) => { signal.removeEventListener('abort', stop); reject(e); },
        );
    });
}

const onArchive = (/** @type {URL} */ next) => next.protocol === 'https:' && !next.username && !next.password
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
 * @param {string} search
 * @param {{ signal?: AbortSignal, stats: any, mayAsk?: () => boolean, patient?: boolean | string, titles?: boolean, byText?: boolean, results?: number, shown?: number }} how
 */
export async function searchCommons(search, { signal, stats, mayAsk, patient, titles = false, byText = false, results = SEARCH_RESULTS, shown = CANDIDATES_SHOWN }) {
    const pages = await filePages(titles
        ? { generator: 'prefixsearch', gpssearch: search, gpsnamespace: '6', gpslimit: String(results) }
        : { generator: 'search', gsrsearch: `${search} filetype:bitmap|drawing`, gsrnamespace: '6', gsrlimit: String(results), ...(byText ? { gsrqiprofile: 'classic_noboostlinks' } : {}) },
    { signal, stats, mayAsk, patient });
    return kept(pages).sort((/** @type {any} */ a, /** @type {any} */ b) => a.order - b.order).slice(0, shown);
}

/**
 * One question to a Wikimedia wiki's API, in the archive's queue.
 * @param {string} api @param {Record<string, string>} params
 * @param {{ signal?: AbortSignal, stats: any, mayAsk?: () => boolean, patient?: boolean | string }} how
 */
export async function wikiJson(api, params, { signal, stats, mayAsk, patient }) {
    const url = new URL(api);
    for (const [k, v] of Object.entries({ action: 'query', format: 'json', formatversion: '2', maxlag: '5', ...params })) url.searchParams.set(k, v);
    return (await archiveRequest(url.toString(), { signal, read: 'json', stats, mayAsk, patient })).json;
}
/** @param {Record<string, string>} which @param {Parameters<typeof wikiJson>[2]} ask @returns {Promise<any[]>} */
async function filePages(which, ask) {
    const json = await wikiJson(COMMONS_API, {
        ...which, prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: String(PHOTO_WIDTH),
        iiextmetadatafilter: 'LicenseShortName|License|LicenseUrl|Artist|Attribution|NonFree|Restrictions|ImageDescription|Categories',
        iiextmetadatalanguage: 'en',
    }, ask);
    return Array.isArray(json?.query?.pages) ? json.query.pages : [];
}
/** The pages a photo may be taken from: the archive's rules above, and not a file taken out on request.
 *  @param {any[]} pages */
function kept(pages) {
    const removed = removedFiles();
    return pages.map(candidateOf).filter(c => c && !isRemoved(c.title, removed));
}

/**
 * Files named already (`titles`, or `pageids` of their pages), as the archive has them now, in the order given. No search.
 * @param {{ titles?: string[], pageids?: string[] }} which
 * @param {{ signal?: AbortSignal, stats: any, mayAsk?: () => boolean }} how
 */
export async function commonsFiles({ titles = [], pageids = [] }, { signal, stats, mayAsk }) {
    const pages = await filePages(titles.length ? { titles: titles.join('|') } : { pageids: pageids.join('|') }, { signal, stats, mayAsk, patient: 'archive' });
    const named = titles.length ? titles : pageids;
    const at = (/** @type {any} */ p) => { const i = named.indexOf(String(titles.length ? p.title : p.pageid)); return i < 0 ? 99 : i; };
    return kept(pages.sort((a, b) => at(a) - at(b))).slice(0, CANDIDATES_SHOWN);
}

/**
 * A drawing's rendering laid on white, as a PNG. Its corners are see-through
 * (a round sign), and on a dark theme a black symbol on nothing would vanish.
 * The size is read off the header before anything is decoded.
 * @param {Buffer} buf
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

/** @param {any} candidate @param {{ signal?: AbortSignal, stats: any, mayAsk?: () => boolean, onScreen?: boolean }} how */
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
