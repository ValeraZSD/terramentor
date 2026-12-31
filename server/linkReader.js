// server/linkReader.js — what a link holds, read as course material.
// It only reads: it writes nothing and asks no model.
// Three kinds of link:
//   - a web page: its main text (headings and paragraphs), never the menus,
//     banners, sidebars, footers or scripts around it. A tolerant tag walk, not a
//     DOM: pages are untrusted.
//   - a file behind a link (a PDF, a Word document): its bytes, which go through
//     the same door as a dropped file (stagedDocuments.js stageFile).
//   - a YouTube video: its captions. The web caption URLs answer an empty body
//     without a browser proof-of-origin token, so captions are asked of the player
//     API as the app clients do, each client in turn. No cookie, no account, and no
//     caption address off youtube.com is fetched.
// Every request goes through netSafety.js `safeFetch`: local and private addresses
// are refused before a connection opens, and every redirect is vetted again.
// An unreadable link comes back as `{ ok: false, reason, fix }`. `fix` is the way
// on the screen offers: 'file' (save the page and drop it), 'retry', 'transcript'
// (paste it), 'topic' (write the course from the video's title alone, the one case
// a course is built without its source) or null. Unreadable is never quietly turned
// into a course built from a title.

import { safeFetch } from './netSafety.js';
import { readCappedText, decodeText } from './httpBody.js';
import { decodeEntities } from './lessonSources.js';
import { interfaceCodeOf } from './interfaceCode.js';

const PAGE_BYTES = 3 * 1024 * 1024;
/** How much of a file at a link is downloaded, into memory, before it is refused
 *  (SECURITY.md names this limit). */
export const LINK_MAX_BYTES = 25 * 1024 * 1024;
const PLAYER_BYTES = 4 * 1024 * 1024;
const CAPTION_BYTES = 8 * 1024 * 1024;
/** One request, headers and body together. */
const FETCH_TIMEOUT_MS = 20_000;
/** Deeper nesting than this is read as flat text: a page of 100,000 unclosed
 *  tags must not overflow the stack of the walk below. */
const MAX_DEPTH = 300;

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const FIX = {
    not_a_link: null,
    refused: null,
    no_such_site: null,
    not_found: null,
    blocked: 'file',
    scripted: 'file',
    site_error: 'retry',
    timeout: 'retry',
    network: 'retry',
    too_large: null,
    no_text: null,
    unsupported: null,
    cancelled: null,
    video_unavailable: null,
    video_private: null,
    video_age: 'transcript',
    video_live: 'transcript',
    video_members: 'transcript',
    token_wall: 'transcript',
    no_captions: 'topic',
};
export const READ_REASONS = Object.keys(FIX);

let fetchImpl = safeFetch;
/** Gates only: every request goes to `fn` (null restores netSafety's fetch). */
export function setReaderFetchForTest(fn) {
    fetchImpl = fn ?? safeFetch;
}

const YT_HOST = /^(?:www\.|m\.|music\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/i;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CAPTION_HOST = /(^|\.)youtube\.com$/i;

function videoOf(url) {
    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean);
    let id = null;
    let short = false;
    if (host === 'youtu.be' || host === 'www.youtu.be') id = parts[0] ?? null;
    else if (YT_HOST.test(host)) {
        if (parts[0] === 'watch') id = url.searchParams.get('v');
        else if (['shorts', 'live', 'embed', 'v', 'e'].includes(parts[0])) {
            id = parts[1] ?? null;
            short = parts[0] === 'shorts';
        }
    }
    return id && VIDEO_ID.test(id) ? { id, short } : null;
}

/**
 * What the learner pasted, as a link: `{ ok, url, host, video }`. A bare
 * address ("example.com/page") gets https; anything with another scheme
 * (`file:`, `javascript:`, `data:`) or with spaces in it is not a link. A
 * YouTube video in any of its forms gives its id, and its `url` is the plain
 * watch address (no tracking parameters, no start time).
 */
export function parseLink(raw) {
    const s = String(raw ?? '').trim();
    const no = { ok: false, kind: 'page', url: null, host: null, title: '', reason: 'not_a_link', fix: null };
    if (!s || s.length > 4096 || /\s/.test(s)) return no;
    let candidate = s;
    let bare = false;
    if (!/^https?:\/\//i.test(s)) {
        // "example.com:8080/x" looks like a scheme to a URL parser; a real
        // other scheme ("javascript:", "file:") is not a link at all.
        if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:?#]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(s)) return no;
        candidate = `https://${s.replace(/^\/\//, '')}`;
        bare = true;
    }
    let url;
    try { url = new URL(candidate); } catch { return no; }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return no;
    if (bare && !/\.[a-z]{2,}$/i.test(url.hostname)) return no;
    const video = videoOf(url);
    if (video) {
        return { ok: true, kind: 'video', url: `https://www.youtube.com/watch?v=${video.id}`, host: 'youtube.com', video };
    }
    return { ok: true, kind: 'page', url: url.href, host: url.hostname.replace(/^www\./i, ''), video: null };
}

