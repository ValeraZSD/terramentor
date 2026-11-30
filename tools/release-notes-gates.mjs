// tools/release-notes-gates.mjs — the "What's new" list, rendered.
//
// Run:  node tools/release-notes-gates.mjs
//
// A nightly's heading is the day it was published. Two nightlies cut on the
// same day used to draw that day twice in a row, one heading each; they now
// share one heading, each release keeping its own number, its own lines and
// its own link to the rest of its changes. Pinned here on the real component
// (src/components/update/ReleaseNotes.tsx), rendered to markup:
//   - same day, two nightlies: the date once, both numbers, both lists;
//   - different days: a heading each;
//   - a stable release keeps its headline as its own heading, even on a day a
//     nightly was also cut;
//   - every release keeps its "more on GitHub" link, to its own release page.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 600)}` : ''}`); }
};

let esbuild;
try { esbuild = require('esbuild'); } catch {
    console.log('SKIPPED: release notes — esbuild unavailable');
    process.exit(0);
}

mkdirSync(join(repoRoot, 'node_modules', '.cache'), { recursive: true });
const dir = mkdtempSync(join(repoRoot, 'node_modules', '.cache', 'release-notes-'));
const out = join(dir, 'notes.cjs');
await esbuild.build({
    stdin: {
        contents: "import { createElement } from 'react'; import { renderToStaticMarkup } from 'react-dom/server';"
            + " import ReleaseNotesList from './src/components/update/ReleaseNotes';"
            + ' export const render = (notes) => renderToStaticMarkup(createElement(ReleaseNotesList, { notes, repoUrl: "https://example.test/r" }));',
        resolveDir: repoRoot, loader: 'js',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'silent',
});
const { render } = require(out);

// Noon UTC: the same calendar day in every time zone a runner may sit in.
const release = (version, day, items, { title = null, more = 0 } = {}) =>
    ({ version, publishedAt: `${day}T12:00:00Z`, title, items, more, libraries: 0 });
const headings = (html) => [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]);
const count = (html, s) => html.split(s).length - 1;

{
    const html = render({ omitted: 0, releases: [
        release('1.7.0-nightly.20261129.2', '2026-11-29', ['Second line A', 'Second line B']),
        release('1.7.0-nightly.20261129.1', '2026-11-29', ['First line A'], { more: 9 }),
        release('1.7.0-nightly.20261128.3', '2026-11-28', ['Older line'], { more: 8 }),
    ] });
    const h = headings(html);
    check('same day: one heading for both nightlies, one for the day before', h.length === 2, JSON.stringify(h));
    check('...and the two headings are different days', h.length === 2 && h[0] !== h[1], JSON.stringify(h));
    check('...each nightly still shows its own number',
        html.includes('nightly.20261129.2') && html.includes('nightly.20261129.1') && html.includes('nightly.20261128.3'));
    check('...the first day\'s date is not repeated under a number', count(html, h[0]) === 1, html);
    check('...every line of both lists is drawn',
        ['Second line A', 'Second line B', 'First line A', 'Older line'].every((s) => html.includes(s)));
    check('...the newer nightly\'s lines come first',
        html.indexOf('Second line A') < html.indexOf('First line A') && html.indexOf('First line A') < html.indexOf('Older line'));
    check('...each "more" link goes to its own release page',
        html.includes('releases/tag/v1.7.0-nightly.20261129.1') && html.includes('releases/tag/v1.7.0-nightly.20261128.3'), html);
}

{
    const html = render({ omitted: 0, releases: [
        release('1.7.0-nightly.20261129.2', '2026-11-29', ['Nightly line']),
        release('1.7.0', '2026-11-29', ['Stable line'], { title: 'Release 1.7.0 headline' }),
        release('1.7.0-nightly.20261129.1', '2026-11-29', ['Earlier nightly line']),
    ] });
    const h = headings(html);
    check('a stable release keeps its own headline between nightlies of its day',
        h.length === 3 && h[1] === 'Release 1.7.0 headline', JSON.stringify(h));
}

// From the stable-release block above on, the checks pass on the code before
// the fix too: they guard what the merge must not swallow, not the date.
{
    const html = render({ omitted: 0, releases: [
        release('1.7.1', '2026-12-07', ['Fix line'], { title: 'Same headline' }),
        release('1.7.0', '2026-11-29', ['Stable line'], { title: 'Same headline' }),
    ] });
    check('two stable releases with the same headline keep a heading each', headings(html).length === 2, JSON.stringify(headings(html)));
}

{
    const html = render({ omitted: 0, releases: [release('1.7.0-nightly.20261129.1', '2026-11-29', ['Only line'])] });
    check('one nightly: one heading, its number under it', headings(html).length === 1 && html.includes('nightly.20261129.1'));
}

try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
