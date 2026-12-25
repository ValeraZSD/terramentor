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
security problem goes to the private email address in `SECURITY.md`, never the tracker.

Once an issue is answered or the change it asked for has shipped, it gets the `waiting-for-reply`
label while we wait to hear how it works for you. Any comment or other change to the issue takes
the label off. Seven days after the label went on with no activity, the issue closes as done;
comment on it at any time, closed or not, and we reopen it.

## Before you build something

**Open an issue first for anything non-trivial.** This project has strong opinions that are not
obvious from the code, and a PR that fights one of them gets rejected no matter how well it is
written. The opinions live in:

- `CoreIdea.md`: the philosophy. Seven design principles. Read at least these.
- `docs/ARCHITECTURE.md`: the engineering conventions, and the *reasons* behind them.
- `ROADMAP.md`: where the project is going, and what it will deliberately never do.

Things that will be declined regardless of quality:

- **Gamification.** No streaks, no badges, no leaderboards, no "don't break your chain". This is
  a mastery engine for adults who chose to be here; the whole point is that the feedback is
  honest rather than motivating.
- **Telemetry, analytics, crash reporting.** The no-telemetry claim in `SECURITY.md` is
  verifiable and must stay that way, and that file lists every connection the app makes: a new
  one is added there in the same pull request. The update check shows the shape a request to
  this project has to take: it is a **button**, plus an **automatic check that ships off**,
  it sends the version and nothing about you (the only other header is the ETag GitHub
  returned last time, held in memory), and it is named in `SECURITY.md` with a procedure for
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
`sqlite-vec` extension), and `npm ci` takes a prebuilt binary for your platform.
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
node tools/a11y-lint.mjs            # keyboard + screen reader
```

Two accessibility checks gate inside `npm test`. `axe-gates.mjs` runs axe-core in a browser
over the screens [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md) lists (not every screen; on CI
it runs only on Windows). It needs Edge or Chrome: without one it skips and `npm test`
still passes locally, showing `skip` instead of a count on the `tools/axe-gates.mjs` row; run
`node tools/axe-gates.mjs` to see why. `a11y-lint-gates.mjs` runs oxlint's jsx-a11y rules over `src/`. Each
has an allowlist that may only go down. What NVDA itself says is recorded by the **Screen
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
advisory linters (`tools/style-lint.mjs`), not in `npm test`.

Leave out the wording, class names and layout of one component pinned as source text, what a
type already guarantees, a check that something removed stays removed (a retired screen, file
or setting), a second check of what a suite already covers, and a browser for logic that needs
none (test the module itself). Add to an existing suite before starting a file.

"Tests kept: none" is a normal answer. A fix in one of the areas above keeps its check, in an
existing suite where one fits, unless the types or a suite that stays already catch its bug. A
pull request that removes a check names the suite that still fails when that bug comes back, or
says the check is dropped for good. The **Test growth** job in CI says when a pull request grows
the gate suites by more than 150 net lines (added minus removed) or adds a gate file.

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

## Releasing (maintainer)

Three channels, and no infrastructure beyond what GitHub gives you:

- **`main`** is green at all times; CI runs the full guard suite on every push and pull
  request, on Node 24. This is the contributor channel.
- **Nightly** is `main` published as a GitHub prerelease named `X.Y.Z-nightly.YYYYMMDD.N` by
  `.github/workflows/nightly.yml`. Every hour, and each time the guard suite passes on `main`,
  it checks two things: `main` has commits the last nightly lacks, and that nightly is at least
  six hours old. When both hold, it publishes.
  X.Y.Z is the next minor after the newest stable tag, or `package.json`'s version when that is
  further ahead, or the minor after `package.json`'s once that release has its own
  `release/X.Y` branch and no tag yet (step 4). The image is tagged `nightly`, never `latest`, and only installs set to the
  Nightly update channel are offered it. A commit whose nightly failed is not retried every
  hour; the next commit is. Run the workflow by hand with **nightly** to skip the six-hour wait
  or to retry a failed commit; `node tools/release.mjs plan` prints what the next scheduled run
  would do. GitHub turns a public repository's schedules off after 60 days without activity,
  so after a quiet spell, re-enable the workflow in the Actions tab.
- **Stable** is what the README tells a stranger to install, and what the in-app update check
  offers by default.

To cut a stable release:

1. Pick the number by one rule: if the release adds a capability or migrates the database it
   is a **minor**, and if it is fixes only it is a **patch**. Nothing derives this for you, so
   the argument to have is about the database, not about the digit.
2. Add the `CHANGELOG.md` section by hand: the heading, then the bold headline, one sentence on
   a line of its own, then three to eight `- ` highlights, each one short line (140 characters
   at most) naming a change someone deciding whether to try the release would look for, then
   **one line** naming everything else. If the release migrates the database, end that line
   with **Database:** and say whether the change can be undone. That is what tells someone
   whether it is safe to update. The headline comes first because an installed app titles the
   release with the first bold text of its notes. `tools/version-gates.mjs` fails a section
   from 1.6.0 on that is not shaped so.
3. Bump `version` in `package.json` to match, in the same pull request as the changelog line.
   CI **fails a release that disagrees with it**, because an app that reports one version while
   the update check compares another leaves every install believing it is permanently out of
   date.
4. Once that pull request is merged, let a nightly build it (the next automatic one, or run
   **Nightly** by hand with **nightly**) and try that build. On Windows,
   `tools/windows-sandbox-check.ps1 -Tag <the nightly's tag>` tries its zip the way someone
   who has never run Terramentor would ([docs/DESKTOP.md](docs/DESKTOP.md#how-it-is-built)).
   Write down the tag of the nightly you tried: that build, and nothing merged after it, is
   the release. Give it its own branch at once, at that nightly's commit:

   ```sh
   git push origin <the nightly's commit>:refs/heads/release/X.Y
   ```

   From the next nightly on, `main`'s nightlies are numbered for the release after this one,
   so an install on Nightly is never offered this older build as an update. `main` keeps
   merging from here on; nothing waits for the cut. The stable release goes out **at least
   three days after this nightly was published**: the people on Nightly meet the build first,
   and what they report is fixed before stable installs get it. A fix lands on `main` first
   (step 5), so the people on Nightly run it too before the stable release ships it, and the
   build the stable run makes is tried before its Approve (step 7). Steps 5 and 6 happen
   inside those days, so the wait costs nothing when the release needs its review anyway, and
   a nightly that is already three days old when you name it does not wait at all. A patch
   release built from `release/X.Y` after X.Y.0 (X.Y.1 and on) does not wait: that branch
   holds the tried build and cherry-picked fixes only, and a security fix reaches stable
   installs at once. A "patch" built from `main` waits like any other release, since it would
   carry everything `main` gained since.
5. If trying it, or anyone on Nightly, finds a bug **this release brought in** (something the
   last stable did not have), fix it on `main` first, in an ordinary pull request. Then bring
   the fix to the release's branch in a pull request against it:

   ```sh
   git switch -c release-X.Y-fix origin/release/X.Y
   git cherry-pick -x <the fix's commit on main>
   ```

   Nothing else joins: a new feature, or a fix for something the last stable already did,
   waits for the next release on `main`. Never merge `main` into the branch: the stable run
   refuses a branch that holds `main`'s own commits after the nightly, since they were never
   tried. **Gates** runs on every push to `release/X.Y` as it does on `main`. A
   `CHANGELOG.md` change goes to `main` and is cherry-picked the same way.
6. Review the release as a whole. Every pull request was reviewed on its own; this step reads
   everything the release adds since the last stable release together, because two changes
   that are each safe can open a door together, and a change merged just before the cut has
   spent no time in a nightly. `node tools/release-review.mjs pack --to <the commit to
   release>` lays it out: the commits, every changed file under the area it is read in (who
   may call what and what may leave the machine, the updater and install, the library, the
   release pipeline, dependencies, the rest), the added lines to read first (a process
   started, HTML put into the page, a new route, an outbound call, SQL built from a template,
   a secret read) and the dependency changes. Give each area its own reviewer, people or
   models, check every finding against the code, and fix what is real on `main` first, then
   bring each fix to `release/X.Y` in its own pull request, as in step 5. Read the fixes too, then
   `node tools/release-review.mjs record --version X.Y.Z --to <the branch's head>` starts
   `.github/release-reviews/X.Y.Z.md`: say what was read, how, and what was fixed, and set
   `open: none`. The review starts at the stable release just below this one by version, even
   when that release was cut on its own branch. The record is **the release's last pull
   request**, squash-merged against `release/X.Y`, and it changes the record alone. A problem
   left unfixed goes to a private security advisory, never into the record, which is public.
   The stable run refuses a release with no record, a record that starts anywhere but the last
   stable release, one with a finding still open, and any commit after the reviewed one that
   changes anything but the record, a merge included; it names each such commit and its
   files. `node tools/release-review.mjs check --version X.Y.Z --at <commit>` gives the same
   answer before you start it.
7. Run **Nightly** by hand with **stable**, and the tag from step 4 in **nightly**. It
   releases that nightly's commit, or the head of `release/X.Y` when that branch exists (the
   branch has to contain the nightly), never `main`'s head and never whichever nightly is
   newest. It rebuilds that commit, because the version is part of the build, and the run's
   summary lists every commit the branch adds after the nightly. When `package.json` there is
   not newer than the latest stable tag, or `CHANGELOG.md` there has no section for it, or the
   release review of step 6 does not cover it, or the nightly is not yet three days old (for a
   minor or major release), it refuses and names the step that is missing, or the time it can go.
   It also refuses when the release pipeline itself (`.github/workflows/release.yml`,
   `tools/release.mjs`, `tools/lib/releaseChannel.mjs`, `tools/lib/releaseReview.mjs`)
   changed on `main` after the commit it would build, because
   the workflow from `main` would run the older script: cherry-pick that change onto
   `release/X.Y`, then run it again. The
   other scripts the workflow runs (the smoke tests, the desktop build) come from the commit
   being built; the summary names any that differ from `main`'s, so a step that fails on how
   it calls one points at the change to cherry-pick. When
   the branch carries fixes, the build waiting for your Approve has not been tried yet: take
   the Windows zip from that run's artifacts and try it with
   `tools/windows-sandbox-check.ps1 -Zip <the zip>` before you press Approve.
8. The docs follow the tag; they do not hold the cut. Once the release is out, re-shoot the
   stills from current `main` (`node tools/docs-shots.mjs --library <dir>`, about two minutes)
   and the README clip, and read `README.md` and `docs/` against the app this release ships.
   The checks have kept the labels and the pictured screens honest on every pull request; the
   reading is for what they cannot see: a claim about behaviour, a number, a picture that is
   true but shows less than it could. Fix wrong text and re-shoot stale media in one pull
   request to `main`. The pass includes [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md): its
   known gaps and every row of its WCAG 2.2 report read against the release, a fixed gap taken
   out, a new one written in, and its date moved.

A **patch** for a release that is out (1.2.1 after 1.2.0) goes the same way: the fix on `main`
first, then cherry-picked onto `release/1.2` with the `package.json` bump and its
`CHANGELOG.md` section, and **Nightly** run with **stable** naming the nightly the branch was
started from. A release whose branch does not exist yet starts it at the 1.2.0 tag's commit.

`.github/workflows/release.yml` then runs the gates (or, when the **Gates** workflow already
passed on a push of exactly that commit, says so and does not run them a second time), builds
the container image natively for amd64 and arm64, starts each one, publishes it to GHCR, and opens the GitHub Release with that changelog section as its body. Beside
the zips it attaches `SHA256SUMS` and `manifest.json`: for each platform, the zip's URL, size
and SHA-256, which is what an updater checks a download against. `manifest.json.sig` signs the
manifest with the channel's Ed25519 key, and the zips get a build provenance attestation. The
signing job runs in a GitHub environment that holds the key: `release-nightly` signs on its
own, `release-stable` has a required reviewer, so **a stable release waits, fully built, until
the maintainer presses Approve** on the run. The release is created as a
draft and made public only once every attached file matches the one built, and the image tags
that move (`latest`, the minor and major lines, or `nightly`) move last. The image's exact-version tag
is pushed before the approval, so rejecting a stable run leaves that one image tag behind
(nothing moves `latest`, and no install is offered it). The attestation is made by the `attest`
job after the release is public; if that job fails, the release stays installable (installs
check the signature, not the attestation): use **Re-run failed jobs** on that run, which reuses
its built zips, then check one with `gh attestation verify <zip> -R ValeraZSD/terramentor`.

**The signing keys.** Each environment's secret `RELEASE_SIGNING_KEY` is an Ed25519 private key
as a PKCS#8 PEM; its public half (the JWK `x`, base64url) is listed for that channel in
`RELEASE_KEYS` in `desktop/updateCore.js`, and `node tools/release.mjs sign` refuses a key that
is not. Both real environments accept deployments from `main` and `v*` tags only;
`release-dry-run`, used by pull requests, holds no secret. To replace a key: add the new public
key to `RELEASE_KEYS` and release that while still signing with the old key, so every install
learns it; then put the new private key in the environment's secret and drop the old entry in a
later release. An install that never took a release listing the new key cannot take one signed
by it with one click.

Pushing a tag by hand (`git tag v1.2.0 && git push origin v1.2.0`) still releases exactly that
commit, for the day the commit to ship is not a nightly's. It names no nightly, so it skips the
three-day wait of step 4 (the release review of step 6 still applies): keep it for the day the
Nightly workflow itself cannot run. Every release path refuses a commit
that is not on `main` or, for a stable release, on that version's own `release/X.Y`; a nightly
comes from `main` only. A hotfix tagged on an older line (1.2.1 after 1.3.0, on `release/1.2`)
is published but does not become Latest or move the `latest` image. A pull request that changes the release
workflows or the packaging runs all of `release.yml` and publishes nothing.

**A prerelease is how a release stays off the stable channel.** A nightly, or a tag with a
suffix (`v1.3.0-rc.1`), is flagged as a prerelease, which means GitHub's `/releases/latest`
skips it. That endpoint is what the Stable channel's check reads, so a prerelease is published
and installable without being *offered* to a stable install, and it does not move the `latest`
image tag either. The Nightly channel offers nightlies and stable releases only: a release
candidate sorts above every nightly of its version, so an install that took one would never be
offered those nightlies.

**Version numbers.** Semver. A **minor** bump may migrate the database, a **patch** never does,
and the `CHANGELOG.md` entry says which. 1.0.0 is the first public release, and what it settles is
the shape of the things a learner's data lives in: the library and its forward-only migrations,
the export format, Anki import and export, the environment variable names and the compose file.
Breaking one of those costs a major. The HTTP API the frontend talks to is internal and is not
part of that promise.

Nothing below 1.0.0 was ever tagged. `CHANGELOG.md` keeps those versions under **Before 1.0**
as a record of what the program could do, in the order it learned to do it — history, not
something to regenerate.