const fail = (link, reason, { kind = link.kind || 'page', title = '' } = {}) => ({
    ok: false, kind, url: link.url ?? null, host: link.host ?? null, title: title || '', reason, fix: FIX[reason] ?? null,
});

const deadline = (signal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS));

/** A thrown fetch as a reason the screen can say. `page` is a web page read:
 *  only there is "save it as a file" a way on, so only there a failed
 *  certificate is `blocked` (a video read keeps `network`). */
function thrownReason(err, signal, { page = false } = {}) {
    if (signal?.aborted) return 'cancelled';
    const msg = String(err?.message || '');
    if (err?.name === 'TimeoutError' || /timed? ?out|took longer/i.test(msg)) return 'timeout';
    if (/private or loopback|numeric host|not fetchable|must not contain credentials|metadata address|no hostname|not a valid URL|refused a redirect/i.test(msg)) return 'refused';
    if (/too many redirects/i.test(msg)) return 'site_error';
    if (/larger than \d+ bytes/i.test(msg)) return 'too_large';
    if (/could not resolve|ENOTFOUND/i.test(msg) || err?.cause?.code === 'ENOTFOUND') return 'no_such_site';
    // A bad certificate fails the same on every try, so 'retry' is wrong: it
    // takes the blocked way on.
    if (page && /^(?:CERT_|ERR_TLS_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED)/.test(String(err?.cause?.code || err?.code || ''))) return 'blocked';
    return 'network';
}

const acceptLanguage = (lang) => {
    const base = baseLang(lang) || 'en';
    if (interfaceCodeOf(lang) === 'zh-Hant') return 'zh-TW;q=1, zh;q=0.8, en;q=0.6';
    return base === 'en' ? 'en;q=1' : `${base};q=1, en;q=0.6`;
};

/**
 * Read a link for a short course. `lang` is the learner's interface language:
 * it is asked for first in a page and preferred among a video's caption tracks.
 *
 * @returns {Promise<{ ok: true, kind: 'page'|'video'|'pdf'|'file', url: string, host: string, title: string,
 *     text?: string, buffer?: Buffer, filename?: string, minutes?: number|null, captions?: 'manual'|'auto',
 *     language?: string, short?: boolean }
 *   | { ok: false, kind: string, url: string|null, host: string|null, title: string, reason: string, fix: string|null }>}
 */
export async function readLink(raw, { lang = 'en', signal } = {}) {
    const link = parseLink(raw);
    if (!link.ok) return link;
    return link.video ? readVideo(link, { lang, signal }) : readPage(link, { lang, signal });
}

/** How much of a page is read for its title: some sites write theirs 20 KB in. */
const TITLE_BYTES = 256 * 1024;
const TITLE_TIMEOUT_MS = 10_000;
/** What a site answers in place of the page: a check for robots, a sign-in, a page that is not there. */
const NOT_ITS_TITLE = /^(?:just a moment|attention required|client challenge|access (?:to this page )?(?:has been )?denied|security check|vercel security|are you (?:a )?(?:human|robot)|robot check|verify(?:ing)? (?:that )?you|human verification|before you continue|sign in\b|please wait|page not found)/i;
/** The same said with words a real title may begin with ("Error correction code", "500 Spanish verbs"): only when no more follows, a dash or a stop does, or the rest of the message does. */
const MAYBE_NOT_ITS_TITLE = new RegExp(`^(?:${[
    ['one moment', 'please'],
    ['log ?in', 'to\\b|required|page$'],
    ['loading', 'please|page$'],
    ['captcha', 'required|check|challenge|verification|page$'],
    ['redirecting', 'to\\b|you\\b'],
    ['untitled', 'document|page$'],
    ['not found', ''],
    ['error', '\\(?\\d{3,4}\\b|page$|occurred|loading'],
    ['[45]\\d\\d', '\\(?(?:error|(?:server|proxy) error|(?:page |file )?not found|page$|gone$|request time|authori[sz]ation required|forbidden|unauthori[sz]ed|bad (?:request|gateway)|internal server|service (?:temporarily )?unavailable|gateway time|too many requests|access denied)'],
].map(([words, rest]) => `${words}(?:\\s*$|\\s*[.…!:|,](?!\\d)|\\s+[-–—·•»]${rest && `|\\s+(?:${rest})`})`).join('|')})`, 'i');

/** An address that asks who you are. Its title is in the site's language ("Google Drive: inloggen"), its address is not. */
const asksToSignIn = ({ hostname, pathname }) => /^(?:accounts?|log-?in|sign-?in|auth|sso)\./i.test(hostname) || /\/(?:log|sign)[-_]?in(?:[/.]|$)/i.test(pathname);

