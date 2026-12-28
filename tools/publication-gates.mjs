#!/usr/bin/env node
/**
 * What a push would publish — read over every file git is tracking.
 *
 * Run:  node tools/publication-gates.mjs
 *
 * Not secrets: keys, tokens and credentials are `security-gates.mjs` and
 * `.gitignore`. This is the other class — text that is ordinary in a working
 * tree and wrong on the internet, and that no other check looks at:
 *
 *  • **A private conversation left in a comment.** Design notes are often
 *    written from what someone said while using the app, and the quotation
 *    marks come along: a reader then meets a "he" they cannot identify, saying
 *    something to someone who is not in the room. The REASON belongs in the
 *    comment, the speaker does not.
 *
 *  • **A note to self about the project's own standing**, left in a document
 *    written for strangers. Whatever it says, it is addressed to one reader and
 *    undermines the document it sits in front of. Decide the question, then
 *    publish what was decided; the working note belongs where the work is
 *    planned.
 *
 *  • **The machine it was written on** — absolute paths, directory names from
 *    outside the repository, a hostname.
 *
 *  • **A document being matey at its reader.** A phrase that reassures adds
 *    nothing to the sentence and costs it authority.
 *
 *  • **A change note written into the prose.** "X used to be Y", "(fixed
 *    <date>)" — a sentence about a former state turns a specification into a
 *    changelog, and it ages next to the claim it sits beside. The reason
 *    stays; the history belongs in the changelog.
 *
 * A gate rather than a careful reading, because reading is what people do
 * instead, and nobody re-reads several hundred files before a push.
 *
 * Deliberately narrow: it matches a short list of phrasings, never topics, and
 * an allowlist entry marks a file where the match is the point — a name belongs
 * in the copyright line and in a signature table. It has to quote its own
 * patterns, so it is not scanned for them; its prose is written to pass them
 * anyway, and the same is asked of anything added here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Files git is tracking — the set that a push publishes, and nothing else. */
let tracked;
try {
    tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
        .split('\0').filter(Boolean);
} catch {
    console.log('SKIPPED: not a git checkout, so there is no published file set to read.');
    process.exit(0);
}

/** More text to refuse, for this checkout alone: `publication-terms` in the
 *  repository's `.git/info/`, one regular expression per line, `#` for a comment. */
const termsFile = resolve(repoRoot, execFileSync('git', ['rev-parse', '--git-path', 'info/publication-terms'],
    { cwd: repoRoot, encoding: 'utf8' }).trim());
