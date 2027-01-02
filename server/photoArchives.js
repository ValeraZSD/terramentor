// Two more ways to a photo on Wikimedia Commons, for when its own search is
// full or finds nothing (server/topicPhotos.js `searchAnyWay` asks them):
//
//   1. the lead picture of the place's Wikipedia article, by title, no search;
//   2. Openverse (api.openverse.org), a search engine for free pictures run by
//      the WordPress Foundation, with a key and only where the server has one.
//
// Neither is believed on a licence. Each only NAMES files on Commons, and every
// file goes through the same lookup on Commons itself (`commonsFiles`), which
// gives the licence, author and source page as they are now: a file deleted or
// relicensed there is dropped. So a photo has one kind of source and one kind of
// credit, whichever way it was found.
//
// Openverse also lists other sites, Flickr above all. They are not asked for:
// Flickr's terms for programs limit how long a photo may be stored and want its
// own consent for a commercial app, and Openverse's terms ask its users to keep
// to the rules of the sites it lists. Its terms also ask for a line in the app
// (AboutSection.tsx) and for no more searches than the key allows.

import { safeFetch } from './netSafety.js';
import { readCappedJson } from './httpBody.js';
import { makeThrottledQueue } from './searchBackends.js';
import { ArchiveBusy, commonsFiles, commonsUserAgent, untilAborted, wikiJson } from './commonsArchive.js';

/** @typedef {{ signal?: AbortSignal, stats: any, mayAsk?: () => boolean }} Run what a search is counted and stopped by */

const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';
const OPENVERSE = 'https://api.openverse.org';
/** The site Openverse is asked about, by its name for it. */
const OPENVERSE_SOURCE = 'wikimedia';
const OPENVERSE_RESULTS = 10;
const TIMEOUT_MS = 20_000;
/** After an answer that is not one (refused key, slow down, no connection) it is left alone this long. */
const REST_MS = 10 * 60_000;

let fetchImpl = safeFetch;
let lane = makeThrottledQueue(1000);
/** @type {{ value: string, until: number } | null} */
let token = null;
let restUntil = 0;
/** Wikipedia's articles are asked again from then on. */
let articlesFrom = 0;

/** For the gate: answer Openverse from a stub, with no gap. @param {any} fn */
export function setOpenverseFetchForTest(fn) {
    fetchImpl = fn || safeFetch;
    lane = makeThrottledQueue(fn ? 0 : 1000);
    token = null;
    restUntil = articlesFrom = 0;
}

/** The key, from the server's environment alone: no screen shows or takes it. `TERRAMENTOR_OPENVERSE=off` is the switch. */
function key() {
    const { OPENVERSE_CLIENT_ID: id, OPENVERSE_CLIENT_SECRET: secret, TERRAMENTOR_OPENVERSE: wanted } = process.env;
    return id && secret && !/^(off|0|false|no)$/i.test(wanted || '') ? { id, secret } : null;
}
export const openverseOn = () => key() != null;

/** The lead pictures of the articles with these titles. A Wikipedia that asks to slow down is left alone
 *  for a while; the search on Commons goes on. @param {string[]} names @param {Run} run */
export async function leadPictures(names, run) {
    const titles = [...new Set(names.map(n => String(n ?? '').replace(/[|#<>[\]{}]/g, ' ').trim()).filter(Boolean))].slice(0, 5);
    if (!titles.length || Date.now() < articlesFrom) return [];
    const json = await wikiJson(WIKIPEDIA_API, { titles: titles.join('|'), redirects: '1', prop: 'pageimages', piprop: 'name', pilicense: 'free', pilimit: '10' }, { ...run, patient: false }).catch((err) => {
        if (!(err instanceof ArchiveBusy)) throw err;
        articlesFrom = Date.now() + REST_MS;
        return null;
    });
    const files = /** @type {string[]} */ ((json?.query?.pages ?? []).map((/** @type {any} */ p) => p?.pageimage).filter(Boolean)).map(String);
    return files.length ? commonsFiles({ titles: files.map(n => `File:${n.replace(/_/g, ' ')}`) }, run) : [];
}

/** @param {string} path @param {Run & Record<string, any>} how */
async function ask(path, { signal, stats, mayAsk, ...init }) {
    return untilAborted(signal, lane(async () => {
        if (signal?.aborted) throw signal.reason;
        if (mayAsk && !mayAsk()) throw new Error('not allowed to ask');
        stats.requests++;
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        const res = await fetchImpl(`${OPENVERSE}${path}`, {
            ...init,
            headers: { 'User-Agent': commonsUserAgent(), Accept: 'application/json', ...init.headers },
            // The key and the token go to this one address.
            allowRedirect: () => false,
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!res.ok) {
            await res.body?.cancel?.().catch(() => { });
            throw Object.assign(new Error(`Openverse answered ${res.status}`), { status: res.status, wait: Number(res.headers.get('retry-after')) * 1000 || 0 });
        }
        return readCappedJson(res, 1024 * 1024);
    }));
}

/** @param {Run} run @param {{ id: string, secret: string }} key */
async function signedIn(run, { id, secret }) {
    if (token && token.until > Date.now()) return token.value;
    const json = await ask('/v1/auth_tokens/token/', {
        ...run, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }).toString(),
    });
    if (typeof json?.access_token !== 'string' || !json.access_token) throw new Error('Openverse gave no token');
    // A minute short of its end, so none runs out on the way.
    token = { value: json.access_token, until: Date.now() + Math.max((Number(json.expires_in) || 3600) - 60, 60) * 1000 };
    return token.value;
}

/** The Commons page number in an address Openverse gives for a file there, or null. @param {unknown} raw */
export function commonsPageId(raw) {
    try {
        const u = new URL(String(raw));
        const id = u.protocol === 'https:' && u.host === 'commons.wikimedia.org' ? u.searchParams.get('curid') : null;
        return id && /^[1-9]\d{0,11}$/.test(id) ? id : null;
    } catch { return null; }
}

/**
 * The Commons files Openverse finds for the words, read on Commons. Never
 * throws but for a stop: without it the app goes on as it does with no key.
 * @param {string} words @param {Run} run
 */
export async function searchOpenverse(words, run) {
    const id = key();
    if (!id || !words.trim() || Date.now() < restUntil) return [];
    const { signal, stats, mayAsk } = run;
    let ids;
    try {
        const params = new URLSearchParams({ q: words.slice(0, 200), source: OPENVERSE_SOURCE, license: 'cc0,pdm,by,by-sa', mature: 'false', page_size: String(OPENVERSE_RESULTS) });
        const json = await ask(`/v1/images/?${params}`, { signal, stats, mayAsk, headers: { Authorization: `Bearer ${await signedIn({ signal, stats, mayAsk }, id)}` } });
        ids = new Set((Array.isArray(json?.results) ? json.results : []).map((/** @type {any} */ r) => commonsPageId(r?.foreign_landing_url)));
        ids.delete(null);
    } catch (/** @type {any} */ err) {
        if (signal?.aborted) throw err;
        if (err?.status === 401 || err?.status === 403) token = null;
        restUntil = Date.now() + Math.max(REST_MS, err?.wait || 0);
        console.error('[Photos] Openverse gave no answer and is left alone for a while:', err?.status ?? err?.name);
        return [];
    }
    return ids.size ? commonsFiles({ pageids: [...ids] }, run) : [];
}