/**
 * The title of the page at a link the learner saved, or '' when it cannot be told: no more than the start of a page is
 * read, and nothing of a file but its name. A video is asked of YouTube's oEmbed: its watch page may be a consent page.
 */
export async function readLinkTitle(raw, { lang = 'en' } = {}) {
    const link = parseLink(raw);
    if (!link.ok) return '';
    try {
        const res = await fetchImpl(link.video ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link.url)}` : link.url, {
            headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.5', 'Accept-Language': acceptLanguage(lang) },
            signal: AbortSignal.timeout(TITLE_TIMEOUT_MS),
        });
        // Sent on to a sign-in: that page's title is not the saved one's.
        if (res.url && asksToSignIn(new URL(res.url)) && !asksToSignIn(new URL(link.url))) {
            await res.body?.cancel?.().catch(() => {});
            return '';
        }
        const type = (res.headers.get('content-type') || '').toLowerCase();
        let title = '';
        if (res.ok && link.video) title = String(JSON.parse(await readCappedText(res, TITLE_BYTES)).title ?? '');
        else if (res.ok && /text\/html|application\/xhtml/.test(type)) title = pageTitle(await readCappedText(res, TITLE_BYTES, { sniffCharset: true }), link.host);
        else {
            await res.body?.cancel?.().catch(() => {});
            const name = res.ok ? fileNameOf(res, link.url) : '';
            // "1706.03762.pdf" says no more than the site's name.
            if (READABLE_FILE.test(name) && /\p{L}{3}/u.test(titleFromFile(name))) title = titleFromFile(name);
        }
        title = title.replace(/\s+/g, ' ').trim().slice(0, 200);
        return /[\p{L}\p{N}]/u.test(title) && !NOT_ITS_TITLE.test(title) && !MAYBE_NOT_ITS_TITLE.test(title) ? title : '';
    } catch {
        return '';
    }
}

const isPdf = (buf) => !!buf && buf.subarray(0, 1024).indexOf('%PDF-') !== -1;
const READABLE_FILE = /\.(?:pdf|docx|pptx|xlsx|txt|md|markdown)$/i;

/** The file name a response names (its Content-Disposition), else the URL's. */
function fileNameOf(res, url) {
    const cd = res.headers.get('content-disposition') || '';
    let name = '';
    const star = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(cd);
    if (star) { try { name = decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch { name = ''; } }
    if (!name) name = /filename\s*=\s*"([^"]+)"/i.exec(cd)?.[1] || /filename\s*=\s*([^;]+)/i.exec(cd)?.[1]?.trim() || '';
    if (!name) {
        const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
        try { name = decodeURIComponent(last); } catch { name = last; }
    }
    return name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
}

/** At most `limit` bytes of a body: `{ buffer }`, or `{ over: true }` past it. */
async function readCappedBytes(res, limit) {
    if (!res.body || typeof res.body.getReader !== 'function') {
        const buffer = Buffer.from(await res.arrayBuffer());
        return buffer.length > limit ? { over: true } : { buffer };
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) return { over: true };
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    return { buffer: Buffer.concat(chunks) };
}

const titleFromFile = (name) => name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').trim();

async function readPage(link, { lang, signal }) {
    let res;
    try {
        res = await fetchImpl(link.url, {
            headers: {
                'User-Agent': BROWSER_UA,
                Accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.5',
                'Accept-Language': acceptLanguage(lang),
            },
            signal: deadline(signal),
        });
    } catch (err) {
        return fail(link, thrownReason(err, signal, { page: true }));
    }
    if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        const s = res.status;
        return fail(link, s === 404 || s === 410 ? 'not_found' : s === 401 || s === 403 || s === 451 ? 'blocked' : 'site_error');
    }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    try {
        if (/text\/html|application\/xhtml/.test(type)) return pageResult(link, await readCappedText(res, PAGE_BYTES, { sniffCharset: true }));
        const declared = Number(res.headers.get('content-length'));
        if (declared > LINK_MAX_BYTES) {
            await res.body?.cancel?.().catch(() => {});
            return fail(link, 'too_large');
        }
        const filename = fileNameOf(res, link.url);
        const got = await readCappedBytes(res, LINK_MAX_BYTES);
        if (got.over) return fail(link, 'too_large');
        const buffer = got.buffer;
        if (isPdf(buffer)) {
            const name = /\.pdf$/i.test(filename) ? filename : `${filename || link.host}.pdf`;
            return { ok: true, kind: 'pdf', url: link.url, host: link.host, title: titleFromFile(name), buffer, filename: name };
        }
        // A page served under a wrong type still reads as one, and no more of
        // it than of a page that said what it was.
        if (/^\s*<(?:!doctype html|html|head|body)\b/i.test(buffer.subarray(0, 512).toString('latin1'))) {
            return pageResult(link, decodeText(buffer.subarray(0, PAGE_BYTES), type));
        }
        if (READABLE_FILE.test(filename) || /^text\//.test(type)) {
            const name = READABLE_FILE.test(filename) ? filename : `${filename || link.host}.txt`;
            return { ok: true, kind: 'file', url: link.url, host: link.host, title: titleFromFile(name), buffer, filename: name };
        }
        return fail(link, 'unsupported');
    } catch (err) {
        return fail(link, thrownReason(err, signal, { page: true }));
    }
}

/** Words in a text: runs of letters or digits, and two characters of a script written without spaces as one. */
export function wordCount(text) {
    const s = String(text || '');
    const spaced = (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).filter(w => !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w)).length;
    const dense = (s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu) || []).length;
    return spaced + Math.round(dense / 2);
}

/**
 * A page that draws itself in the browser: almost no text in the HTML, and the
 * markers such a shell carries (a `<noscript>` asking for JavaScript, an empty
 * mount point, script far outweighing text).
 */
function looksScripted(html, text) {
    if (wordCount(text) >= 120) return false;
    // Patterns here stay linear: attributes are bounded and stop at the next
    // `<`, and a closing tag is found once, forward. A lazy `[\s\S]*?` to a
    // closer the page never writes rescans to the end from every opener.
    let scriptBytes = 0;
    const open = /<script\b[^<>]{0,2000}>/gi;
    for (let m = open.exec(html); m; m = open.exec(html)) {
        const end = closingTag(html, 'script', open.lastIndex);
        if (end === -1) break;
        scriptBytes += end - open.lastIndex;
        open.lastIndex = end;
    }
    return /<noscript\b[^<>]{0,500}>[\s\S]{0,400}?javascript/i.test(html)
        || /<div\b[^<>]{0,300}?\bid\s*=\s*["']?(?:root|app|__next|__nuxt|svelte)\b[^<>]{0,300}>\s*<\/div>/i.test(html)
        || scriptBytes > 20 * text.length + 5000;
}

/** Where `</tag` next starts in `html` from `from`, in any case; -1 if never. */
function closingTag(html, tag, from) {
    const re = new RegExp(`</${tag}`, 'gi');
    re.lastIndex = from;
    return re.exec(html)?.index ?? -1;
}

function pageResult(link, html) {
    const page = mainText(html, { host: link.host });
    if (looksScripted(html, page.text)) return fail(link, 'scripted', { title: page.title });
    if (!page.text.trim()) return fail(link, 'no_text', { title: page.title });
    return { ok: true, kind: 'page', url: link.url, host: link.host, title: page.title || link.host, text: page.text };
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose content is never prose: skipped whole, at the tag. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'svg', 'math', 'iframe', 'xmp', 'object', 'canvas', 'video', 'audio', 'select']);
/** The RAW elements an HTML page may write as a self-closed tag. */
const FOREIGN = new Set(['svg', 'math']);
/** Page furniture wherever it is. */
const FURNITURE = new Set(['nav', 'aside', 'footer', 'button', 'dialog', 'menu']);
const BLOCK = new Set([
    'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'li', 'ul', 'ol', 'dl', 'dt', 'dd',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'figure',
    'figcaption', 'hr', 'details', 'summary', 'address', 'center', 'caption', 'body', 'html', 'form', 'fieldset',
]);
/** Opening one of these closes a `<p>` left open. */
const CLOSES_P = new Set([...BLOCK].filter(t => !['li', 'dt', 'dd', 'tr', 'thead', 'tbody', 'caption', 'figcaption', 'summary', 'body', 'html'].includes(t)));
const ROLE_FURNITURE = /^(?:navigation|banner|contentinfo|complementary|search|dialog|alertdialog|menu|menubar)$/i;
const CLASS_FURNITURE = /(?:^|[\s_-])(?:cookie|consent|gdpr|banner|navbar|nav|menu|sidebar|breadcrumbs?|footer|share|sharing|social|newsletter|subscribe|signup|advert|ads?|promo|related|recommended|comments?|popup|modal|skip-link|toolbar|masthead)(?:$|[\s_-])/i;

/** Class names a code highlighter puts on the wrapper of a code block. */
const CODE_WRAPPER = /(?:^|[\s_-])(?:code|codeblock|highlight|highlighter|prism|hljs)[_-]toolbar(?=$|[\s_-])/gi;

/** One pattern a name, made once: a page may have a million elements. */
const ATTR = new Map();
const attrOf = (attrs, name) => {
    if (!attrs) return null;
    let re = ATTR.get(name);
    if (!re) ATTR.set(name, re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
    const m = re.exec(attrs);
    return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
};
const hasClass = (el, name) => ` ${(attrOf(el.attrs, 'class') || '').toLowerCase()} `.replace(/\s+/g, ' ').includes(` ${name} `);

/** A tolerant tree of the page: elements and text, closing what HTML lets a page leave open. */
function parseHtml(html) {
    const root = { tag: '#root', attrs: '', children: [], parent: null, depth: 0 };
    // `[^<>]`, never `[^>]`: a `<!` the page never closes would otherwise be
    // read to the end of the page from every `<!` in it.
    const re = /<!--[\s\S]*?(?:-->|$)|<![^<>]*>|<\?[^<>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^<>]*)>/g;
    let cur = root;
    let last = 0;
    const closeTo = (stop, tags) => {
        for (let n = cur; n && n !== root; n = n.parent) {
            if (stop.has(n.tag)) return;
            if (tags.has(n.tag)) { cur = n.parent; return; }
        }
    };
    for (let m = re.exec(html); m; m = re.exec(html)) {
        if (m.index > last) cur.children.push(html.slice(last, m.index));
        last = re.lastIndex;
        if (!m[2]) continue;
        const tag = m[2].toLowerCase();
        if (m[1]) {
            let n = cur;
            while (n && n !== root && n.tag !== tag) n = n.parent;
            if (n && n !== root) cur = n.parent;
            continue;
        }
        // Foreign elements honour a self-closing slash (a `<script />` does
        // not): no `</svg` follows.
        if (FOREIGN.has(tag) && /\/\s*$/.test(m[3])) continue;
        if (RAW.has(tag)) {
            // Searched in the page itself: a lower-cased copy changes length on
            // an "İ", shifting the offsets.
            const end = closingTag(html, tag, last);
            const close = end === -1 ? -1 : html.indexOf('>', end);
            last = close === -1 ? html.length : close + 1;
            re.lastIndex = last;
            continue;
        }
        if (cur.tag === 'p' && CLOSES_P.has(tag)) cur = cur.parent;
        if (/^h[1-6]$/.test(tag) && /^h[1-6]$/.test(cur.tag)) cur = cur.parent;
        if (tag === 'li') closeTo(new Set(['ul', 'ol', 'menu']), new Set(['li']));
        if (tag === 'dt' || tag === 'dd') closeTo(new Set(['dl']), new Set(['dt', 'dd']));
        if (tag === 'tr') closeTo(new Set(['table']), new Set(['tr']));
        if (tag === 'td' || tag === 'th') closeTo(new Set(['tr', 'table']), new Set(['td', 'th']));
        const el = { tag, attrs: m[3], children: [], parent: cur, depth: cur.depth + 1 };
        cur.children.push(el);
        if (!VOID.has(tag) && !/\/\s*$/.test(m[3]) && el.depth < MAX_DEPTH) cur = el;
    }
    if (last < html.length) cur.children.push(html.slice(last));
    return root;
}

const isElement = (n) => typeof n !== 'string';

/** The `<title>` element's text: its opener found once, then its closer once. */
function titleTag(html) {
    const open = /<title\b[^<>]{0,500}>/i.exec(html);
    if (!open) return '';
    const from = open.index + open[0].length;
    const end = closingTag(html, 'title', from);
    return end === -1 ? '' : html.slice(from, Math.min(end, from + 2000));
}

/** Text the page hides from its reader: never read into a course. */
const STYLE_HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i;

function hiddenOrFurniture(el) {
    if (FURNITURE.has(el.tag)) return true;
    if (/(?:^|\s)hidden(?:\s|=|$)/i.test(el.attrs) || attrOf(el.attrs, 'aria-hidden') === 'true') return true;
    if (STYLE_HIDDEN.test(attrOf(el.attrs, 'style') || '')) return true;
    const role = attrOf(el.attrs, 'role');
    return !!role && ROLE_FURNITURE.test(role);
}

/** Visible characters under each element (`len`) and how many sit inside links (`linkLen`), furniture left out. */
function measure(node, inLink = false) {
    let len = 0;
    let linkLen = 0;
    for (const c of node.children) {
        if (!isElement(c)) {
            const n = c.replace(/\s+/g, '').length;
            len += n;
            if (inLink) linkLen += n;
            continue;
        }
        if (hiddenOrFurniture(c)) { c.len = 0; c.linkLen = 0; continue; }
        measure(c, inLink || c.tag === 'a');
        len += c.len;
        linkLen += c.linkLen;
    }
    node.len = len;
    node.linkLen = linkLen;
}

function collect(node, test, out = []) {
    for (const c of node.children) {
        if (!isElement(c) || hiddenOrFurniture(c)) continue;
        if (test(c)) out.push(c);
        collect(c, test, out);
    }
    return out;
}

const largest = (list) => list.reduce((best, el) => (!best || el.len > best.len ? el : best), null);

/** The element the article is in: the largest `<article>`, else `<main>`, else the whole page. */
function mainRoot(tree) {
    const main = largest(collect(tree, el => el.tag === 'main' || attrOf(el.attrs, 'role') === 'main'));
    const article = largest(collect(tree, el => el.tag === 'article' || attrOf(el.attrs, 'itemprop') === 'articleBody'));
    if (article && article.len >= 400 && article.len >= 0.3 * (main?.len || 0)) return { root: article, whole: false };
    if (main && main.len >= 400) return { root: main, whole: false };
    return { root: tree, whole: true };
}

function textBlocks(root, whole) {
    const blocks = [];
    let buf = null;
    const flush = () => {
        if (buf) blocks.push(buf);
        buf = null;
    };
    const furniture = (el) => {
        if (whole && el.tag === 'header') return true;
        // Prism's "code-toolbar" wraps the code block itself, not a toolbar of the page.
        const cls = `${attrOf(el.attrs, 'class') || ''} ${attrOf(el.attrs, 'id') || ''}`.replace(CODE_WRAPPER, ' ');
        // A wrapper whose class only MENTIONS a sidebar ("has-sidebar") holds
        // the article: never more than half the text is furniture.
        return CLASS_FURNITURE.test(cls) && el.len < 0.5 * root.len;
    };
    const walk = (node, kind, inLink, inCode = false) => {
        for (const c of node.children) {
            if (!isElement(c)) {
                if (!buf) buf = { kind, text: '', link: 0 };
                const t = decodeEntities(c);
                buf.text += t;
                if (inLink) buf.link += t.replace(/\s+/g, '').length;
                continue;
            }
            // A highlighter's spans and wrappers carry class names like
            // "comment" and "toolbar" for the CODE's sake, so a class is never
            // read as page furniture at or inside a code block.
            const code = inCode || c.tag === 'pre' || c.tag === 'code';
            if (hiddenOrFurniture(c) || (!code && furniture(c))) continue;
            // A printed book's page number ("{ix}", Project Gutenberg's
            // `pagenum`) is not its text, nor part of a chapter's name.
            if (hasClass(c, 'pagenum')) continue;
            if (/^h\d$/.test(kind)) {
                // In a heading, an illustration's caption is not the chapter's
                // name, and a picture's alt text names a heading that has no
                // words of its own ("PREFACE." drawn as lettering).
                if (hasClass(c, 'caption')) continue;
                if (c.tag === 'img') {
                    const alt = decodeEntities(attrOf(c.attrs, 'alt') || '').trim();
                    if (alt) {
                        if (!buf) buf = { kind, text: '', link: 0 };
                        buf.alt = buf.alt ? `${buf.alt} ${alt}` : alt;
                    }
                    continue;
                }
            }
            if (c.tag === 'br') {
                if (buf) buf.text += '\n';
                continue;
            }
            if (c.tag === 'td' || c.tag === 'th') {
                if (buf) buf.text += ' ';
                walk(c, kind, inLink, code);
                if (buf) buf.text += ' ';
                continue;
            }
            if (!BLOCK.has(c.tag)) {
                walk(c, kind, inLink || c.tag === 'a', code);
                continue;
            }
            flush();
            const next = /^h[1-6]$/.test(c.tag) ? c.tag
                : c.tag === 'li' || c.tag === 'dt' || c.tag === 'dd' ? 'item'
                    : c.tag === 'pre' ? 'pre'
                        : c.tag === 'blockquote' ? 'quote'
                            : kind === 'item' || kind === 'quote' || /^h\d$/.test(kind) ? kind : 'para';
            walk(c, next, inLink, code);
            flush();
        }
    };
    walk(root, 'para', false);
    return blocks;
}

function formatBlock(b) {
    if (b.kind === 'pre') {
        const code = b.text.replace(/^\n+|\s+$/g, '');
        return code ? `\`\`\`\n${code}\n\`\`\`` : '';
    }
    // A heading with no words of its own is named by its picture's alt text.
    const text = (b.text.trim() || (/^h\d$/.test(b.kind) && b.alt) || '').replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
    if (!text) return '';
    const chars = text.replace(/\s+/g, '').length;
    // A row of links is a menu, whatever element holds it.
    if (!/^h\d$/.test(b.kind) && b.link > 0.6 * chars) return '';
    if (/^h\d$/.test(b.kind)) return `${'#'.repeat(Number(b.kind[1]))} ${text.replace(/\n/g, ' ')}`;
    if (b.kind === 'item') return `- ${text.replace(/\n/g, ' ')}`;
    if (b.kind === 'quote') return text.split('\n').map(l => `> ${l}`).join('\n');
    return text;
}

