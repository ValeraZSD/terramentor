/**
 * The one field of an imported course that ends up in an `href`: a `javascript:`
 * URL there is script execution in the app's own origin, and a shared course is a
 * likely carrier.
 *
 * Unlike `validateUrlTemplate`, **http is allowed here**. An add-on template is
 * sent outbound with the learner's topic, so plaintext leaks; a resource is a
 * bookmark, and real course material lives on plain-http pages.
 *
 * No-import module on purpose: `tools/import-gates.mjs` applies the same rule
 * without a database. Mirrored on the client in `src/utils/url.ts`.
 */

export const MAX_URL_LENGTH = 2000;

/** The only two schemes a resource link may use. */
export const SAFE_URL_PROTOCOLS = ['http:', 'https:'];

/** A name, a colon, a port, then the end or the start of a path, query or fragment. */
const HOST_WITH_PORT = /^[^/\s:?#]+:\d+(?:[/?#]|$)/;

/**
 * Schemes that can be followed by digits only ("tel:112", "sms:555", "javascript:1"),
 * which HOST_WITH_PORT would take for a host and a port. They keep their own refusal.
 */
const NON_WEB_SCHEMES = ['javascript:', 'data:', 'mailto:', 'tel:', 'sms:', 'file:', 'ftp:', 'blob:', 'vbscript:', 'about:', 'urn:'];

// A refusal is said two ways: `reason`, a fragment for English lines that frame
// it; `messageKey` + `params`, the whole translated sentence a learner reads
// (src/locales; server/clientError.js `keyed` fills the English). `k` marks
// keys for tools/lib/i18nKeys.mjs, defined here to keep this module bare.
const k = (key) => key;
const refused = (reason, messageKey, params) => ({ ok: false, reason, messageKey, ...(params ? { params } : {}) });

/**
 * @param {unknown} value
 * @returns {{ok: true, url: string} | {ok: false, reason: string, messageKey: string, params?: object}}
 *   `ok` with an empty string means "no URL", which is a valid resource.
 */
export function sanitizeUrl(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return { ok: true, url: '' };
    if (raw.length > MAX_URL_LENGTH) {
        return refused(`longer than ${MAX_URL_LENGTH} characters`, k('The link is longer than {{max}} characters.'), { max: MAX_URL_LENGTH });
    }

    let url = parse(raw);

    // A scheme-less entry like "example.com/page" means https. This cannot rescue
    // a dangerous scheme: "javascript:alert(1)" parses first time and is rejected
    // below.
    // "example.com:8080/page" also parses first time, with the host as scheme. A
    // digits-only tail marks it a port, unless the name is a scheme that takes a
    // number ("tel:112"), which stays refused.
    let normalized = raw;
    const hostWithPort = url && !SAFE_URL_PROTOCOLS.includes(url.protocol)
        && !NON_WEB_SCHEMES.includes(url.protocol) && HOST_WITH_PORT.test(raw);
    if (!url || hostWithPort) {
        const prefixed = parse(`https://${raw}`);
        if (!prefixed) return refused('not a valid URL', k('The link is not a valid web address.'));
        url = prefixed;
        normalized = `https://${raw}`;
    }

    if (!SAFE_URL_PROTOCOLS.includes(url.protocol)) {
        return refused(`scheme "${url.protocol}" is not allowed (http or https only)`,
            k('This link starts with {{scheme}}; only http and https links can be saved.'), { scheme: url.protocol });
    }
    // Browsers still honour https://user:pass@host/, which makes a hostile URL
    // read as a familiar one at a glance.
    if (url.username || url.password) {
        return refused('must not contain credentials', k('A link must not contain a user name or password.'));
    }
    if (!url.hostname) return refused('has no hostname', k('The link has no website name in it.'));

    return { ok: true, url: normalized };
}

function parse(value) {
    try { return new URL(value); } catch { return null; }
}
