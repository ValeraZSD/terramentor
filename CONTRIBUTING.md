# Contributing

Thanks for looking. Read this before writing code; it will save you work.

## Licence and the CLA, up front

The project is **AGPL-3.0-or-later** (`LICENSE`). Contributions are accepted under a
**Contributor Licence Agreement** (`CLA.md`), which asks you to grant the maintainer the right
to also license your contribution under other terms.

**Why a CLA.** The engine stays AGPL and local. The CLA keeps the option of licensing the
shared code under other terms for optional components built on it. Adding a CLA now costs
nothing; retrofitting one after real contributions exist means tracking down every past
contributor, and projects have been stuck for years on exactly that. If you object to a CLA on principle (a reasonable
position), say so in the issue and we can discuss keeping your change in a separate,
AGPL-only module. (Add-ons will need no CLA at all once the add-on system in
`docs/ADDONS.md` is built.)

Sign through the CLA Assistant bot's one-click link on your first PR; the signature sticks to
your GitHub account for every pull request after.

Every commit must also carry a `Signed-off-by:` line certifying the
[Developer Certificate of Origin](https://developercertificate.org/), `git commit -s`.

**Do not paste AGPL-incompatible code into this repo**, and if you used an AI assistant to write
a non-trivial chunk, say so in the PR. It is allowed; provenance matters for a copyleft
project, and it is easier to say now than to reconstruct later.

## Reporting something without writing code

This is a real contribution and the issue tracker is set up for it. You do not need to be able
to read the code to file a report that saves someone an afternoon.

The easiest route is inside the app: **Settings → Library & about → About → Report a problem**. It fills
in the version, the commit, how the app was installed and which model is configured: the facts
that make a report actionable and that nobody can look up. It asks the same questions the GitHub
form does, shows you exactly what it collected, and opens the right form filled in. It sends
nothing itself. You can also just tell the assistant what went wrong: it asks what it needs and
prepares the same report for you to check.

There are three forms, and the second is the one most worth knowing about:

- **Something is broken**: a button that does nothing, a page that looks wrong, an error.
- **The AI got something wrong**: a lesson, question, visual or grade that is factually wrong.
  Every generated item passes the checks in `server/feedQuality.js` before it is shown, so
  something wrong that reached a learner is by definition something those checks miss. That is
  a gate to be written, and the report is valuable with no fix attached. Include the model:
  a 4B and a 30B are not the same product.
- **An idea or request**: read `ROADMAP.md`'s "Not doing" list first; it is short and specific.

Questions ("is it meant to do this?") belong in Discussions rather than the tracker, and a
security problem goes to the private email address in [the security policy](.github/SECURITY.md), never the tracker.

Once an issue is answered or the change it asked for has shipped, it gets the `waiting-for-reply`
label while we wait to hear how it works for you. Any comment or other change to the issue takes
the label off. Seven days after the label went on with no activity, the issue closes as done;
comment on it at any time, closed or not, and we reopen it.

## Before you build something

**Open an issue first for anything non-trivial.** This project has strong opinions that are not
obvious from the code, and a PR that fights one of them gets rejected no matter how well it is
written. The opinions live in:

- [docs/CoreIdea.md](docs/CoreIdea.md): the philosophy. Seven design principles. Read at least these.
- `docs/ARCHITECTURE.md`: the engineering conventions, and the *reasons* behind them.
- `ROADMAP.md`: where the project is going, and what it will deliberately never do.

Things that will be declined regardless of quality:

- **Gamification.** No streaks, no badges, no leaderboards, no "don't break your chain". This is
  a mastery engine for adults who chose to be here; the whole point is that the feedback is
  honest rather than motivating.
- **Telemetry, analytics, crash reporting.** The no-telemetry claim in [docs/SECURITY.md](docs/SECURITY.md) is
  verifiable and must stay that way, and that file lists every connection the app makes: a new
  one is added there in the same pull request. The update check shows the shape a request to
  this project has to take: it is a **button**, plus an **automatic check that ships off**,
  it sends the version and nothing about you (the only other header is the ETag GitHub
  returned last time, held in memory), and it is named in [docs/SECURITY.md](docs/SECURITY.md) with a procedure for
  catching it lying. An unconditional ping, an install identifier, or anything counted per user
  is still declined.
- **A required cloud service** for any core loop.
- **Anything that makes the app lie about mastery**: inflating an estimate, hiding a failure,
  softening a wrong answer into a right one.

## Setup

```bash
npm ci
npm run dev
```

Three dependencies ship native code (`better-sqlite3`, `@napi-rs/canvas` and the
`sqlite-vec` extension), each with a prebuilt binary for your platform, so `npm ci` needs no
compiler. `.npmrc` turns package install scripts off: no dependency here needs one.
`better-sqlite3` ships binaries for Linux (glibc and musl), macOS and Windows, each
on x64 and arm64. On any other platform, compile it once after `npm ci` with
`npm run build-release --prefix node_modules/better-sqlite3`, which needs a C++
toolchain for node-gyp: build-essential and python3 on Linux, the Xcode command
line tools on macOS, Visual Studio Build Tools on Windows. The other
two come only as per-platform packages and have no source build: without
`sqlite-vec` the app runs with semantic search off (keyword search still works),
but `@napi-rs/canvas` draws the app's icons, so the server does not start on a
platform it publishes no binary for.

Vite on 5173, Express on 3001. A new library opens on the welcome screen; connect a model there
(any OpenAI-compatible endpoint, such as OpenRouter, OpenAI, llama.cpp or LM Studio, or Ollama),
or press *Set up later*. `npm test` needs no model. One hard requirement: when the model is
unreachable the app degrades to less, never to a broken screen, so saved courses, lessons,
questions and flashcards still open.

For a production-shaped run: `npm run standalone` (builds, then serves the SPA and API from a
single origin on 3001).

### Several branches at once

Each branch can have its own checkout, a git worktree, with its own dev servers:

```bash
git fetch origin
git worktree add --no-track -b my-fix ../terramentor-my-fix origin/main
cd ../terramentor-my-fix
npm run setup:worktree    # own ports, a scratch library, npm ci
npm run dev               # prints its own ports; the page is on VITE_PORT
```

`setup:worktree` writes the worktree's `.env`: a `PORT` and `VITE_PORT` derived from the
folder's path and checked free, and a `DATA_DIR` inside the worktree, so a dev server started
there never opens your everyday library. Vite's `/api` proxy follows `PORT`, and `npm run dev`
stops both halves if the server cannot start, so a page never ends up talking to some other
checkout's server. A `.env` you wrote yourself is left alone; `--refresh` picks new ports and
keeps whatever you added below the generated lines. Untracked files you want in every worktree
(your own notes, editor settings) go in a `.worktreeinclude` in the main checkout, one path per
line, a file or a folder; a `.env` or `.certs` there is never copied.

## Before you open a PR

```bash
npm test                            # every guard suite; prints the live per-suite counts
npm run check                       # types: the frontend, then the server
node --check server/app.js          # and each server file you touched
node -e "import('./server/app.js').then(() => process.exit(0))"   # the server links
npm run build                       # the app builds
node tools/docs-shots.mjs           # the README's pictures still show the app (after the build)
```

These six are what CI runs on your pull request, on Node 24 on Linux and on Windows (the
pictures on Windows only; [Pictures in the docs](#pictures-in-the-docs) says why). The Linux
leg also packages the desktop zip and holds it to its size budget
(`node tools/build-desktop.mjs --skip-build`, then
`node tools/perf-budget-gates.mjs --package release/*.zip`). The budgets for size and speed are
`tools/perf-budgets.json`; `npm test` runs the rest of them. A change that needs more raises the
budget in that file, with the reason in its commit message.
Nothing in it calls a model or the network: each suite drives the real modules against a
scratch database or a stub, so it runs the same way on your machine as on
a runner. If you write a guard that reads a file and compares it to something built, compare
the CONTENT and normalise `\r\n` first: `.gitattributes` checks text out with CRLF on
Windows, so a byte comparison goes red on a Windows checkout while CI stays green.
`npm run test:quick` skips the four jsdom harnesses and the four browser suites if you want the fast half.

`npm test` runs the suites side by side, as many at once as the machine has cores: on your own
machine at most 16, and at idle priority so the desktop stays usable. The browser suites take turns.
`perf-budget-gates` runs first and alone because its timings are a budget, then `dep-gates`
alone because it reads every file under `tools/` while other suites write there, and
`provenance-gates` alone because its request counts are only stable on a quiet machine. `npm test -- --jobs 4` (or `GATES_JOBS=4`) sets the number;
`--jobs 1` runs them one after another in name order, as before. Each suite's output is printed
whole when it ends, a failing one's under its `FAIL` line, and the run ends with the ten slowest
suites. A suite that runs past its time limit is stopped together with every process it started.
CI splits the suites over several runners per platform with `--shard`. The shards are `axe`
(axe-gates alone), `browser-scroll`, `browser-layout` and `browser-other` (the other browser
suites), and `rest-1` and `rest-2` (everything else); `browser` and `rest` name those groups
together. `npm test -- --shard rest --list` prints what a shard runs. `npm test -- security dns-pinning`
runs only `tools/security-gates.mjs` and `tools/dns-pinning-gates.mjs`; a name that matches no
suite is refused.
A suite therefore must not take a fixed port, a fixed temp folder or a fixed file in the repo
that another suite also uses: take a free port (`listen(0)`) and an `mkdtemp` folder.
Under `npm test` each suite gets a temp folder of its own (`TMP`, `TEMP` and `TMPDIR`), so its
`tmpdir()` folders and the temp files of any browser it starts land there; the folder is removed
when the suite ends, and links in it are removed as links, never followed.

The suite asks a little more of Node than the app does: the app runs on the `engines` floor in
`package.json` (24, which `ts-fsrs` requires), while `jsdom`, which only the tests load,
declares 24.15 and later. Use a current 24 and `npm ci` will not warn; `.nvmrc` names the exact
version the desktop packages ship.

Six tools work on your own library rather than a fixture, so `npm test` does not run them
(the list is in the header of `tools/run-gates.mjs`). Run the ones that cover what you
touched. Two of them also call a model (`feed-regen` the one configured in the app,
`quiz-audit` the endpoint named in its `AI_*` variables), and four can write to the
library, so stop the server before any of those and read the tool's header first:

```bash
node tools/leaf-invariant.mjs       # tree and progress counts, recounted independently (read-only)
node tools/feed-audit.mjs           # scores cached feed content against the quality rules (read-only)
node tools/feed-regen.mjs           # rebuilds chosen topics' cached lessons (model; writes)
node tools/quiz-audit.mjs           # re-checks saved questions, --repair rewrites them (model; writes with --repair)
node tools/fsrs-optimize.mjs        # fits FSRS parameters to your reviews (writes with --write)
node tools/anki-refresh-text.mjs    # refreshes imported card text in place (writes with --write)
```

Frontend changes also want the advisory linters. They report findings for a human to judge
rather than passing or failing, which is why CI does not gate on them:

```bash
node tools/contrast-audit.mjs       # WCAG AA/AAA, light + dark
node tools/style-lint.mjs           # hardcoded colours, accent misuse
node tools/settings-vocabulary-lint.mjs  # Settings rows: casing, disclosures
node tools/a11y-lint.mjs            # keyboard + screen reader
```

`node tools/creation-boat.mjs` sails the boat of the creation screen through whole runs and
measures it in every frame. Run it after a change to `src/components/creation/islands/`; it
passes or fails, and is not part of `npm test`.

Two accessibility checks gate inside `npm test`. `axe-gates.mjs` runs axe-core in a browser
over the screens [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) lists (not every screen; on CI
it runs only on Windows). It needs Edge or Chrome: without one it skips and `npm test`
still passes locally, showing `skip` instead of a count on the `tools/axe-gates.mjs` row; run
`node tools/axe-gates.mjs` to see why. `a11y-lint-gates.mjs` runs oxlint's jsx-a11y rules over `src/`. Each
has an allowlist that may only go down. On the same screens `axe-gates.mjs` also measures the layout
(`tools/lib/layoutFaults.mjs`): a button that stops short of its column, a wrapped row with no shared
edge or an icon off its middle fails it, and nothing is allowed. What NVDA itself says is recorded by the **Screen
reader** workflow on a Windows runner ([docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md)).

The `tools/*-gates.mjs` scripts are the safety net. A new `*-gates.mjs` file is picked up by
`npm test` automatically, so what goes into one is a choice, below.

### Which tests stay

A fix starts with a check that fails on the code before it. That check is the fix's proof:
the command and what it printed go in the pull request. Whether it also stays in `npm test` is
a second question, and it stays only when both hold:

1. It catches a realistic regression that the types, `node --check` and the existing suites miss.
2. It guards an area where a bug costs the learner: their library (data loss, backups, imports,
   migrations), their grades (what proves a topic, how an answer is recorded and graded), their
   schedule (FSRS, the review queue, the learner's day), their safety (for example origin and
   outbound checks, sign-in, secrets, file paths, the settings writer, CSP, the code runner, a
   model call left running on their AI key), their access (for example a keyboard or
   screen-reader user can no longer do a task, text loses its contrast, motion ignores the
   reduced-motion setting) or their updates. Or the bug would break a screen most learners use
   every day, or change what a push to this repository publishes.

A rule checked across every file (no server file reads a response without a size limit, every
dialog keeps its buttons outside the scroll) still has to clear both, and counts as one check:
one assertion per rule that names the files breaking it. A rule of taste belongs in the
advisory linters (`tools/style-lint.mjs`, `tools/settings-vocabulary-lint.mjs`), not in `npm test`.

Leave out the wording, class names and layout of one component pinned as source text, what a
type already guarantees, a check that something removed stays removed (a retired screen, file
or setting), a second check of what a suite already covers, and a browser for logic that needs
none (test the module itself). Add to an existing suite before starting a file.

"Tests kept: none" is a normal answer. A fix in one of the areas above keeps its check, in an
existing suite where one fits, unless the types or a suite that stays already catch its bug. A
pull request that removes a check names the suite that still fails when that bug comes back, or
says the check is dropped for good.

**The suites do not grow by themselves.** The **Test growth** job in CI counts the lines a pull
request adds to and removes from the gate suites and their fixtures. A pull request
that adds no net lines passes, unless it raises the ceiling. One that adds some needs all three:

- a line in its description that names a suite it changes (or, for a fixture, the suite that reads it) and the bug the test catches:
  `Test growth: tools/srs-gates.mjs catches a card rated twice after Undo (#123)`. After adding the
  line, re-run the failed jobs or push a commit;
- at most 150 net lines. For more, take lines out in the same pull request: checks that only read
  one component's source as text go first, never a check of behaviour, safety, data or grades;
- room under the ceiling in `tools/test-growth.json`. The ceiling only goes down.

A revert that brings back more than 150 lines is merged by the maintainer.

### Type-checked server files

The server is plain JavaScript that TypeScript checks: `npm run check` runs
`node tools/check-server-types.mjs` after the frontend's check. **A new file in `server/` is checked
from its first line.** Where TypeScript cannot work out a type, write it in a JSDoc comment; the
file stays `.js`:

```js
/** @param {string} key @param {number | null} [limit] */
function read(key, limit) { /* … */ }

/** @type {Map<string, number>} */
const seen = new Map();

const row = /** @type {{ id: number, title: string } | undefined} */ (stmt.get(id));
```

A database row has no type of its own, so say its shape where it is read, as in the last line.
Express types a route's `req` and `res` by itself. A type two files share is a `@typedef` in one
and `/** @import { Name } from './file.js' */` in the other.

The older files still to be typed are in `tools/unchecked-server-files.txt`, which leaves out their
errors. To finish one, take its line off, run the check and add the types it asks for.
`node tools/check-server-types.mjs --tidy` takes off every file that has no error left.

### Pictures in the docs

Each picture in the README is listed in `docs/screenshots/manifest.json` beside the screen it
shows and the interface text on that screen. CI opens each of those screens in a headless
browser, on an invented course (`tools/docs-fixture.mjs`), and compares the text. A pull
request that changes a pictured screen fails the step **README pictures match the app**, which
names the labels that appeared, went or moved. Then either:

- **re-shoot the picture**: `node tools/docs-shots.mjs --library <data folder>` takes it from a
  copy of a library you choose and records its screen in the same run. The folder needs a
  `docs-shots.json` naming the course and topics to show; the header of `tools/docs-shots.mjs`
  describes it. Nothing in the folder is written.
- **or, when the picture still tells the truth** (the change is out of frame, or too small to
  see), record the screen as it is: `node tools/docs-shots.mjs --accept <picture>`.

Either way the manifest changes in the same pull request as the screen. `npm test` also runs
`tools/docs-gates.mjs`, which needs no browser: it fails when a label in a picture, or a step of
a path such as **Settings → Library & about → About** anywhere in the docs, is not in
`src/locales/en.json`.

CI runs the pictures on Windows because the app draws in the system font, and the screens on
record were read in Edge on Windows. Elsewhere the check allows for small shifts in where a
line falls, but a near miss can still show; the Windows run is the one that counts.

## House style

- **Match the surrounding code.**
- **A comment says why, in a line or two.** Write down the constraint a shape satisfies, the trap
  a simpler version falls into, or the reason a value is what it is, in the present tense. A
  comment that explains what a line does is noise. History belongs in the commit message, not
  the code: what an earlier version did, dates, PR numbers, and numbers measured once that drift.
- **Colour comes from the theme.** Use the `accent` Tailwind colour; it is driven by a CSS
  variable and is per-project, where a fixed palette colour would ignore the learner's choice.
- **Input capability is not a width breakpoint.** Use the `can-hover:` / `touch:` variants and
  the helpers in `src/utils/platform.ts`. A phone held sideways clears `sm:`.
- **Interface text is `t("…")`, and its locale entries go in through `tools/i18n-put.mjs`.**
  The key is the English sentence ([docs/I18N.md](docs/I18N.md#how-it-works-for-people-changing-the-app)).
  Add or change entries in `src/locales/*.json` with `node tools/i18n-put.mjs <patch.json>`,
  never by pasting lines into the files: each file is kept sorted (`tools/locale-format-gates.mjs`
  fails otherwise), so two pull requests adding different sentences change different lines.
  `node tools/i18n-put.mjs --settle` puts a hand-edited file back in order. Once
  `npm run setup:worktree` or `node tools/locale-merge.mjs --register` has registered it, a git
  merge of these files goes key by key and conflicts only on a key both sides changed; without
  it git merges them line by line.
- **Dates are `YYYY-MM-DD`, parsed as UTC midnight**, and date maths stays in UTC; the reason
  is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#4-data-model).
- **A route goes in its area's file in `server/routes/`**, registered as `app.get(...)` on the
  file's `routeTable` and inside one of its exported blocks. A new area is a new file plus an
  import and a `mount(...)` line in `createApp` (`server/app.js`), placed where its order
  matters: Express answers in registration order, so a static path must come before a
  `:param` that matches it. `tools/route-table-gates.mjs` catches a file that is never
  mounted, a route above the password check, and a route an earlier one answers first.
- **Commits**: short subject (≤70 chars), imperative, one logical change. Split bundled work by
  file, never by editing files to shape a commit.

## What is genuinely wanted

- **Search providers.** The smallest useful contribution: a few lines of JSON, and a one-line
  pull request to add a built-in. Adding one to your own copy needs nothing; for a pull request
  that changes only a manifest, you may skip the CLA by saying so in it (`CLA.md`, "Add a search
  provider"). See `docs/SEARCH_PROVIDERS.md`.
- **Language support.** Adding a language to `server/language.js` (closer patterns, refusal
  patterns in `server/paper.js`) is contained, high-value, and verifiable with
  `tools/language-gates.mjs`. A native speaker's eye is the scarce input.
- **Breaking the quality gates.** If you can produce feed content that is wrong and passes
  `server/feedQuality.js`, that is a valuable bug report even without a fix.
- **Packaging**: making the desktop app easier to install. A simpler install helps every new
  user.

## Releasing

How a nightly and a stable release are cut: [docs/RELEASING.md](docs/RELEASING.md).