function metaContent(html, key) {
    for (const m of html.matchAll(/<meta\b([^<>]*)>/gi)) {
        const attrs = m[1];
        const name = attrOf(attrs, 'property') || attrOf(attrs, 'name');
        if (name && name.toLowerCase() === key) return attrOf(attrs, 'content') || '';
    }
    return '';
}

/** A site's name reduced to letters and digits, so "Wikipedia" meets "wikipedia". */
const siteKey = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function pageTitle(html, host = '') {
    const og = metaContent(html, 'og:title') || metaContent(html, 'twitter:title');
    const raw = og || titleTag(html);
    let title = decodeEntities(raw).replace(/\s+/g, ' ').trim();
    if (!og) {
        // "Article name | Site" / "Article name - Site": the site's name off.
        const cut = title.replace(/\s+[|–—·•]\s+[^|–—·•]{1,60}$/, '').replace(/\s+-\s+[^-]{1,40}$/, '').trim();
        if (cut.length >= 8) title = cut;
    } else {
        // An og:title carries the site's name only sometimes ("Index fund -
        // Wikipedia"), so there the tail goes only when it IS that name: the
        // page's og:site_name, or a label of its host.
        const tail = /\s+(?:[|–—·•]|-)\s+([^|–—·•-]{1,60})$/.exec(title);
        const names = new Set([siteKey(decodeEntities(metaContent(html, 'og:site_name'))),
            ...String(host).toLowerCase().split('.').slice(0, -1).filter(l => l.length >= 3 && l !== 'www')]);
        names.delete('');
        if (tail && names.has(siteKey(tail[1])) && tail.index >= 8) title = title.slice(0, tail.index).trim();
    }
    return title.slice(0, 300);
}

