#!/usr/bin/env node
/**
 * The release review a stable release waits for (tools/lib/releaseReview.mjs).
 *
 *   node tools/release-review.mjs pack [--to REF] [--from TAG] [--out DIR]
 *       What changed since the last stable release, laid out for review:
 *       the commits, every changed file under the area it is read in (most
 *       sensitive first), the added lines worth reading first, and the
 *       dependency changes. Writes DIR/pack.md and DIR/pack.json
 *       (default temp/release-review/<REF's first 7 hex digits>). Reads git only.
 *
 *   node tools/release-review.mjs record --version X.Y.Z [--to REF]
 *       Writes the record's skeleton, .github/release-reviews/X.Y.Z.md, with
 *       `from` and `swept` filled in and `open` left to answer.
 *
 *   node tools/release-review.mjs check --version X.Y.Z [--at REF]
 *       The check the stable release runs, on REF (default HEAD).
 *
 * The pack is where the reading starts, not its end: each area is handed to
 * its own reviewer (a person, or a model with the area's files and the pack),
 * every finding is checked against the code, and the record says what was
 * read and what was fixed. CONTRIBUTING.md "Releasing" has the order.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { highestStable } from './lib/releaseChannel.mjs';
import {
    REVIEW_AREAS, areaOf, dependencyChanges, gatherReview, hotSpots, previousStableFor, reviewCheck, reviewPath,
} from './lib/releaseReview.mjs';

const [command, ...rest] = process.argv.slice(2);
const FLAGS = new Set(['force']);
const args = {};
for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) continue;
    const name = a.slice(2);
    const next = rest[i + 1];
    if (FLAGS.has(name)) args[name] = true;
    else if (next === undefined || next.startsWith('--')) {
        console.error(`${a} needs a value.`);
        process.exit(2);
    } else { args[name] = next; i++; }
}

function git(...gitArgs) {
    const r = spawnSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ${gitArgs.join(' ')}: ${(r.stderr || '').trim()}`);
    return r.stdout.trim();
}
const gitOk = (...gitArgs) => spawnSync('git', gitArgs, { encoding: 'utf8' }).status === 0;
const gitTry = (...gitArgs) => { try { return git(...gitArgs); } catch { return null; } };
const tagsHere = () => git('tag', '-l').split('\n').map((t) => t.trim()).filter(Boolean);
const json = (ref, file) => { try { return JSON.parse(gitTry('show', `${ref}:${file}`) || 'null'); } catch { return null; } };

/** The stable release a review of `version` starts from (previousStableFor);
 *  with no plain version, the newest stable tag of all. */
function lastStable(version) {
    const v = /^\d+\.\d+\.\d+$/.test(version || '') ? previousStableFor(tagsHere(), version) : highestStable(tagsHere());
    return v ? `v${v}` : null;
}
// Written from the repository's top, wherever it is run from.
const top = () => git('rev-parse', '--show-toplevel');
// Tests and scratch scripts start processes and delete folders by design.
const TEST_FILE = /(^|\/)(temp|fixtures?|__fixtures__)\/|-gates\.mjs$|\.test\.[cm]?[jt]sx?$|(^|\/)tools\/[^/]*harness\//;

