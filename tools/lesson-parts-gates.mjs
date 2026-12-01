#!/usr/bin/env node
/**
 * A lesson in parts says how far the learner is, in words they can read.
 *
 * A learner read part 1 of 2, saw the same "Read" tick a whole lesson ends on,
 * and took the lesson for finished: the only sign of the second part was an
 * 11 px "Part 1 of 2" above the heading. Three things answer it, and this
 * pins each:
 *   1. `lessonParts` (ChapterGroup.tsx) counts a topic's parts read: on earlier
 *      visits (`readBefore`) plus in this stream, across every chapter of the
 *      topic, and nothing for a one-part lesson;
 *   2. the topic header draws one segment per part beside that count in words;
 *   3. a part that is not the last ends on "Part n of N read. Part n+1 is
 *      next.", never the bare "Read", and its label is not small print.
 *
 *   node tools/lesson-parts-gates.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const lesson = (key, nodeId, partIndex, partCount, extra = {}) => ({ key, kind: 'lesson', nodeId, partIndex, partCount, ...extra });
const question = (key, nodeId) => ({ key, kind: 'question', nodeId });

mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'lesson-parts-'));
const chapterGroup = join(root, 'src', 'components', 'feed', 'ChapterGroup.tsx');
try {
    const outfile = join(scratch, 'chapter-group.mjs');
    await esbuild.build({
        entryPoints: [chapterGroup],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent', jsx: 'automatic',
        plugins: [{
            name: 'stub-imports',
            setup(build) {
                // The function under test is pure: every import is an inert stub.
                build.onResolve({ filter: /.*/ }, (args) => args.importer === chapterGroup
                    ? { path: args.path, namespace: 'stub' } : undefined);
                build.onResolve({ filter: /.*/, namespace: 'stub' }, (args) => ({ path: args.path, namespace: 'stub' }));
                build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                    contents: 'module.exports = new Proxy(function () { }, { get: (_, key) => key === "__esModule" ? false : function () { } });',
                    loader: 'js',
                }));
            },
        }],
    });
    const { lessonParts } = await import(pathToFileURL(outfile).href);

    console.log('\nHow many parts of a topic are read');
    {
        const fresh = [lesson('a1', 7, 1, 2), question('q1', 7), lesson('a2', 7, 2, 2)];
        check('a new two-part lesson: 0 of 2', JSON.stringify(lessonParts(fresh, 7, {})) === '{"read":0,"total":2,"readParts":[]}',
            JSON.stringify(lessonParts(fresh, 7, {})));
        check('part 1 read in this stream: 1 of 2', lessonParts(fresh, 7, { a1: true })?.read === 1);
        check('both read: 2 of 2', lessonParts(fresh, 7, { a1: true, a2: true })?.read === 2);
        check('a question answered is not a part read', lessonParts(fresh, 7, { q1: true })?.read === 0);

        // Back two weeks later: part 2 of 2 opens the topic, part 1 read before.
        const back = [lesson('b2', 9, 2, 2, { readBefore: [{ partIndex: 1, partCount: 2, partTitle: 'Alphabet', readAt: '2026-11-16T10:00:00Z' }] })];
        check('a part read on an earlier visit counts: 1 of 2', lessonParts(back, 9, {})?.read === 1);
        check('…and 2 of 2 once part 2 is read', lessonParts(back, 9, { b2: true })?.read === 2);

        // Part 1 read here, then a later page brings part 2, which quotes
        // part 1 in `readBefore`: one part read, not two.
        const paged = [lesson('e1', 6, 1, 2), lesson('e2', 6, 2, 2, { readBefore: [{ partIndex: 1, partCount: 2, partTitle: 'Stress', readAt: '2026-12-01T09:00:00Z' }] })];
        check('a part read here and quoted by a later page counts once: 1 of 2', lessonParts(paged, 6, { e1: true })?.read === 1,
            JSON.stringify(lessonParts(paged, 6, { e1: true })));

        // Reported before it was read: done so the stream moves on, not read.
        check('a reported part is not a part read', lessonParts(fresh, 7, { a1: true }, c => c.key === 'a1')?.read === 0);
        // Part 1 reported, part 2 read: the part read is part 2, so its segment is the one filled.
        const skipped = lessonParts(fresh, 7, { a1: true, a2: true }, c => c.key === 'a1');
        check('part 1 reported and part 2 read: 1 of 2, and the part read is part 2',
            skipped?.read === 1 && JSON.stringify(skipped?.readParts) === '[2]', JSON.stringify(skipped));

        // A review round splits the topic into two chapters; still one lesson.
        const split = [lesson('c1', 4, 1, 3), question('r1', 99), lesson('c2', 4, 2, 3), lesson('c3', 4, 3, 3)];
        check('parts in a later chapter of the same topic count too', lessonParts(split, 4, { c1: true, c2: true })?.read === 2);
        check('another topic\'s cards do not', lessonParts([...split, lesson('x1', 5, 1, 3)], 4, { x1: true })?.read === 0);

        check('a one-part lesson has nothing to count', lessonParts([lesson('d1', 3, 1, 1)], 3, {}) === null);
        check('a topic with no lesson in the stream has nothing to count', lessonParts([question('q', 8)], 8, {}) === null);
    }
} finally {
    rmSync(scratch, { recursive: true, force: true });
}

console.log('\nWhat the screen says');
{
    const group = readFileSync(chapterGroup, 'utf8');
    check('the header draws one segment per part', /Array\.from\(\{ length: total \}/.test(group) && /<ProgressBar[^>]*value=\{readParts\.includes\(i \+ 1\) \? 1 : 0\}/.test(group));
    check('…each filled for its own part, and the count announced politely when it changes',
        !/value=\{i < read/.test(group) && /<p aria-live="polite"[^>]*>\s*\{read === 0/.test(group));
    check('…beside the count in words', /t\("Lesson in \{\{count\}\} parts"/.test(group) && /t\("\{\{read\}\} of \{\{count\}\} parts read"/.test(group));
    const view = readFileSync(join(root, 'src', 'components', 'feed', 'FeedView.tsx'), 'utf8');
    check('the stream hands every chapter its parts', /parts=\{lessonParts\(feedCards, group\.head\.nodeId, feedDone, isReported\)\}/.test(view));

    const card = readFileSync(join(root, 'src', 'components', 'feed', 'LessonCard.tsx'), 'utf8');
    check('a part that is not the last ends on the part to come, not a bare "Read"',
        /card\.partIndex < card\.partCount\s*\?\s*t\("Part \{\{n\}\} of \{\{total\}\} read\. Part \{\{next\}\} is next\."/.test(card));
    const label = /<p className="([^"]*)">\{label\}<\/p>/.exec(card)?.[1] ?? '';
    check('the "Part n of N" label is not small print', /\btext-(sm|base)\b/.test(label) && !/text-(2xs|3xs|xs)\b/.test(label), label);

    for (const loc of ['en', 'ru']) {
        const d = JSON.parse(readFileSync(join(root, 'src', 'locales', `${loc}.json`), 'utf8'));
        check(`${loc}: the three lines are translated`,
            !!d['Part {{n}} of {{total}} read. Part {{next}} is next.'] && !!d['Lesson in {{count}} parts_other'] && !!d['{{read}} of {{count}} parts read_other']);
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