/**
 * The main text of a page as Markdown-ish lines: `#` headings at their level,
 * `-` list items, paragraphs apart, a `<pre>` fenced. Exported for the gate.
 */
export function mainText(html, { host = '' } = {}) {
    const s = String(html || '');
    const tree = parseHtml(s);
    measure(tree);
    const { root, whole } = mainRoot(tree);
    const text = textBlocks(root, whole).map(formatBlock).filter(Boolean).join('\n\n');
    return { title: pageTitle(s, host), text };
}

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
/**
 * App clients in the order asked; one that answers an empty caption body or a
 * bot check is followed by the next.
 */
const YT_CLIENTS = [
    {
        name: 'ANDROID_VR', id: 28, version: '1.65.10',
        ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        extra: { androidSdkVersion: 32, osName: 'Android', osVersion: '12L', deviceMake: 'Oculus', deviceModel: 'Quest 3' },
    },
    {
        name: 'ANDROID', id: 3, version: '21.26.364',
        ua: 'com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip',
        extra: { androidSdkVersion: 30, osName: 'Android', osVersion: '11' },
    },
    {
        name: 'IOS', id: 5, version: '21.26.4',
        ua: 'com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        extra: { deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82' },
    },
];

const baseLang = (code) => interfaceCodeOf(code).split('-')[0];