const localTerms = existsSync(termsFile)
    ? readFileSync(termsFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    : [];

/** Read as text, or skip: a binary is not prose and `.png` has no sentences. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|icns|woff2?|ttf|otf|mp3|mp4|wav|zip|gz|br|db|pdf|apkg)$/i;
// A lockfile is 20k lines of registry URLs and is not written by anyone.
// Licence texts of others are kept word for word.
const SKIP = [/^package-lock\.json$/, /^THIRD_PARTY_NOTICES\.md$/, /ThirdPartyNotices\.txt$/];

const rules = [
    {
        name: 'a person referred to in the third person',
        // The tell of a note written ABOUT someone rather than for the reader.
        // A pronoun on its own is enough: a comment explaining code has no
        // unnamed third party in it.
        re: /\bhis\b|\bhe (asked|said|says|called|looked|wanted|reported|noticed|found|complained|likes|prefers)\b/i,
        why: 'Say the reason, not who gave it: "the card jiggles under the parts arriving" rather than naming whoever noticed.',
    },
    {
        name: 'private feedback quoted verbatim',
        re: /\((?:his|her|their|the maintainer's) "/i,
        why: 'A quotation from a private conversation. Keep the observation, drop the quotation marks.',
    },
    {
        name: "someone's own machine, library or window",
        // `their` is deliberately NOT here: "a learner's data never leaves their
        // machine" is the app's central promise and appears in a dozen files.
        // The fault is a measurement attributed to a particular person.
        re: /\b(?:his|her|the maintainer's) (?:own )?(?:library|window|screen|phone|machine|laptop|desktop)\b/i,
        why: 'Say the measurement ("measured at 1500px"), not whose screen it was measured on.',
    },
    {
        name: 'the maintainer named outside the places that are about him',
        re: /Valerii|valerazsd@/i,
        // The copyright line, the security contact, the signature table, the
        // package author and the trademark notice are all the point. Anywhere
        // else it is a note.
        allow: [/^README\.md$/, /^LICENSE$/, /^CLA\.md$/,
            /^CODE_OF_CONDUCT\.md$/, /^TRADEMARKS\.md$/, /^package\.json$/, /^\.github\//],
        why: 'A design note signed with a name reads as private correspondence.',
    },
    {
        name: 'a document hedging about its own standing',
        re: /not (?:yet )?(?:been )?reviewed by (?:a )?(?:lawyer|counsel|solicitor|attorney)|treat (?:the text below|this) as a (?:working|rough) draft|\bworking draft\b|before the first external contribution/i,
        why: 'Decide the question and publish what was decided; a document that hedges about itself undermines the thing it is for. The open question belongs where the work is planned.',
    },
    {
        name: 'a path on this machine',
        // A macOS home directory, unless the name in it is a PLACEHOLDER: a
        // gate asserting where a launch agent is written has to say
        // `/Users/x/Library/…`, and an example path is the opposite of a leak.
        re: /[A-Z]:[\\/]Users[\\/]|\/Users\/(?!(?:x|you|user|username|me|name|example|someone)\/)[a-z][\w.-]*\//i,
        why: 'An absolute path from the machine it was written on. Use a relative path or an example.',
    },
    {
        name: 'a script that falls back to a model server on this machine',
        // The shape, not the topic: an environment variable that, when unset,
        // falls back to an OpenAI-style loopback endpoint. On anyone else's
        // machine the script either reaches nothing or reaches a server the
        // reader did not choose to spend on. A tool that calls a model names
        // its endpoint or refuses to start. A loopback URL as a documented
        // EXAMPLE (a comment, a placeholder, a preset the learner picks) is not
        // this shape and does not match.
        re: /process\.env\.\w+\s*(?:\|\||\?\?)=?\s*['"`]https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/v1\b/i,
        why: 'Require the variable and exit with a message naming it; never default a model call to a server on the machine the script was written on.',
    },
    {
        name: 'a public document being matey at the reader',
        // Only in prose meant for strangers, and only phrasings that add
        // nothing to the sentence they are in: an offer reads as complete
        // without a pat on the arm, and a document that reassures reads as one
        // that is unsure. Exact phrases, no register-guessing — the point is to
        // keep a known tic out, not to police tone.
        re: /no hard feelings|no worries|don'?t worry|we'?d love to|feel free to|happy to help|thanks for reading|hope you enjoy/i,
        files: /\.(md|ya?ml)$/,
        // `CoreIdea.md` quotes this register BACK at the reader — it takes
        // apart what habit-forming apps say — which is the opposite of the
        // fault, and those lines are in quotation marks.
        allow: [/^docs\/CoreIdea\.md$/],
        why: 'Cut it: the sentence says the same thing without it, and a public document that reassures reads as one that is unsure.',
    },
    {
        name: 'a public document talking the project down',
        // Strangers read these files, and so do the assistants they ask which
        // app to use; a phrase that sizes the project down or restates a fact
        // more weakly is what both carry away. A limit the reader needs in
        // order to act stays, said once and plainly in its own section. The
        // English interface text is scanned through its locale keys.
        re: /\bsingle[- ]maintainer\b|\bone[- ]person project\b|\bside[- ]project\b|\bhobby[- ]project\b|\brough[- ]edges\b|\bwork[- ]in[- ]progress\b|\btest[- ]version\b|\btestversie\b|\bnot yet (?:a )?registration\b|\bat your own risk\b|\bhang tight\b|\bdoes not pretend to\b/i,
        files: /\.(md|ya?ml)$|^\.github\/CODEOWNERS$|^src\/locales\/en\.json$/,
        why: 'Say what the project does and keep the fact: "filed under number X" stands without "not yet a registration", and support terms stand without describing who maintains it.',
    },
    {
        name: 'a promise framed as the learner forgetting',
        // What the app promises is that a learner remembers what they learn
        // ("makes sure you remember what you learn"), never that it rescues what
        // they are losing. The science of forgetting curves stays: the match
        // is a sentence telling the reader THEY will forget. The welcome
        // screen holds the same line in welcome-copy-gates.mjs.
        re: /\b(?:start(?:ing|ed)|beginning|about|likely) to forget\b|\bbefore (?:you|they) (?:would )?forget\b|\b(?:you|they)(?: are|['’]re) forgetting\b|\bwhat (?:you|they)(?: have|['’]ve)? forgot/i,
        files: /\.(md|ya?ml)$|^src\/locales\/en\.json$|^server\/ai\.js$/,
        // Prose is hard-wrapped, so "starting\nto forget" must match too.
        acrossLines: true,
        // Release notes are history and quote what a release said.
        allow: [/^CHANGELOG\.md$/],
        why: 'Say it plainly and positively: "makes sure you remember what you learn". No memory metaphor either ("keeps", "sticks").',
    },
    {
        name: 'unfinished work left marked in the source',
        re: /\b(?:TODO|FIXME|HACK)\b(?!\.md)/,
        allow: [/^\.github\//],
        why: 'Either do it, or write what the code does instead of what it does not.',
    },
    {
        name: "a private instruction file cited as the reason",
        // `CLAUDE.md` and `.claude/` are gitignored, so a published file that
        // cites one sends the reader to something that does not exist in the
        // repository they cloned — and names the assistant while doing it.
        // Deliberately narrow: it matches a DOCUMENT being cited, not the
        // directory being named. `.dockerignore` and `dep-gates.mjs` have to
        // write `.claude/` to exclude it, and that is not a citation.
        re: /\b(?:CLAUDE|AGENTS)\.md\b|\.claude\/docs\//i,
        why: 'Move the reasoning into the sentence, or into a file that ships. A reader who cannot open the source cannot check the claim.',
    },
    {
        name: 'a change note written into the prose',
        // "X used to be Y", "(fixed 2026-09-17)", "was the bug" — a phrasing
        // about a former state turns a specification into a changelog, and it
        // ages next to the claim it sits beside. State what is true now, with
        // the reason: the counterfactual ("a slideshow would show nothing
        // moving") carries the same why and does not go stale.
        re: /\bused to (?:be|have|live|sit|carry|serve|count|call|read|draw|work|run|make|go|say|cost|take)\b|\bstated (?:plainly|honestly)\b|\b(?:fixed|found|re-checked) 20\d\d-\d\d\b|\bwas a live regression\b|\bthe day it was found\b|\balready happened once\b|\bwas the bug\b|\bexpensive to find\b/i,
        // Two places where the match is the point: the GPL's own text, and the
        // `consumed_at` migration comment in `database.js`, which documents the
        // legacy shape the migration exists to rewrite.
        allow: [/^LICENSE$/, /^server\/database\.js$/],
        why: 'State what is true now. A sentence about a former state reads as a changelog entry, and it ages next to the claim it sits beside.',
    },
    {
        name: 'a stock phrase vouching for the text',
        // Filler that tells the reader the text is candid or thorough instead
        // of letting the content show it. Exact phrasings only.
        re: /\bas (?:it|they) really (?:is|are)\b|\bsays so (?:when|where|whenever|wherever|while|if|once|before|after)\b/i,
        why: 'Cut the phrase and say the thing itself: what the picture shows, where the cut is.',
    },
];

if (localTerms.length) {
    rules.push({
        name: 'a term this checkout lists',
        re: new RegExp(localTerms.map((t) => `(?:${t})`).join('|'), 'i'),
        why: 'It is on the list in `.git/info/publication-terms`.',
    });
}

let failed = 0, scanned = 0, checks = 0;
const findings = [];

for (const file of tracked) {
    if (BINARY.test(file) || SKIP.some(re => re.test(file))) continue;
    let text;
    try {
        if (statSync(join(repoRoot, file)).size > 2_000_000) continue;
        text = readFileSync(join(repoRoot, file), 'utf8');
    } catch { continue; }           // a file listed but not checked out
    if (text.includes('\0')) continue;                              // binary after all
    scanned++;
    const lines = text.split(/\r?\n/);
    for (const rule of rules) {
        if (rule.files && !rule.files.test(file)) continue;
        if (rule.allow?.some(re => re.test(file))) continue;
        checks++;
        // A file of patterns necessarily contains its own patterns, so it is
        // not scanned. Its prose is written to pass them regardless.
        if (file === 'tools/publication-gates.mjs') continue;
        lines.forEach((line, i) => {
            if (rule.re.test(line)) findings.push({ file, line: i + 1, rule, text: line.trim() });
            // A phrase wrapped onto the next line: the pair is read as one,
            // unless the next line holds the whole match itself (it is reported there).
            else if (rule.acrossLines && i + 1 < lines.length && !rule.re.test(lines[i + 1])
                && rule.re.test(`${line} ${lines[i + 1].trim()}`)) {
                findings.push({ file, line: i + 1, rule, text: `${line.trim()} ${lines[i + 1].trim()}` });
            }
        });
    }
}

const byRule = new Map();
for (const f of findings) byRule.set(f.rule.name, [...(byRule.get(f.rule.name) ?? []), f]);

for (const rule of rules) {
    const hits = byRule.get(rule.name) ?? [];
    if (!hits.length) { console.log(`  ok    ${rule.name}`); continue; }
    failed++;
    console.log(`  FAIL  ${rule.name} — ${hits.length} in ${new Set(hits.map(h => h.file)).size} file(s)`);
    console.log(`        ${rule.why}`);
    for (const h of hits.slice(0, 12)) {
        console.log(`        ${h.file}:${h.line}  ${h.text.slice(0, 96)}`);
    }
    if (hits.length > 12) console.log(`        …and ${hits.length - 12} more`);
}

console.log(`\n${rules.length - failed} passed, ${failed} failed  ` +
    `(${checks} checks over ${scanned} tracked text files)`);
process.exit(failed === 0 ? 0 : 1);