function pack() {
    const to = git('rev-parse', `${args.to || 'HEAD'}^{commit}`);
    // Before the release pull request bumps package.json, it still names the
    // release already out, and that release is where the review starts.
    const pkgVersion = json(to, 'package.json')?.version;
    const from = args.from || (tagsHere().includes(`v${pkgVersion}`) ? `v${pkgVersion}` : lastStable(pkgVersion));
    if (!from) throw new Error('No stable tag in this history; name where the review starts with --from.');
    const fromSha = git('rev-parse', `${from}^{commit}`);
    const commits = git('log', '--first-parent', '--format=%H%x09%cs%x09%s', `${fromSha}..${to}`)
        .split('\n').filter(Boolean).map((l) => { const [sha, date, ...s] = l.split('\t'); return { sha, date, subject: s.join('\t') }; });
    const files = git('diff', '--numstat', '--no-renames', fromSha, to).split('\n').filter(Boolean).map((l) => {
        const [add, del, ...p] = l.split('\t');
        const file = p.join('\t');
        return { file, added: add === '-' ? null : Number(add), deleted: del === '-' ? null : Number(del), area: areaOf(file) };
    });
    // Lockfiles and the translations are counted, not read line by line here.
    const spots = hotSpots(git('diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', fromSha, to, '--', '.',
        ':(exclude)package-lock.json', ':(exclude)src/locales/**', ':(exclude)**/*.min.js')).filter((s) => !TEST_FILE.test(s.file));
    const deps = dependencyChanges({
        fromPkg: json(fromSha, 'package.json'), toPkg: json(to, 'package.json'),
        fromLock: json(fromSha, 'package-lock.json'), toLock: json(to, 'package-lock.json'),
    });

    const out = args.out || join(top(), 'temp', 'release-review', to.slice(0, 7));
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'pack.json'), `${JSON.stringify({ from, fromSha, to, commits, files, spots, deps }, null, 2)}\n`);

    const lines = [];
    const sum = (list, key) => list.reduce((n, f) => n + (f[key] || 0), 0);
    lines.push(`# Release review pack: ${from}..${to.slice(0, 7)}`, '');
    lines.push(`${commits.length} commits, ${files.length} files, +${sum(files, 'added')} -${sum(files, 'deleted')} lines.`, '');
    lines.push('Read each area below on its own, most sensitive first. A hot spot is a lead, not a finding: '
        + 'check every one against the code around it before it goes in the record.', '');
    lines.push('## Areas', '');
    for (const [area] of REVIEW_AREAS) {
        const inArea = files.filter((f) => f.area === area);
        if (!inArea.length) continue;
        lines.push(`### ${area} (${inArea.length} files, +${sum(inArea, 'added')} -${sum(inArea, 'deleted')})`, '');
        const shown = area.startsWith('Tests, docs') ? inArea.slice(0, 40) : inArea;
        for (const f of shown) lines.push(`- \`${f.file}\` +${f.added ?? 'bin'} -${f.deleted ?? 'bin'}`);
        if (shown.length < inArea.length) lines.push(`- ... and ${inArea.length - shown.length} more (pack.json lists them all)`);
        const here = spots.filter((s) => areaOf(s.file) === area);
        if (here.length) {
            lines.push('', 'Read first:', '');
            for (const s of here) lines.push(`- \`${s.file}:${s.line}\` ${s.kind}: \`${s.text.replaceAll('`', "'")}\``);
        }
        lines.push('');
    }
    lines.push('## Dependencies', '');
    const dep = (c) => c.change === 'added' ? `${c.name} ${c.to} (new)` : c.change === 'removed' ? `${c.name} (removed)` : `${c.name} ${c.from} -> ${c.to}`;
    lines.push(`Runtime: ${deps.runtime.length ? deps.runtime.map(dep).join(', ') : 'no change'}.`);
    lines.push(`Development: ${deps.dev.length ? deps.dev.map(dep).join(', ') : 'no change'}.`);
    lines.push(`Installed tree: ${deps.lockAdded.length} new, ${deps.lockChanged.length} changed, ${deps.lockRemoved.length} removed.`);
    if (deps.lockAdded.length) lines.push('', `New in the tree: ${deps.lockAdded.map((c) => `${c.name}@${c.to}`).join(', ')}.`);
    lines.push('', '## Commits', '');
    for (const c of commits) lines.push(`- ${c.date} \`${c.sha.slice(0, 7)}\` ${c.subject}`);
    lines.push('');
    writeFileSync(join(out, 'pack.md'), lines.join('\n'));
    console.log(`${commits.length} commits, ${files.length} files, ${spots.length} hot spots, `
        + `${deps.runtime.length} runtime dependency changes. Wrote ${join(out, 'pack.md')} and pack.json.`);
}

function record() {
    const version = String(args.version || '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('--version X.Y.Z: the stable release this review is for.');
    const to = git('rev-parse', `${args.to || 'HEAD'}^{commit}`);
    const from = lastStable(version) || 'none';
    const path = join(top(), reviewPath(version));
    if (existsSync(path) && !args.force) throw new Error(`${path} exists; edit it, or pass --force to start it again.`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
        `# Release review, ${version}`,
        '',
        `version: ${version}`,
        `from: ${from}`,
        `swept: ${to}`,
        'open: (write "none" once every finding is fixed or answered)',
        '',
        '## What was read',
        '',
        `Everything from ${from === 'none' ? 'the first commit' : from} to \`${to.slice(0, 7)}\`, area by area, from the pack `
            + '(`node tools/release-review.mjs pack`), and how: who or what read each area.',
        '',
        '## Found and fixed',
        '',
        'Each finding in one line: what it was, where, and the change that fixed it. A finding that was not a real '
            + 'problem says why. A problem that is not fixed goes to a private security advisory, not here.',
        '',
    ].join('\n'));
    console.log(`Wrote ${path}.`);
}

function check() {
    const version = String(args.version || '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('--version X.Y.Z: the stable release to check.');
    const built = git('rev-parse', `${args.at || 'HEAD'}^{commit}`);
    const r = reviewCheck(gatherReview({ git, gitOk, gitTry, built, version, tags: tagsHere() }));
    console.log(`${version} at ${built.slice(0, 7)}: reviewed from ${r.from} to ${r.swept.slice(0, 7)}, nothing after it unreviewed.`);
}

// Paths, pathspecs and the record are read from the repository's top, wherever
// this is run from.
process.chdir(top());
const commands = { pack, record, check };
if (!commands[command]) {
    console.error('Usage: node tools/release-review.mjs pack|record|check [options] (see the top of this file)');
    process.exit(2);
}
try {
    commands[command]();
} catch (e) {
    console.error(e.message);
    process.exitCode = 1;
}