async function playerOf(id, client, lang, signal) {
    const res = await fetchImpl(PLAYER_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': client.ua,
            'X-YouTube-Client-Name': String(client.id),
            'X-YouTube-Client-Version': client.version,
        },
        body: JSON.stringify({
            context: { client: { clientName: client.name, clientVersion: client.version, hl: interfaceCodeOf(lang) === 'zh-Hant' ? 'zh-TW' : baseLang(lang) || 'en', gl: 'US', ...client.extra } },
            videoId: id,
            contentCheckOk: true,
            racyCheckOk: true,
        }),
        signal: deadline(signal),
    });
    if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        throw Object.assign(new Error(`the player answered ${res.status}`), { status: res.status });
    }
    return JSON.parse(await readCappedText(res, PLAYER_BYTES, { refuse: true }));
}

/** Why a video cannot be read, from the player's answer; null when it can. */
function unplayable(player) {
    const ps = player?.playabilityStatus || {};
    const status = String(ps.status || '');
    const vd = player?.videoDetails || {};
    const why = [ps.reason, ...(Array.isArray(ps.messages) ? ps.messages : []),
        ps.errorScreen?.playerErrorMessageRenderer?.subreason?.simpleText].filter(x => typeof x === 'string').join(' ');
    if (status === 'OK') return vd.isLive || vd.isUpcoming ? 'video_live' : null;
    if (status === 'LIVE_STREAM_OFFLINE') return 'video_live';
    if (status === 'LOGIN_REQUIRED') {
        if (/private/i.test(why)) return 'video_private';
        if (/\bage\b|inappropriate|mature/i.test(why)) return 'video_age';
        return 'token_wall';
    }
    if (/^(?:AGE_CHECK_REQUIRED|AGE_VERIFICATION_REQUIRED|CONTENT_CHECK_REQUIRED)$/.test(status)) return 'video_age';
    if (status === 'UNPLAYABLE') {
        if (/member/i.test(why)) return 'video_members';
        if (/\blive\b/i.test(why) || vd.isLiveContent) return 'video_live';
    }
    return 'video_unavailable';
}

