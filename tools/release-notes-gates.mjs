// tools/release-notes-gates.mjs — the "What's new" list, rendered.
//
// Run:  node tools/release-notes-gates.mjs
//
// A nightly's heading is the day it was published. Two nightlies cut on the
// same day share one heading, each release keeping its own number, its own
// lines and its own link to the rest of its changes. Pinned here on the real component
// (src/components/update/ReleaseNotes.tsx), rendered to markup:
//   - same day, two nightlies: the date once, both numbers, both lists;
//   - different days: a heading each;
//   - a stable release keeps its headline as its own heading, even on a day a
//     nightly was also cut;
//   - every release keeps its "more on GitHub" link, to its own release page;
//   - a release that sizes its lines lists the big ones and folds the small
//     ones under "N smaller changes", opened in place; one that does not
//     lists every line; GitHub is linked only for what is never listed;
//   - the header's hover card puts the big lines first.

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
            + ' export const render = (notes, limit) => renderToStaticMarkup(createElement(ReleaseNotesList, { notes, repoUrl: "https://example.test/r", limit }));',
        resolveDir: repoRoot, loader: 'js',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'silent',
});
const { render } = require(out);

// Noon UTC: the same calendar day in every time zone a runner may sit in.
const release = (version, day, items, { title = null, more = 0, ...rest } = {}) =>
    ({ version, publishedAt: `${day}T12:00:00Z`, title, items, more, libraries: 0, ...rest });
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

// Big and small: the window shows every big line and folds the small ones
// in the app, rather than cutting by merge order and sending the rest to GitHub.
{
    const lines = ['Big one', 'Small one', 'Big two', 'Small two', 'Small three'];
    const sized = release('1.8.0-nightly.20261211.1', '2026-12-11', lines, { sizes: ['big', 'small', 'big', 'small', 'small'], technical: 2, libraries: 1 });
    const html = render({ omitted: 0, releases: [sized] });
    const fold = /<details[^>]*>([\s\S]*?)<\/details>/.exec(html);
    const before = fold ? html.slice(0, fold.index) : html;
    check('a sized release lists its big lines outside the fold', ['Big one', 'Big two'].every((x) => before.includes(x)) && !/Small/.test(before), html);
    check('...and its small ones inside one fold, shut until opened, in their order',
        !!fold && !/<details[^>]*\sopen(?:=|>|\s)/.test(html) && /Small one[\s\S]*Small two[\s\S]*Small three/.test(fold[1]) && !/Big/.test(fold[1]), html);
    check('...the fold says how many it holds', !!fold && /3 smaller changes/.test(fold[1]), fold?.[1]);
    check('...and GitHub is linked for the build and library changes only, said as such',
        /3 technical changes on GitHub/.test(html) && !/more change/.test(html), html);

    const unsized = render({ omitted: 0, releases: [release('1.8.0-nightly.20261211.2', '2026-12-11', lines)] });
    check('a release without sizes lists every line and folds nothing', lines.every((x) => unsized.includes(x)) && !unsized.includes('<details'), unsized);
    const many = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`);
    const long = render({ omitted: 0, releases: [release('1.8.0-nightly.20261211.3', '2026-12-11', many)] });
    check('...however many lines it has', many.every((x) => long.includes(`>${x}<`)) && !/on GitHub/.test(long), long.slice(0, 300));
    const allSmall = render({ omitted: 0, releases: [release('1.8.0-nightly.20261211.4', '2026-12-11', ['Tiny'], { sizes: ['small'] })] });
    check('a release of small lines only lists them, with nothing to fold them under', allSmall.includes('>Tiny<') && !allSmall.includes('<details'), allSmall);
    const past = render({ omitted: 0, releases: [release('1.8.0-nightly.20261211.5', '2026-12-11', ['A'], { more: 2, technical: 1 })] });
    check('lines past the cap still say "more" on GitHub, counted with the rest', /3 more changes on GitHub/.test(past), past);

    const card = render({ omitted: 0, releases: [sized] }, 3);
    const shown = [...card.matchAll(/<span class="line-clamp-2">([^<]*)<\/span>/g)].map((m) => m[1]);
    check('the hover card shows big lines first', JSON.stringify(shown) === JSON.stringify(['Big one', 'Big two', 'Small one']), JSON.stringify(shown));
    check('...and counts every line it leaves out, the technical ones too', /and 5 more changes/.test(card), card);
}

try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
