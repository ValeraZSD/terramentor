// Which build is on disk: the fact the running page needs to know whether it is
// out of date. An open window keeps the JavaScript it loaded, and restarting the
// server does not reload it.
//
// The identity is a hash of `dist/index.html`. Every code and style change
// reaches the page through a hashed filename NAMED IN THAT FILE, so its bytes
// change if and only if the app the browser would load changes. A restart on an
// unchanged build gives the same id and no reload.
//
// Recomputed when the file's mtime/size moves, so a rebuild while the server
// runs is picked up.
//
// The build also stamps its id into the file as `<meta name="build-id">`
// (tools/vite-plugin-build-id.mjs), and this reports the stamped id when there
// is one, giving the page its own id to start from. The stamp is the hash of the
// document BEFORE stamping, so it moves exactly when the hash would. An
// unstamped document is hashed directly. A hand edit to a stamped file after the
// build does not move the id.

import { createHash } from 'node:crypto';
import { statSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

// { path, id, mtimeMs, size }. The PATH is part of the key, not decoration: two
// different files written in the same millisecond at the same length would
// otherwise share an entry, and `freshness-gates` caught exactly that.
let cached = null;

/**
 * @param {string} indexHtmlPath absolute path to the built `dist/index.html`
 * @returns {string|null} a short stable id, or null when there is no build
 *   (a dev checkout serving through Vite — there HMR is the freshness story).
 */
export function buildId(indexHtmlPath) {
    let st;
    try {
        st = statSync(indexHtmlPath);
    } catch {
        cached = null;
        return null;
    }
    if (cached && cached.path === indexHtmlPath && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.id;
    try {
        const html = readFileSync(indexHtmlPath, 'utf8');
        if (!scriptsExist(html, dirname(indexHtmlPath))) return cached ? cached.id : null;
        const id = stampedBuildId(html) ?? hashId(html);
        cached = { path: indexHtmlPath, id, mtimeMs: st.mtimeMs, size: st.size };
        return id;
    } catch {
        // Mid-write during a rebuild: report the previous id rather than a wrong
        // one. The next poll a second later reads the finished file.
        return cached ? cached.id : null;
    }
}

const hashId = (html) => createHash('sha256').update(html).digest('hex').slice(0, 16);

const STAMP = /<meta name="build-id" content="([0-9a-f]{16})">/;

/** The id a built `index.html` carries for itself, or null when it has none. */
export function stampedBuildId(html) {
    return STAMP.exec(html)?.[1] ?? null;
}

/**
 * Write the document's id into it, first thing in `<head>`. Called by the build
 * on the finished `index.html`.
 *
 * First, not last: the boot guard (public/boot-guard.js) runs while the parser
 * is still in the head and reads the id to know it watches a built page.
 */
export function stampBuildId(html) {
    if (stampedBuildId(html) !== null) return html;
    const head = /<head(?:\s[^>]*)?>/i.exec(html);
    if (!head) return html;
    const at = head.index + head[0].length;
    return `${html.slice(0, at)}\n    <meta name="build-id" content="${hashId(html)}">${html.slice(at)}`;
}

/**
 * Is this build finished?
 *
 * A watching build (`npm run standalone:watch`) empties `dist/assets` and writes `index.html`
 * before the chunks it names are back. Announcing that id would send open pages to reload into a
 * document whose only script is a 404. A build is only news once the files it points at exist.
 */
function scriptsExist(html, distDir) {
    const srcs = [...html.matchAll(/<script[^>]+src="\/([^"]+)"/g)].map((m) => m[1]);
    if (srcs.length === 0) return false;      // no entry named at all: not a build
    return srcs.every((src) => existsSync(join(distDir, src)));
}