/** A caption track's address as JSON, or null when it is not on youtube.com over https. */
function captionUrl(baseUrl) {
    let u;
    try { u = new URL(String(baseUrl || '')); } catch { return null; }
    if (u.protocol !== 'https:' || !CAPTION_HOST.test(u.hostname)) return null;
    u.searchParams.set('fmt', 'json3');
    return u.href;
}

/** Written captions in the learner's language, then in English, then any; then automatic ones. */
function pickTrack(tracks, lang) {
    const want = baseLang(lang);
    // The learner's own script of Chinese before the other one.
    const own = interfaceCodeOf(lang);
    const written = tracks.filter(t => t.kind !== 'asr');
    const auto = tracks.filter(t => t.kind === 'asr');
    return written.find(t => interfaceCodeOf(t.languageCode) === own)
        || written.find(t => baseLang(t.languageCode) === want)
        || written.find(t => baseLang(t.languageCode) === 'en')
        || written[0]
        || auto.find(t => interfaceCodeOf(t.languageCode) === own)
        || auto.find(t => baseLang(t.languageCode) === want)
        || auto[0]
        || null;
}

const clock = (ms) => {
    const s = Math.floor(Math.max(0, ms) / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

/**
 * A caption track (YouTube's json3) as text: one line per half minute or so,
 * each opened by its time mark, so a lesson can say where in the video a point
 * is made. '' when the body is empty or not captions.
 */
export function captionText(raw) {
    let data;
    try { data = JSON.parse(String(raw || '')); } catch { return ''; }
    const events = Array.isArray(data?.events) ? data.events : [];
    const lines = [];
    let cur = null;
    for (const ev of events) {
        if (!Array.isArray(ev?.segs)) continue;
        const text = ev.segs.map(s => (typeof s?.utf8 === 'string' ? s.utf8 : '')).join('').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const t = Number(ev.tStartMs) || 0;
        if (!cur || t - cur.t >= 30_000) {
            cur = { t, parts: [] };
            lines.push(cur);
        }
        cur.parts.push(text);
    }
    return lines.map(l => `[${clock(l.t)}] ${l.parts.join(' ')}`).join('\n');
}

async function readVideo(link, { lang, signal }) {
    const { id, short } = link.video;
    let title = '';
    let seconds = null;
    const verdicts = [];
    let emptyBody = false;
    let noTracks = false;
    let thrown = null;
    for (const client of YT_CLIENTS) {
        let player;
        try {
            player = await playerOf(id, client, lang, signal);
        } catch (err) {
            // 429, 403 or an absurdly large answer: YouTube is keeping this
            // machine out (the token wall), and retrying meets it again.
            const why = thrownReason(err, signal);
            if (err?.status === 429 || err?.status === 403 || why === 'too_large') {
                verdicts.push('token_wall');
                continue;
            }
            thrown = why;
            if (thrown === 'cancelled' || thrown === 'refused') break;
            continue;
        }
        const vd = player?.videoDetails || {};
        if (!title && typeof vd.title === 'string') title = vd.title.replace(/\s+/g, ' ').trim().slice(0, 300);
        if (seconds == null && Number(vd.lengthSeconds) > 0) seconds = Number(vd.lengthSeconds);
        const verdict = unplayable(player);
        if (verdict) {
            verdicts.push(verdict);
            // Gone, private, live or for members is the same for every client;
            // an age check and a bot check may not be.
            if (verdict !== 'video_age' && verdict !== 'token_wall') break;
            continue;
        }
        const tracks = (player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [])
            .filter(t => t && captionUrl(t.baseUrl));
        const track = pickTrack(tracks, lang);
        if (!track) {
            noTracks = true;
            continue;
        }
        let body = '';
        try {
            // A redirect stays on youtube.com too, or the check above is only of the first address.
            const res = await fetchImpl(captionUrl(track.baseUrl), {
                headers: { 'User-Agent': client.ua },
                allowRedirect: (next) => next.protocol === 'https:' && CAPTION_HOST.test(next.hostname),
                signal: deadline(signal),
            });
            if (res.ok) body = await readCappedText(res, CAPTION_BYTES);
            else await res.body?.cancel?.().catch(() => {});
        } catch (err) {
            const why = thrownReason(err, signal);
            // Captions sent off youtube.com were not let through: for the
            // learner that is YouTube not giving them, not "this computer".
            if (why === 'refused') {
                emptyBody = true;
                continue;
            }
            thrown = why;
            if (thrown === 'cancelled') break;
            continue;
        }
        const text = captionText(body);
        if (!text) {
            emptyBody = true;
            continue;
        }
        return {
            ok: true, kind: 'video', url: link.url, host: link.host, title: title || 'YouTube video',
            minutes: seconds ? Math.max(1, Math.round(seconds / 60)) : null,
            captions: track.kind === 'asr' ? 'auto' : 'manual',
            language: interfaceCodeOf(track.languageCode),
            short: !!short,
            text,
        };
    }
    const definite = verdicts.find(v => v !== 'token_wall');
    const reason = thrown === 'cancelled' ? 'cancelled'
        : definite || (emptyBody || verdicts.includes('token_wall') ? 'token_wall' : noTracks ? 'no_captions' : thrown || 'network');
    return fail(link, reason, { kind: 'video', title });
}
