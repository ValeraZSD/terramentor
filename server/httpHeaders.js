/**
 * Header values that survive a learner's own language.
 *
 * HTTP header values are Latin-1, and `res.setHeader` THROWS `Invalid character
 * in header content` on anything else (a Cyrillic project name, a Japanese
 * filename). Anything a learner typed that goes into a header must be encoded.
 *
 * Leaf module with no imports, so the gate can assert both functions against
 * Node's `validateHeaderValue` without booting the server.
 */

/**
 * A `Content-Disposition` value that survives a filename in any script.
 *
 * RFC 5987 needs BOTH halves: an ASCII `filename` any client can read, and
 * `filename*` carrying the real name percent-encoded as UTF-8.
 */
export function contentDisposition(name, { inline = true } = {}) {
    const raw = String(name || 'file');
    const ascii = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
    return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(raw)}`;
}

/**
 * JSON for a header value, with every non-ASCII character as a `\uXXXX` escape.
 *
 * `/api/export/:id/anki` sends stats in a header, and they carry the project's
 * name and missing media filenames. Escapes rather than percent-encoding because
 * `\uXXXX` is valid JSON: the client's `JSON.parse` reads it unchanged.
 */
export function headerJson(value) {
    return JSON.stringify(value).replace(
        /[^\x20-\x7e]/g,
        (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
}
