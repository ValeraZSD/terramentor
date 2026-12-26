# Releasing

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
   who has never run Terramentor would ([docs/DESKTOP.md](DESKTOP.md#how-it-is-built)).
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
   request to `main`. The pass includes [docs/ACCESSIBILITY.md](ACCESSIBILITY.md): its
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
