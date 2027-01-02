# Technical Documentation

A subsystem-by-subsystem reference for Terramentor.

This document is organised around **what each module owns and the invariants it
maintains**, not around an exhaustive list of every constant and parameter. An
exhaustive enumeration is the part that changes weekly, and a wrong reference
is worse than no reference. Constants are named here so you can find them;
their current values live in the code.

For the shape of the system and the reasoning behind it, read
[docs/ARCHITECTURE.md](ARCHITECTURE.md) first.

---

## 1. Stack

| Layer | Choice | Why it matters |
|---|---|---|
| Frontend | React 19 + TypeScript, Vite, Tailwind, Zustand, react-router, @dnd-kit | URL-driven navigation; see §9 |
| Backend | Node + Express | One process; SSE for anything streaming |
| Database | SQLite via `better-sqlite3` | **Synchronous**: no pool, no interleaving, no read/write races |
| Vectors | `sqlite-vec` (`vec0` virtual tables) | Optional; absence degrades, never breaks |
| AI | Ollama, or any OpenAI-compatible endpoint | Optional throughout |
| Search | Wikipedia, DuckDuckGo, GitHub, SearXNG, and any hosted engine you key; Wikimedia Commons for photos and word recordings | See SECURITY.md for the full outbound list |

Run: `npm run dev` (Vite 5173 + Express 3001) · `npm run standalone` (build +
single-origin serve from Express; `standalone:watch` rebuilds on change) ·
`npm run desktop` / `npm run build:desktop` (the desktop window and its zips,
docs/DESKTOP.md). The run shapes and the environment variables that choose where
data lives (`DB_PATH`, `VAULT_ROOT`, `DATA_DIR`) are in ARCHITECTURE §3; every
variable the server reads is listed in `.env.example`.

---

## 2. Database

Single file `terramentor.db`, WAL mode, `foreign_keys = ON`. Where it lives is decided by
`server/paths.js`: the per-user app-data folder for the desktop app, `/data` in Docker,
`server/` in a checkout.
Schema and migrations live in `server/database.js`.

A start copies the library (`VACUUM INTO <db>.pre-<label>.bak`) before it may change the schema:
when the version changed, or when the migration code or the schema differs from what the last
finished start recorded in `settings` (`schema_code`, a hash of `database.js` and the modules it
imports; `schema_fingerprint`, a hash of `sqlite_master` without the sqlite-vec tables). Both are
written with `app_version` after the last migration (`server/schemaGuard.js`). A same-version copy is
named `pre-<version>-build-<code>` and only the newest is kept, beside the three newest copies taken
before a new version. A copy that cannot be made stops the start before any migration, with a
translated message naming the copy and the override `MIGRATE_WITHOUT_BACKUP=1`. The version whose
start last changed the schema is recorded too (`schema_version`); an older version stops before it
writes anything, with a message naming both. Two starts go on all the same: of a version the newer
one left the schema of unchanged, and of the one an update that did not start went back to
(`TERRAMENTOR_WENT_BACK_FROM`, set by the desktop launcher). A column that cannot
be added for any reason other than "duplicate column", and a table rebuild or rename that fails, stop
the start too, except inside the portable-uuid migrations, whose own blocks log the failure and roll
back. Each schema step that runs (a
column added, a table rebuilt or renamed) is written to `schema_ledger` with the version that ran it;
a library from before the ledger lists only the steps run since. `tools/schema-backup-gates.mjs` boots
each case on a scratch library.

Credentials are not in it. Provider keys, a ChatGPT sign-in's tokens, the password hash and session
secret, the bearer key and the search engines' keys are in `terramentor.secrets.json` beside it
(`SECRETS_PATH` moves it), read and written only by `server/secrets.js`. The library keeps the half
of a credential that is not secret: the origin a key was saved for (`ai_openai_api_key_origin`,
`ai_connections.key_origin`) and, per connection, a random `secret_ref` naming its entry in the
file. A key is sent only when the file's copy of its origin agrees with the library's, so a library
moved or restored without its file reports `keyMissing` per connection instead of sending anything.
A library that still holds credentials (written by 1.2.0 or earlier) is emptied of them on its next
start, before the pre-upgrade snapshot, and then compacted (`VACUUM`) so no deleted copy survives
in its free pages. A move that does not finish leaves them in the library, read from there for that
run, with every change refused until a start moves them; that start's snapshot is scrubbed of them
(`scrubLibraryCopy`). Which copy wins is decided by
`secrets_moved_at`, set once this build has opened the library: with it, a credential found in the
library was written by an older build after a downgrade and wins; without it (a restored older
backup), the file's copy of a library-wide credential wins and a ChatGPT row takes the file's newer
sign-in for the same account. `tools/secrets-gates.mjs` proves all of it in a second process.

### 2.1 Tables

| Table | Holds |
|---|---|
| `projects` | A course. Colour, icon, schedule window, study days, `baseline_schedule`, `status` (`active`/`completed`/`archived`), `content_language`, `learning_language` (the language a course teaches, derived, never typed), `search_words` + `search_words_by` + `search_words_tries` (what its search links put before a topic's title; written by a model or the learner), `kind` (`curriculum`/`deck`), `version` (the course's edition, free text), `summary`, `insights`, `made_from` (a short course's source as JSON: kind, address or file name (and the chat attachment's id, for a file from the assistant's chat), the chapters picked and the topics the assistant showed, so Retry writes the same course; never the source's text; NULL for every other course), `look_back_skipped_at` (the last "Not now" on its look back offer, §5.1). |
| `nodes` | The curriculum tree (`parent_id` recursive). `title`, `description` (public Overview), `notes` (private), `status`, `is_note`, `role` (`topic`, or `pagination` for a deck's "Stage N" slices), scheduling dates, `estimated_weight`, `completed_at`, `chat_draft`. |
| `resources` | Links attached to a node. |
| `settings` | Global key/value. Every tunable lives here. |
| `chat_conversations` | The assistant's conversations: a title (the first question's first line), the topic it began on (`ON DELETE SET NULL`, a label only), `updated_at` for the list's order. |
| `chat_messages` | The assistant's messages, by `conversation_id`. Persists reasoning traces, the turn's lookups (`actions`), what its setting changes replaced (`settings_before`) and, on a learner's message, the model it was sent to (`asked_with`), whether the model declined it (`declined`: shown, never sent with a later turn) and the text in it they did not type (`untyped`: a JSON list of pasted, dropped or app-written spans; `[]` all typed, NULL unknown and counted as not typed). `node_id`/`project_id` are only set on rows from before conversations, until the migration files them. |
| `chat_messages_fts`, `chat_search_stale` | Searching the conversations (`server/chatSearch.js`): an FTS5 index of each message's words as the learner reads them (no app markers, no chart specs, a card's two sides), and the queue of messages written or edited since it was last brought up to date. Triggers queue a write and take an edited or deleted message's old words out at once; a search indexes what is queued, at most 2,000 messages, and a background pass after start-up indexes an older library in batches. |
| `documents`, `document_chunks`, `documents_fts` | The Vault. FTS5 external-content index with sync triggers. |
| `vec_chunks` | sqlite-vec KNN over chunks. Lazily created; rowid = chunk id; **not a real FK**. |
| `node_embeddings`, `vec_nodes` | Topic vectors + their freshness sidecar. See §7. |
| `quizzes`, `quiz_attempts` | Saved assessments and results. |
| `question_log` | One row per question asked, behind the feed and the mastery check: never-asked first, then least recently asked. |
| `answer_attempts` | One row per submitted answer set, keyed `(surface, attempt_id)`: the client makes one id per presentation and resends it on a retry, so a replay gets the stored outcome and writes nothing (`recordOnce`, `server/mastery.js`). |
| `flashcards` | FSRS-7 state (`stability`, `stability_fast`, `fsrs_difficulty`, `state`, `lapses`, `learning_steps`; a NULL `stability_fast` beside a `stability` marks a card last scheduled by FSRS-6, seeded on read), kept in step with the live `next_review` (the due date), `last_interval` and `difficulty` (the 0–5 "higher = harder" value the UI shows); `ease_factor` is the SM-2 history a pre-FSRS card is migrated from. Card content beyond front/back: `extra`, `extra_front`, `media` (files in `media_files`), `generated_by`, `say` (speech marks: per line, the words a voice reads aloud, their language and how many voices; JSON, NULL = the rules decide, `server/speechMarks.js`). |
| `review_log` | One row per review: rating, elapsed/scheduled days, state before, stability and difficulty before and after, `source` (`app` or `anki`), Anki's revlog id. Written by the flashcard update endpoint, removed on undo, imported with a deck. Input to `server/fsrsOptimizer.js`. |
| `node_mastery`, `mastery_evidence` | BKT state and the evidence behind it, plus transfer provenance. |
| `mastery_claims` | An outside agent's claim that the learner answered its question on a topic right or wrong (`source` `mcp`, `server/claims.js`). Kept apart from `mastery_evidence`, so nothing that reads evidence counts a claim: a right claim moves nothing, a wrong one may lower `mastery_score` once per `evidence_mark` (the newest `mastery_evidence` id on the topic when it arrived, so it lowers again only after the app records an answer of its own there, or after a rebuild from the app's own evidence has undone the lowering) and never below a seed that still stands; the gate keeps each lowering in its own estimate (§4.2) even after a rebuild. While nothing of the app's own has moved a lowered estimate, fading recall judges the topic on its score from before the claims (`server/fading.js`, §4.3). `mastery_before`/`mastery_after` say what it did. |
| `feed_items` | The teaching cache: `plan` / `lesson` / `question` / `practice` rows per node. UNIQUE on `(node_id, kind, seq)`. |
| `lesson_ratings` | Whether a lesson text was explained well (`server/lessonRatings.js`): `good`, `not_good`, or NULL once taken back, one row per text of `lessons`, with the model that wrote it and the time. A part written again starts with none; the old text's rating stays, its `lesson_id` NULL once that text is gone. No evidence, in no course file; synced between the learner's own copies. |
| `pre_questions`, `explain_backs` | Answers that are never evidence (`server/lessonPrompts.js`): the one tap question a topic with an unspent head start asks before its first part (recorded once per topic: refs and whether each matched its key), and the learner's own account of a lesson part with the model's verdict and reason. A weak or unclear account may be questioned back up to three times: each marking is its own row, never rewritten, with the one `question` it asked and the `follow_ups` before it (`[{ question, answer, dont_know }]`, `answer` NULL when the learner said they did not know). Nothing that reads evidence reads them. |
| `paper_attempts` | Worked-by-hand submissions and their grades. |
| `widget_builds` | Compiled sandboxed widgets, cached by spec hash. |
| `search_providers` | Declarative outbound-search manifests. |
| `study_time` | Time actually spent studying, counted by the page's study clock (`src/utils/studyTime.ts`, `src/hooks/useStudyClock.ts`): milliseconds per topic, per UTC hour, per activity (`reading`, `questions`, `cards`, `checks`, `paper`). Written by `POST /api/study-time` (`server/studyTime.js`), once per flush id (`study_time_flushes`); goes with its topic. Read by the topic panel, the project dashboard, the day's ledger and the finished-project screen. |
| `activity_log` | What the app DID: model calls, background jobs, projects created or deleted. Metadata only, with no titles, prompts or model output. Ring buffer, no FKs. See §12.1. |
| `media_files` | Content-addressed store for a card's or a question's images and audio. Type sniffed by magic bytes. |
| `visual_builds` | Specialist-authored `animation`/`p5` specs, cached by brief hash + contract version (`widget_builds` is the widget half). |
| `visual_build_failures` | A widget/animation/p5 build the MODEL failed, keyed by the same hash and by model, so an unasked build is not re-run on every render (`server/visualBuilds.js`). An endpoint outage records nothing. |
| `region_names`, `region_name_failures` | The atlas's region names, keyed on the topics each region started with, and the per-model failures behind a retry. |
| `placement_probes` | The placement probe's questions and what the learner answered. |

### 2.2 Conventions that are load-bearing

**Dual identity.** `projects`, `nodes`, `resources` and `flashcards` carry an integer
`AUTOINCREMENT` PK *and* a `uuid TEXT UNIQUE`. The integer stays the internal key
for every FK, join and URL; the uuid is for boundaries only (why:
[ARCHITECTURE §4](ARCHITECTURE.md#4-data-model)).
A per-table `AFTER INSERT` trigger fills any NULL uuid, so every insert path is
covered without editing call sites. **Never make uuid a FK or a join key.**

A question has no row of its own (a topic's bank is one JSON array in
`quizzes.questions`), so its `uuid` lives inside the JSON. Two triggers on
`quizzes` stamp every question the topic owns that lacks one, on insert and on
every rewrite, leaving ghost copies of other topics' questions (§4.3) alone. Because
that uuid is a question's only identity, the ask-record (`question_log`) stores it
beside the position and the draw reads it, so a bank the answer check has
rewritten keeps its memory. Import honours a file's question and card uuids; export
writes them. Guard: `node tools/item-identity-gates.mjs`.

**Change list (only while sync is on).** `server/syncChanges.js` records which
rows of the travelling tables (`TRAVELLING_TABLES` in `server/syncTables.js`:
content, history, study time and library settings; never model set-up) changed:
one line per row and column group (`CHANGE_GROUPS`), with the master's number the
row had when the edit began and the time of the latest edit. A new row is one
`new` line, written when its uuid is set; a row removed for good, by a delete or a
cascade, leaves a dated `gone` line. Plain-SQL triggers do the recording, so every
write path and an older build that opens the library record too. With sync off
there is no table and no trigger. Writes inside `quietly()` and the start-up
migrations (the triggers are lifted for them) record nothing; a trigger found
missing at a start is made again and its table marked for a compare. A column
that holds another row's id with no foreign key behind it is declared in
`LOOSE_POINTERS`, so a handed-over uuid reaches the rows that point at it; a
REPLACE on a travelling table is refused by the guard, since its delete fires no
trigger. `enableSync()` is the switch; connecting a computer under Settings →
Account & sync turns it on, both there and in the library on the server. Guard:
`node tools/sync-change-gates.mjs`.

**Rows on the wire (protocol 1).** `server/syncWire.js` turns a row of a
travelling table into `{ t, k, v }` and back: `t` the table, `k` its uuid (a
setting's key), `v` every column `WIRE` declares. No row number travels. Pointers,
in a column or inside JSON and text (a course's planned dates keyed by topic, a
lesson part's sources, evidence metadata, attempt subjects, flag refs), become the
uuid of the row they name, and back into this library's number on arrival; a
place mark (`from`/`through`, `evidence_mark`) names the newest row at or before
it. Pointers at the lesson stream's cache (`feed_items`) are left out and counted.
Columns that are this computer's own state (declared `local`) stay home.
Chats, assistant edits and item reports are not in protocol 1 (`LATER_TABLES`);
a number naming one of them (a course's `made_from.attachment`) stays home too.
A whole library goes parents first (`WIRE_TABLES` order, topics by depth; a
course's JSON that names topics follows at the end for every course, empty or
not, `LATE_COLUMNS`), read at most 2,000 rows or 16 MB at a time. On arrival
`readRow` checks each row column by column and refuses it with `unknown_table`,
`unknown_column`, `bad_value`, `parent_missing` or `too_far_ahead` and, mostly,
the column; `applyRows` writes the rest inside `quietly()`, so a sync's writes
leave no change-list line. A row that breaks a rule of the schema itself is
`bad_value` with SQLite's code and no column; a write that fails for the
library's own reasons (no room left) throws and rolls the batch back for the
caller to send again. `update_needed` answers a sender's protocol
(`checkProtocol`), never a row; `gone` and `over_plan` are kept in `REASONS` for
the steps that give them (the master's numbering, the plan limit). The
declaration's digest is recorded per protocol (`DECLARATION_DIGESTS`); a build
serves its protocol and the one before (`checkProtocol`). A map keyed by rows
goes in uuid order, so the same map reads the same from every copy.
Guard: `node tools/sync-wire-gates.mjs` (`--library <file>` also runs a read-only
copy of a real library through it inside a 256 MB heap).

**The master and the round (protocol 1).** `server/syncMaster.js` makes a library
the master (`enableMaster`): it numbers every change it accepts in `sync_log`
(number, change uuid, row, group, device, edit time) and keeps each row's newest
number in `sync_heads`. It answers three requests (`server/syncProtocol.js` has
the limits): `masterHello` refuses a protocol or declaration it cannot serve
(`update_needed`) and says whether the desktop's newest known pair (number and
change uuid) is missing from its log, which means it came back from a backup;
`masterPush` judges at most 500 lines in one transaction and answers each
`accepted`, `merged` (with the row as it now stands, and whether the desktop's
version gave way) or `refused` with a reason; `masterPull` serves the rows whose
newest number is past the desktop's, at most 500 rows a page, the page cut where
its rows' JSON text passes 2 MB, counted as `JSON.stringify` length
(UTF-16 code units, not bytes; one larger row goes alone), a row removed for
good as a gravestone. A push of several lines is held to the same 2 MB. A pushed row is written with the change triggers on and
the lines it leaves (its groups, and a gravestone for every row a delete for good
cascades to) become numbered changes in the pusher's name; a row equal to what
the master holds leaves no line, so a push sent twice gets no second number. The
site's own edits are numbered in the master's own name at the start of every
request. The rules, per row and column group, against the newest change by
another device since the line's base: the later edit wins by its time, a tie
keeps the master's, and an edit dated past the master's clock counts as made now;
the version that loses is kept in `sync_kept` on the side that gave it up (an
edit time alone is not kept, nor is a lesson rating). A delete for good beats an edit; only a row put
back under its uuid after it stands. A delete for good of a row the master never
held (a master back from a backup) is recorded all the same, so an older copy of
the row sent later stays out. A setting that stays on its computer is neither
written nor removed by a line. A row arriving under a deleted topic or
course is stored deleted with the mark that topic's Restore clears, a row deleted
here takes its live children along, a restored one brings back what it took, and
every row deleted along with a parent carries the mark of its nearest deleted
parent (a row put in the bin on its own keeps its own deletion), so two deletes
merged from two copies cannot leave a Restore that revives a card under a
deleted topic. A move that puts a topic under itself is refused. Settings travel
per key. Study time adds up per topic, hour, activity and device: a row whose
place another uuid holds on the master (measured there again after a backup came
back), or that would put a device other than the sender past an hour in one
hour, is stored under a device name derived from its uuid, so both stretches
count and the row sent again lands on itself; of two lengths of one row the
longer stands. (Left open: when a copy goes back to a shorter version of a row
it already held and measures on in the same hour, the row keeps its longer
length, not the sum, since nothing records where the two parted.)
`updated_at` of courses and topics is its own
group (`edited`), so a write that changes only it travels too; chats record theirs
the same way for the protocol that will carry them. One case is left to the
transport: a push whose answer was lost, sent again from a computer whose clock
is ahead, is judged at the second arrival's time, so an edit another computer
made between the two arrivals can give way to it.
A card's schedule is judged by its rating instead: only the scheduler's own
bounds are checked (never the card's history, which an honest copy that rated
offline would fail); when two copies rated one card apart, the schedule with the
later `last_reviewed` stands and both review rows stay; a change that is no
rating (a reset, an edit of the schedule) stands by its time; an undo puts an
older schedule back, so an undo arriving after another copy's rating removes its
own review row and leaves that schedule alone. (One case is left: an undo that
arrives late, against another copy's rating with an earlier `last_reviewed`,
leaves the undone rating's schedule standing.) `review_count` and `lapses` add up:
each copy remembers them as it last took the card from the master
(`sync_counts`) and its schedule line says how far each moved since (`add`); the
master remembers each copy's last schedule line per card, by the time the copy
sent it (which a fast clock does not move) and how far it had moved
(`sync_counted`), so a line sent twice counts once and a later line from the
same take counts only what moved since the earlier one (a line whose answer was
lost). A schedule that gave way to a rating is not kept in
`sync_kept`: its rating is in the history. After a restored master the compare
takes each card whole, so two ratings made apart just then count once. Card
evidence names the reviews it covered by uuid (`cardEvidence.js`), and a claim
marks the topic's newest evidence by its time (`claims.js`), since a row number
says when a row reached this library, not when it was made; an answer taken out
passes its claims' mark to the topic's answer before it by time (a trigger,
`mastery_evidence_mark_ad`), so the mark names the same row on every copy.
A topic's estimate (`node_mastery`, sync class `estimate`, named by its topic's
uuid) is the master's: answers (`mastery_evidence`) and claims
(`mastery_claims`) travel as rows, and the master folds each arriving one once,
in arrival order, with the app's own arithmetic (`server/syncMastery.js` over
`masteryFold.js`; no database import): a new answer is folded, a changed or
removed one replays its topic from its seed by answer time, a claim takes the
step `claims.js` takes from the estimate there and its row records that step
(later claims and head starts read it; a line sent again keeps it). An answer
counts whole questions, at most its total. Two copies apart can each flush card
ratings both hold into an observation: the first to arrive counts them, a later
one loses the reviews another observation of its topic names from its own
numbers (right as their ratings there say; ratings the master never got take
their share of what was right, rounded up; a card report lowers the numbers
without touching the list) and goes when nothing is left, and its copy takes the
master's row; every write of an observation is trimmed so, so a line sent again
lands on the same row. A claim marked on an answer removed there is marked on
its topic's newest answer at or before the claim. (Left open: reviews counted
by an observation later taken out are not given back to one trimmed of them.)
The estimate row follows
its topic's uuid when the topic is renamed (a trigger per `sameAs` table,
`<table>_uuid_au`). A copy sends only a head start, one line per kind
(`transfer`, `placement`); per kind the later by its own time stands, a
withdrawal against the edit's time, and none is written onto a topic measured
elsewhere. Any other change of a copy's estimate goes up as an empty line that
asks for the master's row; a score or counters sent are refused. A copy shows
its own estimate while it holds answers or claims the master has not folded
(the master's row waits in its inbox), then the master's.
`server/syncDevice.js` runs one desktop round (`syncRound`): hello, then its
lines in batches the master can write in order (tables parents first, topics by
depth, gravestones last), then the answers (an accepted line is cleared, a lost
or refused one is kept in `sync_kept` and the master's row taken; a line stays
for the next round when it is held (`update_needed`, `over_plan`), when the row
changed while the push waited, or when it is a new row's early part whose late
part, the course JSON naming topics, has not been accepted yet), then pull
pages into `sync_inbox`, then one quiet transaction applying them; a group with
a line still waiting keeps this copy's columns until the master has judged it,
and a gravestone for a row with such a line stays in the inbox until it has.
Gravestones are taken after every row that can be written, so a topic moved out
of a section leaves it before the section goes and keeps its cards, answers and
time. One that would take along a row changed here since the round's push (a
topic dragged into the section, an answer given there) stays in the inbox for
the next round, until the master has judged that change; a row the master
put off and says it does not have does not hold it, and is kept as a version.
A round cut short anywhere is safe to run again. After a restored master the
desktop forgets its numbers and sends its whole library (`queueWholeLibrary`,
also the first connection of a library only one computer holds). Statements are
prepared once per connection (`cached`). `server/syncDriver.js` starts the rounds, once
a computer is connected.
Guards: `node tools/sync-master-gates.mjs` (the rules one by one, faults,
hostile requests, and a short run of the simulator in `tools/lib/syncSim.mjs`:
two to four copies edit apart, sync in random order with faults, clocks hours
off and masters restored from backups, and must end identical, whole and with
nothing lost unseen; `--library <file>` also sends a read-only copy of a real
library through a master into an empty desktop and prints time and peak memory)
and `node tools/sync-sim.mjs`, the long run, nightly on new seeds
(`.github/workflows/sync-sim-nightly.yml`).

**Files (protocol 1).** `server/syncFiles.js` moves the stored files the
travelling rows name (`FILE_HOLDERS`: originals and a written answer's photo in
the vault store, card media and topic photos in the media store; chat
attachments wait with the chats) after the rows, by the SHA-256 of their bytes.
A desktop asks "which of these do you lack?" (`masterFiles`, at most 500 a
request), sends each lacking file in parts of at most 2 MB (`masterFilePut`)
and fetches the files its rows name and it lacks (`masterFileGet`); one file per
request. Parts collect in `parts/<hash>` beside the receiving store
(`server/blobStore.js`), so a cut transfer resumes from the bytes already there;
a part no transfer has added to for a week is dropped, on the master at each ask
and on a desktop at each file round.
A file is stored under its name only when its bytes hash to it, fit the store's
cap (100 MB for an original, 40 MB for card media, the app's own limits) and
are a kind that store holds, worked out from the bytes (`server/fileKinds.js`),
never from the row. The master holds and serves only files its own rows name.
A desktop keeps a mark per file (`sync_files`): `both`, so a settled library
asks nothing; or `local` with a reason, "on this computer only": `damaged` (its
bytes here do not hash to its name), `too_large`, `wrong_type`, or `over_plan`
(the site's plan has no room: asked again every round); or `refused` with a
reason, for bytes from the master this computer would not store. `local` and
`refused` files are looked at again on a whole recheck (`fileRound(..., { recheck: true })`,
which also asks the master again about every `both` file, in case its files
went back to an older backup than its rows, and fetches a file lost from this
disk); the app itself never runs one. The driver makes the first round of each day a recheck of the
`both` files alone (`recheckDue`, `recheck: 'settled'`), and starts one when a day
passed without a round: a master that went back to a backup
taken between a row and its file moved no number, so nothing else tells. A row can
also come before its file is up, and no news tells when it is: while a file is
waiting the driver tries again after 1, 5, 15 and 60 minutes, then every 6 hours,
from the start for each new one. A restored master clears the
`both` and `refused` marks. A part on the master already as long as its file
(a rename that failed) is judged and stored at the next ask. A row whose file has not arrived is counted as waiting
(`fileState`) and its route answers 404, which the card shows as its
placeholder. The routes serve a stored file under the type its bytes show, not
its row's: card media (`routes/media.js`) and a written answer's photo are
sniffed, and an original is served as its row's kind only when the bytes agree,
else as a download. A picture goes to the vision model (`mediaDescribe.js`)
only when its bytes are one, whatever its row says. A master asked for a file over
the cap answers `too_large` with its size and sends no bytes. The driver
(`server/syncDriver.js`) runs a file round only after its row round, never beside it,
so a master found restored clears its marks before any file is asked about. Guards:
`node tools/sync-files-gates.mjs` (`--library <file> --vault <folder>` sends a
real library's files, read in place, up to an empty master and prints time,
requests and peak memory); the simulator adds pictures and originals and checks
every named file is on every copy.

**Files of removed rows.** A removal for good frees its files where it is made
(`softDelete.js` `purge`). On the copies it reaches through sync, the
transaction that removes the rows also writes down each stored file that rows
named before it and none names after (`sync_unnamed`, `server/syncFreed.js`
`notingUnnamed`); an undone transaction writes nothing down. `freeUnnamed`
deletes them afterwards: on the master after the push, at the start and every
ten minutes; on a desktop at the end of a whole round, never after one cut
short, and when sync is turned off (a file that must wait then stays: the list
goes with sync). It never compares the store with the
database, so an empty or wrong library frees nothing. A file waits while any
row names it (`server/storedFiles.js` `FILE_ROWS`: rows in Recently deleted,
chat attachments and staged sources too), while an import or a grading that
stored it has not written its row (`put(..., { rowLater: true })`, one hour),
while a library saved before a replace names it (`savedLibraryReader`, which
reads those copies again only when one changed, a new file is asked about, or a minute
after one could not be read; a saved library that cannot be read holds every
file), and on a desktop while its inbox
or a kept version names it. One go lasts about 200 ms and the rest follows. The
master may free a file a desktop still marks `both`, so a row the master takes
clears the marks of the files it names and the next file round asks again.
After a removal the desktop asks for the account's storage at once and again
70 seconds later. Guard: `node tools/sync-freed-gates.mjs`; the simulator frees
as both sides do and checks no named file went with them.

**Leaf definition.** A leaf is a **non-note node with no non-note children**
(why notes do not count: [ARCHITECTURE §4](ARCHITECTURE.md#4-data-model)).
Two mirrors must agree: `LEAF_NODE` / `OPEN_LEAF` in `server/today.js` and `isLeafNode` /
`structuralChildren` in `src/utils/tree.ts`. Guard: `tools/leaf-invariant.mjs`.

**A leaf is not automatically work.** An Anki import slices a deck into "Stage N"
leaves by card order (`nodes.role = 'pagination'`, `server/nodeRole.js`); they
carry cards and are never taught, dated or counted as topics. Everything that
counts, plans, schedules, authors or serves work uses the *work* leaf, a leaf whose
role is `topic`: `WORK_LEAF` / `OPEN_WORK_LEAF` in `server/today.js`, `isWorkLeaf`
in `src/utils/tree.ts`. `LEAF_NODE` stays the structural test.

**Node status** is a plain TEXT column, validated in the API
(`VALID_NODE_STATUSES`), not by a CHECK constraint, because SQLite cannot ALTER a
CHECK, so a new enumerated value would force a table rebuild. New enumerated
values belong in an exported constant validated at the single write path.

**Dates** follow the UTC-midnight rule in [ARCHITECTURE §4](ARCHITECTURE.md#4-data-model);
the date helpers are in `src/utils/tree.ts`.

**Vector tables are not FK-reachable.** `vec_chunks` and `vec_nodes` are swept
explicitly on startup against their parent tables. `node_embeddings` *does*
cascade, which is precisely why `vec_nodes` must be swept against `nodes`
**directly**: a cascade deletes the very row a sidecar-driven sweep would have
needed.

**A document missed by its model is indexed later on its own.** One indexed while
no model answered is marked `embedding_status = 'unavailable'`, and one whose run
a restart cut short stays `pending`. The first embedding call that succeeds
afterwards (a topic sweep, a search, the Settings probe) queues them again
(`healDocuments` in `server/embeddings.js`): no timer, and no call made just to
find out.

### 2.3 The content model: three tiers, and no fourth

| Tier | Column / shape | Author | Exported |
|---|---|---|---|
| **Overview** | `nodes.description` | AI + user | Always |
| **Material** | child nodes with `is_note = 1` | Human / imported | Always |
| **My notes** | `nodes.notes` | User only, never AI | Opt-in (`includeNotes`, default off) |

The curriculum always ships; personal notes leave the device only on an explicit
opt-in. That is the contract for sharing a course. Do not add a fourth prose field.

---

## 3. Scheduling (`server/scheduling.js`)

Allocation is proportional to **leaf weight**, discounted by depth
(`DEPTH_DISCOUNT_FACTOR`, applied once per level) so a deeply-nested topic does not
out-weigh a shallow one purely by being subdivided. A user-set
`estimated_weight` overrides the computed weight.

Allocation is **phase-aware**: a top-level phase gets a contiguous slice of the
window, with a fallback path for a deadline too tight to fit them all.

Initial scheduling and recalibration **share one engine** (`allocatePhaseAware` +
`deriveParentDates` + `computeLeafWeight`). A course with a window stores no
topic dates: `layTopicDates` derives them whenever they are read (the TEMP view
`plan_nodes`, `server/topicDates.js`). A closed topic sits on the day it was
completed, in the learner's zone; one with no completion time (skipped,
imported) on the end date its row carries, else the day its row last changed.
Open topics are laid by the engine from today to the deadline, so a missed week
makes nothing overdue. Recalibrate and saving a window write no topic date;
saving or changing a window clears the dates an older build stored on open
topics.

**Pace is schedule-aware, not calendar-linear.** `expectedProgress` is the share,
counted in topics, of leaves whose end date in the derived plan is before today,
not elapsed days over total days (and not their depth-discounted weight, which
decides dates only). In a course with a window only closed topics can be dated
before today; whether the open work still fits is the pace verdict's question
(`server/paceModel.js`).
Actual progress is `projectProgress` from `server/progress.js`. With no leaf dated,
it falls back to the elapsed share of the window.

Notes never carry schedule dates; a startup repair strips any left by older runs.

**A project measured in cards** (`countsInCards` in `server/progress.js`: nothing
teaches it and it holds cards; client mirror `src/utils/projectShape.ts`) is
scheduled as a window only (`allocateCardWindow` dates no node). Its pace is cards
met against the share of the window's study days gone (`studyDayShare`), and where
each section falls on that line can be derived (`cardPlan`; no screen shows it at present). `removeSchedule`
is the one removal path: window, every node date and the baseline go, the study
week stays.

---

## 4. Mastery (`server/mastery.js`)

### 4.1 BKT

Standard Bayesian Knowledge Tracing. Transition (`p_T`) and slip (`p_S`) start from
`BKT_PARAMS` and are replaced by rates fitted to the learner's own history once
`server/bktOptimizer.js` accepts a fit (stored in the `bkt_params` setting; routes
`GET /api/mastery/model`, `POST /api/mastery/optimize`, `DELETE /api/mastery/params`;
Settings → Learning shows it). The **guess parameter is per question format** and is
never fitted: it is each format's `guess` in the answer-format registry
(`GUESS_BY_FORMAT` in `server/answerFormats.js`; `GUESS_BY_QUESTION_TYPE` in
`mastery.js` re-exports it). The values are quoted because they are the design, not
a tuning: true/false 0.5, multiple choice 0.25, code 0.02, and 0.05 for short answer,
fill-in, numeric, sequence and assemble. It is read from the stored row rather than from the client, because it
decides mastery, so it cannot be caller-supplied. Why it is per format:
[ARCHITECTURE §5](ARCHITECTURE.md#5-the-gate-how-a-topic-closes).

`updateMasteryFromAttempt(nodeId, score, total, evidenceType, metadata)` is the
**single write path** for all evidence. `VALID_EVIDENCE_TYPES` is validated here,
not per endpoint.

**A single answer starts from 0.0; an assessment starts from `BKT_PARAMS.p_L0`.**
`getNodeMastery` inserts a new row at 0.0, and the per-question path seeds from the
stored score — so an untouched topic answering one question at a time begins at 0.0
and climbs from there one answer at a time. An assessment of
`MIN_GATE_QUESTIONS` or more takes the batch path instead, and a topic never measured
here enters it at the nominal `BKT_PARAMS.p_L0` (or its seeded prior, whichever is higher).
A non-zero start otherwise comes only from a **seeded prior** (§4.4).

Known approximation, on the per-question path alone: the first `score` of `N` answers
is treated as correct, so a short mixed attempt is order-dependent. An assessment is
one observation and one transition (`bktBatchUpdate`), which is what took the ordering
out of it. The approximation feeds the displayed estimate and the decay timer; the
completion gate does not depend on it alone.

### 4.2 The gate

`checkMasteryEligibility(nodeId, threshold, checkPass)` passes when there is
evidence **and** either:

- **(a)** the gate's estimate (`gate_score`) ≥ `mastery_threshold`, **or**
- **(b)** an assessment of type `quiz` / `mastery_check` / `paper`, with at least
  `MIN_GATE_QUESTIONS` items, passed at ≥ `mastery_check_pass` raw accuracy.

Only those three types are **proving** evidence (`PROVING_EVIDENCE_TYPES`).
Every other type that runs BKT is practice, by exclusion (`flashcard` and `drill`
today; a new type is practice until it is listed as proving): a card is graded by
the learner's own press and a drill replays the same items. They move the BKT
estimate (`mastery_score`) and refresh the decay timer, but `gate_score` is the
node's proving evidence replayed from its seed, with each wrong agent claim's
lowering stepped in where it was made, capped at `mastery_score`. Practice rows
never enter it, and the cap lets them pull it lower. The replay uses the learner's
current fitted rates, as `rescoreNode` does, so after a refit it can differ from
what those answers gave at the time. A node with neither practice evidence nor a
lowering claim reads `mastery_score` unchanged. A rebuild of `mastery_score`
(`rescoreNode`) drops a claim's lowering from the stored score, but the gate's replay
keeps it (at the current fitted rates too, so a refit can raise or lower such a
topic's `gate_score`, never above `mastery_score`), so whether a topic passes does not depend on whether it was rebuilt or
ever met a card. When practice alone put the estimate over the line, the read says so
(`practice_lifted`) and the checkpoint card explains it. What a learner SEES is
`shown_score`: `gate_score` raised by practice up to `PRACTICE_CEILING` (0.6, the
ceiling a placement or transferred seed gets; just under the threshold when that is
lower), never above `mastery_score`. Four right cards read as 60%, not 0%, and still
never as a pass; the completion refusal quotes the same number. `placement` evidence is the
seed it wrote, so it proves nothing either.

**Clause (a) is suspended on any SEEDED node** (transferred §7.3 or placed
§4.4) until it has `MIN_GATE_QUESTIONS` proving answers of its own (`own_answers`;
card ratings, drills and the placement answer do not count).

A card-only topic (a deck section, a course topic with cards and no bank) is
therefore never completed by its ratings under `enforced`: it is skipped, or
proven by a check (`advisory` also offers "Mark done without the check", `off`
does not ask). Nothing is lost by that: a card topic's progress is cards met
(`server/progress.js`), so a deck reaches 100% and its finished screen with every
section still open.

Three other readers call a topic proven by its estimate, and all ask
`estimateProven` (clause (a) whole: `gate_score` over the bar and not borrowed;
clause (b) is not asked): the finished-project screen's "proven" count
(`server/completion.js`), mastery transfer's choice of twin (§7.3, applied inside
the neighbour search before its limit), and the Atlas bridge flag (whose pair puts
the proven side first). A topic held over the line only by its cards or a seed
neither counts as proven, lends a prior, nor marks a bridge as a head start waiting.

Modes (`mastery_gate_mode`): `off` never gates; `advisory` lets the
learner mark done anyway; `enforced` (default for a new library) blocks `completed` without proof. **Skip is
allowed in every mode.**

The check **draws** `mastery_check_size` questions (default `DEFAULT_CHECK_SIZE`,
clamped to `MIN_CHECK_SIZE`…`MAX_CHECK_SIZE`, all in `server/questionLog.js`) from every
quiz row the topic owns: never asked first, then least
recently asked, random within a tier, so a retry asks the rest of the bank. A stored
question whose key the grader cannot read (`hasUsableKey`, mirrored on the client) is
never served, so it is never marked wrong and never counted in a score. A completed
topic's check is a retake: no Skip, and it stays completed with its original date.

### 4.3 Decay

`decayedMastery(score, lastUpdated, decayDays)` holds a score fresh through a
grace window of `decayDays`, then applies an exponential forgetting curve with
`decayDays` as the half-life. Everything derives from the one configurable
setting. Mastery transfer (§7.3) reads it, so a twin's head start fades with it.
`getDecayingNodes` is the time-cutoff net for ghost questions (defined below).

A **ghost question** is what the interface calls a *recall question*: a saved
question from a topic the learner has answered well (an estimate above one half,
from answers of their own) and not been measured on for `decay_days`. It is served
as a Recall card in the feed (`getGhostQuestions` in `server/dailyPlan.js`). It is never
part of a mastery check.

Which question is asked is picked by difficulty, the same on every read
(`recallOrder` in `server/questionLog.js`), from the question log every surface
writes: the questions the learner has got right before, the largest share of
misses first; then those with no graded answer, the format with the lowest guess
floor first; then those only ever missed; ties within a tier go to the lower
guess floor, then the least recently asked. An answer to a copy of the question
saved in another topic's question set counts (matched by its uuid). The question
the topic's previous recall asked goes last. Only usable keys a verifier has
confirmed are candidates, and a recall answer is logged as `recall`.
In the feed they arrive as a review round: one question from each fading topic,
oldest first, at most `feed_recall_per_batch` and never more than the page,
drawn under one header (`review: true` on the card). A course's stream opens
with its round on the opening page of a visit only. On the home stream each
course's block (below) opens with that course's own round when the block first
appears, on whichever page that is; a block that carries on from an earlier
page starts none. A topic's own page carries none.

Which topics are fading is ONE predicate, `FADING_TOPIC` in `server/fading.js`,
read by `getDecayingNodes` and by Today's decaying list (`buildTodayData`), with
`fadingCutoff(decayDays)` giving the cutoff in `last_updated`'s own shape. Its bar
reads past agents' wrong claims (`mastery_claims`, `server/claims.js`) while they
alone hold the estimate down: while `mastery_score` still sits where the newest
lowering left it, the bar is the `mastery_before` of that lowering, walked back
through any earlier lowering it was stacked on. A claim alone therefore neither
takes a topic off the list nor brings one back sooner. Once an answer or a
rebuild of the app's own moves the estimate, the topic is judged on its score
again (an answer's update starts from the lowered estimate, like any update).
Asserted by `tools/mcp-gates.mjs`, which also checks that both lists agree.

Both lists read `RECALL_TOPIC`: a fading topic, or a SLIPPED one (`SLIPPED_TOPIC`,
same file). A topic slips when a look back (§5.1) or a course mock logged a wrong answer on it
(`question_log` surface `mock`, correct 0) on an earlier learner day than today
(`slipParams`: the start of `studyDay()`), so it comes back the next day the
learner studies, within `SLIP_MAX_DAYS` (28; an older miss is left to the fading
clock; course mocks logged before the look back existed count too, within the
same 28 days), with no right answer on it logged from one minute after that
miss; a right answer in the same sitting does not clear it.
`recallCutoffs(decayDays, now)` gives the three cutoffs. Slips from every course
in scope join the round, not only the next course's. Slipped topics come first in the
round, `recallOrder(nodeId, now)` asks the missed question itself first while
the topic slips by the same rule (earlier day, 28 days, no right answer on any
of its questions from a minute after) (unless it was the
last one the recall round asked on that topic), and their cards carry
`slipped: true`. A slip changes no status and no evidence: the miss is already a
`mock` practice row, and the topic leaves the round once it is answered right.
The topic panel's "fading" word still reads `FADING_TOPIC` alone.

### 4.4 Seeded priors (`applySeededPrior`)

Two features hand a topic an estimate the learner did not earn there: mastery
transfer (§7.3) and the placement probe (§4.5). They write their own columns
(`transferred_prior` / `placement_prior`, each with sources + timestamp) but
**`mastery_score` has exactly one author**, `applySeededPrior(nodeId, kind,
prior, sources)`:

- seeds combine with **MAX, never a sum**: two routes to "this looks familiar"
  are one belief described twice, not twice the evidence;
- withdrawing one seed falls back to the other rather than to zero;
- a node with `total_attempts > 0` is **never** re-seeded: measurement owns the
  estimate once it exists.

### 4.5 Placement probe (`server/placement.js`)

A short assessment taken **before** studying, so the feed does not teach from
zero what the learner already knows.

**Selection** is deterministic and model-free: leaves that are open and
unmeasured, apportioned across top-level phases (floor one each, then largest
remainder; when phases outnumber slots the phases are sampled evenly) and spread
*within* each phase. Capped at `MAX_PROBE_QUESTIONS`; a project with fewer
than `MIN_PROBE_CANDIDATES` is reported `too-small` as an answer, not an error. These
and the prior constants below are in `server/placement.js`.

**Propagation follows curriculum ORDER, not embedding similarity.** A course is
written easy-to-hard, so knowledge behaves roughly like a prefix of the leaf
sequence: *correct at k* implies everything at or before k, *wrong at k* implies
everything at or after k. So an unprobed topic is seeded when the **nearest probe
at or after it** was correct, and blocked when the **nearest probe at or before
it** was wrong; a conflict resolves to no seed. Similarity is deliberately not
used: inside one project it points at the successor as readily as the
prerequisite, which is why §7.3 is cross-project only.

**Propagation stops at the top-level section boundary.** The prefix model is a
claim about a *difficulty gradient*, and a section is the largest unit the engine
may assume one of: plenty of real projects are anthologies whose sections are
unrelated subjects sharing one container, and there an answer would vouch for a
different subject purely because it was asked later. So `next`/`prev` are
searched among the probes in the topic's own section only, and a section holding
no probe propagates nothing and is taught from zero, since a probe's handful of
questions cannot place a learner across every section of an anthology, and no
evidence about a subject is not evidence against it. The boundary is deliberately *not* gated on
inter-section similarity: similarity measures topical overlap, the prefix model
needs a difficulty gradient, and on real curricula the two are close to
anti-correlated: a well-ordered course covers *different* material in each
section, which is what the ordering is for. It would also make the one
model-free, assertable part of placement depend on whether an embedding model
answered.

**Priors** are `DIRECT_PRIOR` × (1 − the format's guess floor), times
`PROPAGATION_DISCOUNT` for an implied topic, clamped to `PLACEMENT_CEILING`
and dropped below `PLACEMENT_MIN_PRIOR`. A format guessable at or
above `MAX_GUESSABLE` seeds **nothing**. That is a rule, not an arithmetic
consequence, because at the current constants a correct true/false answer still
clears `PLACEMENT_MIN_PRIOR` after its discount and would otherwise buy a head start.

**Answers are graded server-side** and recorded as `placement` evidence, but do
**not** run a BKT update on top of the seed: the seed *is* that answer's
contribution, and stacking both would carry a topic near the threshold on one
question. The answer key never leaves the server with the question
(`publicProbeQuestion`); it arrives in the answer response. `discardProbe`
removes every seed (on a topic answered since, the seed goes and its answers
are replayed without it, under the learning rates in force at the time of the
discard, so the score is what they alone earn) and every evidence row, and
undoes the schedule change described in §4.6 while nothing in the project has
been closed.

Authoring uses `operation: 'authoring'` (its timeout is the `authoring` entry of
`TIMEOUTS` in `server/ai.js`) and treats a transport failure as
distinct from a bad question: it is not retried, and two consecutive ones stop
the run.

### 4.6 What a head start changes (`server/headStart.js`)

§4.4 is the half of a seed about proof: capped, suspending the BKT clause, never
closing a gate. This is the half about teaching. A topic has a **head start**
while it carries a seed (the larger of `transferred_prior` and
`placement_prior`) that the learner's own answers have not contradicted; once
they have answered there and the estimate sits below the seed, it has none.
Three readers act on it:

- **The lesson plan is a review.** `feedGen` plans it under a lower ceiling
  (`reviewParts` in `server/headStart.js`: `REVIEW_PARTS_STRONG` parts for a seed of
  at least `STRONG_HEAD_START`, which is a correct placement answer on the topic or
  a fresh proven twin; `REVIEW_PARTS` for an inferred one; never more than
  `feed_max_parts`) and tells the planner and the lesson
  writer it is a review. The ceiling is enforced as well as requested. The plan
  records what it was sized for (`meta.headStart`).
- **The mastery check comes first.** The chapter offers it above part 1
  ("Prove it now"), so a review's question bank is written straight after its
  first part instead of at the end of the stream, subject to the same
  `feed_prepare_check` switch. Once the bank exists the review is practised
  from it.
- **The schedule gives it less time.** `computeLeafWeight` multiplies a seeded
  leaf's weight by `1 − prior`, above the usual floor; a learner's own weight
  still wins. Finishing or discarding a placement re-lays the project's dates
  inside the same window, but only while nothing in it has been closed.

A plan is a cache, so a head start that arrives, leaves or is contradicted
after its topic was planned would otherwise change nothing. `planIsStale`
compares the plan's recorded ceiling with the current one and has the plan
rewritten, but only while no card of the topic has been consumed; a sequence
the learner has started keeps its length.

A seed is also not a memory: the fading predicate (`FADING_TOPIC`, §4.3, read by
`getDecayingNodes` and Today) only considers topics with answers of their own, since
a seeded 0.52 would otherwise produce a recall question about a topic that was
never taught.

Asserted by `tools/head-start-gates.mjs`, including the planner's prompt and
ceiling end to end against a stub model on loopback.

---

## 5. The learning feed

The home page. `server/feed.js` composes, `server/feedGen.js` generates ahead,
`server/feedQuality.js` gates.

### 5.1 Composition (`feed.js`)

`getFocusNodes()` picks what to teach: worst-pace project first, overdue oldest
first, then today's leaves; getting ahead only when nothing is due anywhere.
Capped per project and in total (`focusPerProject` / `focusTotal` in `FEED_DEFAULTS`,
overridable as the `feed_focus_per_project` and `feed_focus_total` settings).
A short course, and any project that holds cards and has no start-to-deadline window
(typically an imported deck), gets a **standing slot**: it is never scheduled, so a
deadline would turn "unread" into "overdue" by tomorrow, and sorting by urgency
would put it last for ever. So up to a third of the focus slots (at least one) are
reserved for standing projects and shared between them in turn.

`composeFeed({limit, excludeKeys, gate, nodeId, projectId})` is deterministic and
pages by exclude key. With no scope it is the whole library by urgency (`/`); with
`projectId` it is one course by the same urgency; with `nodeId` it is one topic or
section with the schedule ignored (`getFocusForNode`), because the learner chose
it. Card kinds: `lesson`, `question`, `flashcard`, `recall`, `checkpoint`,
`practice`, `notice`, `lookback`. The recall round opens the stream (above); after it the
interleave is roughly lesson → question → … with a flashcard every 3–4 items.

On the home stream the page is built one course block at a time: one course's
look back offer, its recall round, its window topics through their checkpoints
with its own due cards every 3–4 items, then the rest of its due cards and new
cards, and only then the next course. A block ends when the course's share of
today is used up, never inside a topic or a round. The client sends the courses
it already holds (`?courses=`, kept to the last 200) so the block it is in
carries on first; the page splits only between whole heads. The client groups
the list into blocks (`src/components/feed/courseBlocks.ts`) and draws each
under one pinned course header (`CourseBlock.tsx`), so no card repeats the
course name.

**The look back** (`server/lookBack.js`). On the opening page of a course's
stream (never a topic's, never a later page) one `lookback` card leads, above the
recall round. On the home stream at most one is served per visit: it opens, above
that course's round, the block of the first course that has an offer, on
whichever page that block first appears. `lookBackOffer(projectId, {now})` says what it
offers: `resume` while a look back is open (until it is put off, below);
`mock` when a real exam (`deadline_fixed = 1`, or `exam_on_screen` set) is 1 to
21 days away and no full mock was finished or offer put off in the last 7 days
(nothing on the exam's own day);
else `look_back` when 14 days have passed since the last look back, full mock
(a whole sitting, course draw or past paper; one past-paper question practised
alone is no mock) or "Not now" (or since the course's first answer), or a phase (a top-level node with
two or more work leaves, each completed or skipped, at least one completed) has
closed since then, at least 3 days after it; and in
every case only when `courseReadiness` finds 4 topics and 10 questions it can
mark alone. A deck, an archived course and a finished one get none. A look back is
a course draw (`drawCourseMock(…, {lookBack: true})`, `exam_papers.look_back = 1`)
of 10 questions with no clock: the topics practised longest ago take a question
each first. Its questions, like any course draw's, are laid out by
`spreadTopics` (`server/topicOrder.js`), in a random order. Three topics or more:
the fewest neighbours from one topic. Mostly two topics (the others fewer than
half the second one): up to three in a row, since strict turns would give the
next one away. A topic too large to keep apart: no run more than one longer than
the set needs, or three. The order is stored in `exam_paper_parts.position`, so
an open one keeps it. A look back's result has no range and no pass line; it
writes the same `mock` practice rows a mock does. "Not now" stamps `projects.look_back_skipped_at`.
A look back left open stops being offered as Continue once put off, once 14 days
old, or inside the mock window. Start on such a one finishes it when anything was
answered (the answers count), else drops it (`discardSitting`), and draws a fresh
one. Start on a deck, an inactive course or one without enough to mix is a 409.
A stream holding only the offer still gets the empty stream's notices (AI off, no
model, today's cards done), but never the two that say nothing is left ("That's
everything this course has ready right now" / "That's everything for now", and
"You're all caught up") beneath it.

Volume caps exist because unbounded queues destroy the format:
`dueReviewsPerDay`, `newCardsPerProjectPerDay` and `recallPerBatch` in `FEED_DEFAULTS`,
plus `NODE_QUESTIONS_PER_DAY`.

**Degradation is mandatory.** Without a model the feed serves node descriptions
and note-children as reading cards, saved quiz questions, flashcards and recalls.

The response also carries `transfers` and `placements` maps keyed by node id (§7.3,
§4.5), rather than copying the payload onto every card in a chapter.

### 5.2 Generation (`feedGen.js`)

Runs on **its own serial chain**, not the tasks FIFO, and yields to any
non-feed task before every model call. Writes into `feed_items`: a `plan` outline
row first, then lesson/question rows, then one paper exercise at `PRACTICE_SEQ`.

The outline sizes itself to the topic (`MIN_PARTS`…`MAX_PARTS`); each part is
generated with the full outline plus the actual text of earlier parts, so parts
build on each other instead of re-teaching. Failures back off exponentially and
never throw.

The lesson writer (and only it) also gets the topic's place in its COURSE
(`server/courseContext.js`): `NEIGHBOURS_BEFORE` topics before and
`NEIGHBOURS_AFTER` after in course order (the tree walk, work leaves only), where
the learner stands on each ("finished 7 weeks ago", "not studied yet"), and the previous topic as the learner was shown
it (its consumed lessons, visuals stripped, else its Overview and Material),
bounded to `PREVIOUS_TOPIC_CHARS`. The block carries its own rules: orientation
only, never "as you just learned", no pre-empting the later topics, never
writing about order, dates or progress. Question, mastery-check and card
authoring stay pinned to their topic.

`feed_items` is a **cache** ([ARCHITECTURE §7](ARCHITECTURE.md#7-the-quality-layer)):
the generator only fills gaps, so re-author with `tools/feed-regen.mjs`.

### 5.3 Quality gates (`feedQuality.js`)

The five gates, what each does and why they fail closed are in
[ARCHITECTURE §7](ARCHITECTURE.md#7-the-quality-layer). Where each lives:

| Gate | Entry points |
|---|---|
| Mechanical | fence and script checks scoped to the project's language, ASCII-art detection, `linearCombinationFaults` (`arithmetic.js`), `stripSelfCertifyingCloser`, `scaffoldingFaults` |
| Answer-key verification | `verifyQuestion` (answers cold; open questions get an arithmetic audit instead); three failures drop the question with its reason |
| Visual coherence | verdicts `ok` / `wrong` / `text-wrong` |
| Audit of the lesson | `auditLesson` on every part: false facts, self-contradiction, conflict with earlier parts, a retraction left in the text, and arithmetic when `hasComputation` says the part computes |
| Drill and card keys | `checkItemKeys` answers each prompt cold from the set's pool of values; `vetLessonDrills` takes failed items out of a ```` ```drill ```` (`drillCheck.js`), `finalizeFlashcards` does not save a failed card |
| Paper reference solution | `generatePaperExercise` audits it with `verifyQuestion`'s open-answer mode; disputed twice means no exercise; no verdict keeps it stamped `unverified` (`questionTrust.js`), so its marks write no evidence until the re-check queue confirms it |
| Lessons stored before these checks | `pendingLessonCheck` / `recheckLesson` (`feedGen.js`), a burst tier after lesson writing: drill items fixed in place, an unread part with a false statement deleted and written again |

Weaknesses that are served with a record rather than vetoed: `keyEchoesStem`,
`keyIsLengthOutlier`, "all of the above", too many eliminable options. A rejection's
reason reaches the retry as `priorFault` (passed by `feedGen.js`), appended as a
trailing instruction.

`server/arithmetic.js` has no imports by design, so read-only tools can apply the
identical rule. Its safety property is *declining on anything it cannot fully
evaluate*.

### 5.4 Paper practice (`server/paper.js`)

One exercise per topic: `{mode, brief, materials, rubric, reference_solution}`.
The rubric has at least `MIN_GATE_QUESTIONS` points, or paper could never clear
the gate.

- **The reference solution is never on the card**: fetched only on submit or an
  explicit "mark it myself". The rubric leaks the same secret if you let it, so
  derived values are forbidden in a rubric point *and* the card keeps the rubric
  collapsed.
- **Scanning is client-side** (`src/utils/scan/warp.ts`): corner ordering →
  homography → per-mode finishing (ink on white paper for documents, in tones,
  so a blurred line stays visible as a blur; only levels for drawings, where
  tone is part of what is being marked).
- **Grading is ONE pass**: the model that sees the page marks it. A
  vision→text→grade split loses exactly what a rubric marks (which working sits
  under which question, whether a diagram is labelled). A two-stage fallback
  survives for models that fumble the combined ask.
- **Could not be read is not wrong** (`server/paperReading.js`): a rubric point
  the photo does not show legibly is neither met nor missed, and nothing is
  marked until every point has been read. The answer is
  `status:'unreadable'` with the open points in `unread`; the card names the part,
  the learner sends a clearer photo of it, and what was already read stands.
- **The score is counted from rubric verdicts server-side**, never taken from the
  model.
- A page on which nothing can be read returns `status:'unreadable'` and marks
  nothing; the card is not consumed, and points an earlier photo left open stay
  in `unread`. A bad photo is not a wrong answer.
- **An exercise whose reference solution no audit confirmed is practice, never
  proof.** It is still served, and a vision mark or a self-mark on it is kept in
  `paper_attempts`, but neither writes `paper` evidence (the response says
  `unproven: true`). The stored row decides at the moment of writing, so a
  confirmation that lands while a page is with the model counts. The feed's
  re-check queue audits it again only while it is on the shelf: a mark consumes
  the card, and a mark made before a confirmation stays uncounted, like an
  answer to an unchecked question. Rows written by an older build (before
  2026-11-01, or an older version run since) carry no stamp, so they count;
  the stamp decides, never a date.

---

## 6. AI layer

### 6.1 Provider (`server/ai.js`)

One client abstraction over Ollama and OpenAI-compatible endpoints. Owns
`AI_PROMPTS`, `buildNodeContext`, `chunkText`, URL validation,
`visionAvailability` and the hybrid retrieval fusion.

`buildNodeContext` injects the **learner profile** into the AI contexts that teach
or explain; the mastery check, the quiz writer, placement and the answer check
leave it out, and the question writers and the answer check leave out the
learner's private notes (`server/promptContract.js`). Each call's context is held
to its row's token budget, every cut marked (`nodeContext(nodeId, { call })`). Chat
surfaces additionally get the project's completed leaf titles; quiz and flashcard
generation deliberately do not: it distracts small models from the current node,
and the mastery check must stay a pure per-node assessment.

**Vision is only trusted when verified.** An OpenAI-compatible endpoint cannot be
capability-probed, and a text-only model handed an image will invent a plausible
transcription. `auto` trusts only verified vision; a failed probe must never be
cached as a definitive "no".

**Connecting a model on first run.** A new library opens on the welcome flow
(`src/components/welcome/`), whose model step can connect OpenRouter in one press
(`src/utils/openRouterConnect.ts`, `/api/ai/openrouter/start|finish`): OAuth with
PKCE, the verifier held server-side for one pending attempt (single use, expiring
after `OPENROUTER_CONNECT_TTL_MS`), and the returned key stored bound to OpenRouter's origin like a key pasted by
hand. A library that already has projects, a chosen model or a profile is marked
welcomed by a migration and never sees the flow.

### 6.2 Retrieval

`searchDocuments` (**async**; callers must `await`) fuses FTS5 keyword ranking
and sqlite-vec KNN via Reciprocal Rank Fusion (`RRF_K = 60`, keyed by chunk id).
Without vectors it silently equals the keyword side.

The keyword side (`server/passageSearch.js`) never hands a question to FTS5 as
typed, where `?`, `'`, `-` and a bare AND are syntax. It takes the words that say
what the question is about (filler of the interface languages left out), asks for
each one quoted and by its beginning, so another ending still matches, and looks
inside the text for the words of scripts written without spaces. A passage scores
by the share of the question it holds, rare words counting for more; below
`FLOOR`, or below half of what the library's best passage holds, it is not
returned.

Indexing (`server/embeddings.js`) runs on its own serial chain (a large PDF must
not freeze the assistant), mirrored to the TaskDock for visibility only.

**vec0 gotchas:** an INSERT rowid must be a `BigInt` (a plain number throws);
vectors bind as `Buffer.from(new Float32Array(v).buffer)`; a returned blob must be
**copied** before being viewed as a `Float32Array`, because Node's pooled buffers
have arbitrary byte offsets and a typed-array view demands 4-byte alignment; the
table dimension is fixed, so switching models drops and recreates **every** vec
table and forces a re-index.

**Lookups the model decides on** (`server/aiTools.js`). Before it answers, a turn
may make up to `MAX_CALLS_PER_TURN` calls to tools, all of them read-only except the
ones that change a setting (below): `search_web` (only
when "Let answers use the web" is on), `find_in_library` (local search over projects, topics, saved links
and documents) and `project_state` (`server/projectState.js`: one course in depth,
its progress, pace, open topics in order with their mastery, due cards and recent
scores), plus `find_in_chats` (`server/chatSearch.js`: the learner's other
conversations, on the same index as the drawer's search, at most three quoted per
lookup inside a fence marked as reference material; a deleted conversation is gone
from the index with it). An OpenAI-compatible endpoint gets native `tool_calls`; one that refuses
them, and Ollama, get a short text protocol whose parser is the safety boundary.
The rounds are bounded too: at most `NATIVE_MAX_ROUNDS` with native tools, and
`MAX_ROUNDS` of up to `MAX_CALLS_PER_ROUND` calls on the text protocol
(`MAX_SETTING_ROUNDS` once a setting was opened), all inside
the one per-turn budget. Only pages and documents are numbered as citable sources.

**Listing and reading the library** (`server/libraryReads.js`). Three more
read-only tools: `list_documents` (every document in a project or the vault, with
its id, type, pages and size, complete or marked as capped), `read_document` (one
document in order, a bounded window at a time, by its PDF pages where the import
recorded them; citable) and `read_topic` (a topic's Overview, Material, the
learner's notes and the topics under it). Reads are capped per call and per turn.
The assistant holds all three on every turn; only the web is a setting.

**Settings and search links it can change** (`server/settingActions.js`). A turn starts
with three lookups: `find_setting` and `read_settings` (`server/settingsTools.js`), and
`open_setting`, which reads one setting out in full from `server/settingsGuide.js`: what it
does, what changing it changes, what it holds, what it takes. Only then does a tool that
changes anything exist in the turn: `open_setting` brings `change_setting`, or
`add_search_link`, `switch_search_link` and `remove_search_link`. The guide gives every
setting a level. *At once, with Undo*: looks, reading and operation, a link added or switched,
and only when `server/askedFor.js` finds the request in the words the learner typed (pasted,
attached and tapped text is taken out first; an address must be typed whole or be in
`server/knownSearchSites.js`). *Prepared*: scheduling, measuring, teaching, the AI switch, web
answers, the activity log, and every removal wait for Apply. *Never*: passwords, keys, pairing,
devices, network, AI connections, updates, import and restore. `server/settingChanges.js`
judges each value with the settings writer's own rules, compares it with what is stored,
writes it and records it in `assistant_edits`. The change travels on the lookup's stored row;
the press is `POST /api/assistant/settings` (409 with the change as it would be now), Undo is
`POST /api/assistant/edits/:id/undo`, and `src/components/AssistantChanges.tsx` draws both.

**One assistant, the page decides** (`server/pageContext.js`). The client sends
where the learner is as ids; the server reads what is there. With a topic open,
the prompt carries that topic's context, each piece held to its cap (`buildNodeContext`: Overview,
the learner's notes, subtopics, finished topics, the next topic with its id),
the card on screen and recent wrong answers, and the vault search starts with
that topic's and course's documents before the whole library. The teaching
rules (`TEACHING_RULES` in `server/ai.js`) are in every turn's prompt.

**The turn as a timeline** (`src/utils/turnTimeline.ts`). Each lookup row records
where in the turn it happened (`at`: reasoning and answer characters so far), so
the reasoning panel shows lookups made while thinking between its passes and names
them in its header, and the answer shows lookups made mid-answer between its
paragraphs. Older rows without a position draw above the answer as before.

**Writes the learner presses** (`server/assistantWrites.js`,
`src/utils/assistantWrites.ts`). Apart from the settings and links above, the assistant
writes nothing on its own. It may
propose a mastery check on a topic, one flashcard (shown as a preview, added by
`POST /api/assistant/cards`, deduplicated on its front), a short course from a link, or a
problem report that opens the app's own *Report a problem* dialog prefilled; each
appears as a button under the answer. The appearance and locale settings of
`server/assistantSettings.js` (`SETTABLE_KEYS`) are changed by a marker in the answer that
the page applies as it lands, after the same typed-words check; a marker without that yes
waits for Apply, and so does an answer with a marker the server cannot read or two values for
one setting. Only an answer the learner tapped goes without the check, in a conversation that
holds no text but theirs and the app's. A press on Apply is kept with the message, for a setting the server reads
(`POST /api/assistant/settings/pressed`), so the next turn knows what it replaced. All of
these are drawn in one block
(`src/components/ActionBlock.tsx`): what it changes, its state, and its button. A setting
or a change to a course or outline goes between Undo and Apply again; an offer keeps its
own verb (Add card, Save link). An old chat re-applies nothing. Where a chat
changed model, a line names the one that answered so far and the one it switched to
(`src/utils/modelNames.ts`). Undo on an
added card removes it only while it has no review history.

It may draw **two related texts as one card** (a ```compare block,
`src/utils/compareBlocks.ts`, drawn by `src/components/CompareCard.tsx`): a
sentence and its translation, a sentence before and after a fix, the same code in
two languages. The parser is lenient about how the sides are named and turns
anything that is not two sides back into prose. Each side has its own Copy; the
words a fix changed are marked by which side is the wrong one, not by position.
An arrow between the sides (`flowOf`) appears only when one was made from the
other: a fix, or a translation the model marks with `original:`/`translation:`.
A pair that names a topic may become a flashcard through the same
`POST /api/assistant/cards`; a translation is checked both ways first, and Add is
offered only when both agree. The guide is in the assistant's prompt only.

It may also prepare **changes to the library**, each drawn as before → after with
an Apply button and an Undo: a course's name, icon, colour, description, status
(active, finished, archived) or daily new cards (a ```project block), a topic's
title (```topic), a web page saved on a topic (```link), and a new course, which
only fills in the New course dialog (```course). Every value is judged by one set
of rules on both sides (`server/projectFields.js`: an icon is one of the app's 64
drawings, a colour a palette name or a hex) and applied through one door
(`server/assistantEdits.js`, `POST /api/assistant/edits`), which writes only what
the preview showed (compare-and-set), records each field's before and after in
`assistant_edits`, and undoes only a field that still holds what it wrote.
**Everything prepared is checked before it is offered** (`server/assistantChecks.js`):
a card is answered cold by a second model call that never sees its back, with a
side-by-side second look when the answers differ; a front that call finds no single
answer to is read once more together with its back. A back found wrong, or a question
with other answers as right as the back, is not offered or added; a page is opened once (only with web search on) and saved
under its own title, and a page that does not exist is not saved. Verdicts are
kept by content in `assistant_checks`, so a re-read pays nothing. Deletion, dates,
a course's lesson language and closing a topic are deliberately not on the list.

**A line for About you** (`server/rememberLine.js`, `REMEMBER_GUIDE` in
`server/ai.js`). When the learner tells it something about themselves that
changes how to teach them, the assistant may offer one sentence in a
```remember block; the card is drawn only after `POST /api/assistant/remember/check`
says `ok`, and Add (`POST /api/assistant/remember`) checks again and appends it as
its own line, through the same refusal and validator as the settings writer.
The sentence must be one unbroken stretch of one message the learner typed in
that conversation: spans they pasted or dropped, a screen's own text and a tapped
answer are recorded per message in `chat_messages.untyped` and never count, nor
do files, library documents or the assistant's own words. Code then refuses ID,
account and card numbers, passwords, contact details, other people and dates, and
a model call sorts the rest (moods too); no readable verdict, no offer. A copy
whose extension sets `rememberStrict` also refuses health, religion, origin,
sexuality and politics. A span edited after it was pasted makes the whole
message count as not typed. Graders and verifiers never receive About you, nor
do the answer check's question source (`questionSource`), the mastery check, the
quiz and placement (`promptContract.js`); the other question and card writers
(WRITE-TEST rows) read it to fit practice to the learner.
`tools/remember-line-gates.mjs` holds all of it.

**Answers to tap** (`server/chatChoices.js`, `src/utils/assistantChoices.ts`). When
its question has a few short answers, the assistant may end the message with a
`choices` block of 2 to 4 lines (`CHOICES_GUIDE` in `server/ai.js`); it is an
option, never a rule. Under the newest message only, each line is a button that
sends the button's text, exactly as shown, as the learner's reply through the ordinary send path,
leaving the composer's draft and files alone. A block that is not closed, out of
limits, a second one, or shown inside another code block stays in the text as a
list or as code. A press changes nothing but the conversation: it is only a reply.

### 6.3 Visuals

The model emits fenced *specs*: `mermaid`, `vega-lite`, `plot`, `smiles`,
`animation` (SVG/SMIL), `p5` (sandboxed iframe), `drill` (minigame item bank),
`widget` (delegated: a second model pass compiles it to sandboxed HTML, cached by
spec hash), plus KaTeX math and `<TimelineEvent>` tags, which are DOM rather
than a picture so their bodies stay markdown.

Rules for adding a kind: a mechanical `sanitizeX.ts`, a `VISUAL_REPAIR_HINTS`
entry, a `VISUALS_GUIDE` line, and a renderer that **throws descriptive errors**;
that text becomes the repair prompt. Prefer a mechanical fix to a repair
round-trip. **Persist a repair wherever the visual lives**, or the model re-runs
on every page load.

Two content rules earned from real failures: **"function, not values"**: the
model must never emit numbers it computed itself, so charts of formulas use
`data.sequence` + `transform.calculate` and the engine computes the data; and
**teach a representation → show that representation**, never a flowchart *about*
the thing when the lesson needs a picture *of* the thing.

Widgets are pre-compiled by `feedGen` so the feed hits a warm cache; the feed
passes `autoBuild={false}`, so a missed pre-build shows a button, never a spinner
mid-scroll. One widget per topic.

A widget and a scene brief (`animation`/`p5`) build on the same terms
(`server/visualBuilds.js`): never while the reply holding them is still
streaming; after a FRESH reply by themselves (`auto`), unless the kind is
switched off, the model gate does not offer it, or this model already failed
this build (`visual_build_failures`) — then the block offers a button that says
why. A press is never declined. A cacheOnly lookup joins a build already running,
so a reload or a second device shows its progress rather than an offer.

### 6.3a Task origin (`server/tasks.js`)

Every background task records WHERE it came from: `origin = { surface, detail?,
job?, projectId?, nodeId?, messageId? }`, normalised to a closed vocabulary and
integer ids (`normalizeOrigin`), so no title or prompt rides on it. Requests say
it (a visual block sends its surface); jobs the app starts itself name the job
(`feed`, `index_document`, `name_regions`, …), and the feed generator moves it
from topic to topic as it works (`setOrigin`). It rides on the dock's snapshot,
on the failure record and, as one word, into the activity log. The client turns
it into a sentence and a place to open (`src/utils/taskPlace.ts`), before any
guess from the task's kind.

### 6.4 Language (`server/language.js`)

`projects.content_language` (ISO code; `''` = follow the material). Declaring
the language is what makes the quality gates enforceable: a gate written
against English fails open the moment the model writes anything else, so the
gates read the declared language and pattern their checks for it.

Traps worth knowing: a learner-reference pattern cannot be a pronoun list
(Spanish, Italian, Portuguese, Polish and Romanian are pro-drop); a script check
is structurally blind to a model reverting to English in a Latin-script project,
so there is a separate English-drift check.

A course can TEACH a language other than the one it is explained in
(`projects.learning_language`; `''` = it teaches none). Nobody types it: it is
derived at creation. `server/learningLanguage.js` is a fixed rule over the name
and goal that the New course dialog imports too. A language counts as learned
only beside a learning verb, a level or a one-language exam, a word for the
language or its parts, "for beginners", or as the whole name ("Learn Dutch",
"Japanese N3", "IELTS Academic", "английский язык"). Files in another language,
or a language the name only mentions, are put to the `project_identity` call as
one extra field, so a Dutch physics book stays physics. `withLearning` puts it
on the language object every prompt and gate already receives. The directive
then keeps the learned language's words and script with their meaning beside
them, the script check allows its script, and the English-drift check is not
asked of a course that teaches English. Guard: `tools/learning-language-gates.mjs`.

A topic's search links ("Watch on YouTube", the web searches) put the course's
own SEARCH WORDS in front of the topic's title (`projects.search_words`), so
"Move Semantics" in a Rust course searches "Rust Move Semantics" rather than
C++ talks, and "Beats" in a physics course searches physics rather than
headphones. A model writes them once per course from its name, goal and topic
titles (`server/searchWords.js`, a background job on the shared vector chain
after a creation, an import, a change of AI model and at startup), every answer
is checked mechanically (the prompt asks for 1–3 words and up to 4 are kept;
no sentence, no refusal, no placeholder or filler), failures are counted per
model three at a time, and words a model wrote are written again when the
course's name or goal changes, from Edit project or from the assistant
(`courseRenamed`); an answer that arrives after such a change is dropped. The
learner can edit them in Edit project; theirs are stamped `user`, never
touched, and travel in both export formats (a model's do not). `''` means
"nothing to add" (a course mixing unrelated subjects). A title that already
says the words is searched as it is (`buildQuery` in
`src/utils/searchProviders.ts`). Until a course has
words, a course that teaches a language puts the language's name in front
instead. Guards: `tools/search-words-gates.mjs`, `tools/search-provider-gates.mjs`.

Which language a NEW course is explained in, when the learner leaves
"Lessons written in" on Automatic, is the learner's own
(`server/creationLanguage.js` `resolveCreationLanguage`, run by the creation
route and by the dialog to name it). Four signals say which, strongest first:
the language the name and goal are typed in (a name the dialog filled in from
a file's title does not count), the app language the learner chose, the
browser's first language (heard only while the app follows the browser), and
the language of the profile (About you), last because a profile is often
written in English by habit. Files say what is studied, not who studies it:
their language is a candidate only when the name or goal names it ("the exam
is in Dutch"), and decides only when nothing at all says who the learner is.
Signals that agree decide without a model. When they disagree, the
`project_identity` call carries one more field, `explain_in`, limited to the
candidates and asked before the name, so the name and description are written
in the chosen language; with no answer the strongest signal stands. Weighing a
chosen app language against the browser, or the files' language with nothing
typed, is a fixed rule rather than a question, because models break a stated
order when asked to judge it.

---

## 7. The semantic layer

### 7.1 Topic embeddings (`server/nodeEmbeddings.js`)

One vector per non-note node, over `parent title › title` + Overview, with
curriculum numbering stripped (`server/curriculumLabel.js`). The project name is
deliberately excluded ([ARCHITECTURE §6](ARCHITECTURE.md#6-the-semantic-layer)
says why).

Vectors are **unit-normalised on write and query**, so vec0's L2 distance
converts to cosine exactly (`cos = 1 − d²/2`) independently of the sqlite-vec
build, and callers get a bounded 0..1 number to threshold.

**Freshness is reconciled, not hooked.** `node_embeddings` stores a hash of the
exact text embedded *and the model that embedded it*; `syncNodeEmbeddings`
re-embeds only the drift. A clean sweep costs zero model calls, which is what
makes `scheduleNodeSync()` safe to fire from every node write (debounced, with a
max-wait so a steady write stream cannot starve it). A status change is
deliberately excluded, since it cannot move a topic in the space, and the feed writes
those constantly.

A failed batch is recorded with an **empty hash**, which no real text can
produce, so an unreachable model leaves topics pending and retried rather than
looking permanently done.

Guard: `tools/node-embedding-gates.mjs`.

### 7.2 Atlas (`server/atlas.js`)

Groups topics into **regions** by meaning, names each after its most central
topic (no model call), lays regions out in two stages
(PCA for a starting arrangement, then `refineLayout` against the regions' real
neighbour distances), and lists cross-project **bridges** separately.

That whole layout runs once and is then **kept** (`server/mapPlaces.js`; tables
`map_regions`, `map_places`, `map_state`). A later build reads the places back and
seats only what is new, by the closeness bar that was measured for the whole
layout and is kept with it: a topic joins the region it is most like, three or
more alike topics that fit nowhere found a region on free ground beside their
nearest kin, a topic with no kin yet is a guest that is asked again whenever the
map grows, and a region grown too large is cut in two where it lies. Past the limit on
regions the smallest one that lies beside the region it is most like joins it; where no
two alike lie side by side none does, and new topics stay guests. A region already there is
nudged only when a neighbour needs the room, and its name stays with it. The
whole layout runs again only when the learner presses *Redraw the map*
(`POST /api/atlas/redraw`) or the embedding model changes, once at most a tenth
of the library still waits for a vector. It keeps the lands of a course together the
way growth does: once the regions are laid out by meaning, one that is mostly of one
course and lies away from that course's largest place is taken there, as near as there is
room (`gatherCourses`), unless another land is much more like it. A layout worked out from vectors that another
model replaced meanwhile is never saved. Guard: `tools/map-places-gates.mjs`.

The same regions are also placed on a **sphere** (`server/globe.js`, called
from `atlas.js`): three principal components, each axis scaled to its own span,
then the same refinement with angles for distances, and caps separated so none
overlap; the planet is then turned so the pole sits where the land is thinnest
and the land faces the opening camera (`faceTheReader`). It costs four numbers
per region on the wire (the direction `u` and the cap's radius `cap`); each topic's flat offset is walked onto its cap by the
client. ONE renderer draws both surfaces (`src/components/atlas/GlobeMap.tsx`,
`globeProjection.ts`): *Terra* is the globe, the *Map* is the same planet
unrolled (`flat`, a Braun stereographic rectangle centred on the camera that
covers a landscape frame, `flatUnit`). Regions are
countries with borders and sea (`globeTerritories.ts`); each country is cut
into equal-area cities, one per topic (`globeCities.ts`, a capacity-constrained
power diagram), built for the whole library in a worker (`cityBuild.ts`,
`citiesWorker.ts`) so the page never waits on it. What a country looks like at
each distance is `cityLook.ts`: one colour, the average of its topics, until it
opens into borders, city grounds, a circle per topic (empty, half, full) and
names; the colour key and the lists beside the map take their colours from the
same place. `countryNames.ts` gives each country's name one
place on its land, which it keeps through every turn and zoom until the topics'
names take over. The place is chosen again only when the cities arrive or the
library or the text size changes, and a name moves to it while it is hidden.
From far out a replay names the topic it has reached beside the countries. Where each surface opens is `homeView.ts`. The dot products, the power iteration and the neighbour lists
both layouts use live in `server/vectors.js`. Guards: `tools/globe-gates.mjs`,
`tools/atlas-world-gates.mjs` (the sheet's shape, the cities, the home view,
labels, study next) and the jsdom harness `tools/harness/run.mjs`.

The build also sends `next` (`server/studyNext.js`): in each course that
finished a topic within three weeks of the library's own newest finish, the
topic not yet begun that is nearest in meaning to one finished in the same
region, one per region, at most three. Arithmetic over the vectors already loaded, no model
and no clock; the region list shows it at its top, except while searching.

Four things keep it bounded and honest:

- **The region threshold is derived from the library**, not hardcoded: a low
  percentile (`NN_PERCENTILE`, the 20th) of sampled nearest-neighbour similarities. A constant tuned to one
  embedding model produces one region per topic on another, which is not just an
  ugly map but **quadratic**, because leader clustering costs topics × regions.
  A low percentile is required, not the median: a topic joins only if its nearest
  neighbour clears the threshold, so the median guarantees half the library
  becomes a region of one.
- **Oversized and incoherent regions are subdivided.** Assignment places every
  topic in its *nearest* region with no floor on how near that is, which is
  correct, since a topic must be somewhere, and is also how one region becomes a
  landfill of unrelated subjects drawn as a single huge bubble. A region over
  the size cap (`REGION_SIZE_SHARE` of the library, floor `MIN_SPLIT_SIZE`) or
  whose members sit below the threshold that defined it is cut with
  **farthest-first seeding plus three Lloyd passes**. Re-running leader
  clustering at a higher threshold does *not* work: it makes the first item a
  magnet, and the landfill returns as a slightly smaller landfill plus a shower
  of singletons.
- **Two caps, for two different costs.** `MAX_SEED_REGIONS` bounds the global
  assignment (topics × seeds, twice); `MAX_REGIONS` bounds the finished map and
  can be higher because subdivision is local. Either binding sets `stats.capped`.
- **It yields to the event loop** throughout, because the process is
  single-threaded and everything else on it would stall.

Regions also carry a **layout for their own topics** (`topic.x/y`,
`region.topicRadius`): local PCA of the member vectors around their centroid,
packed inside the region's cap. That is where each topic's city starts.

Region **names** fall back to the medoid's title with curriculum numbering
stripped (`cleanRegionLabel`: "Module 9.5: Advanced Extensions" → "Advanced
Extensions"). The words are then the author's own; the position in one course
is exactly what the atlas has dissolved.

Above that sits `server/regionNaming.js`: a model reads every title in a region
and writes a name that covers all of them, because the medoid can only ever be
ONE member's title and a region spanning a discipline is otherwise named after
one lesson inside it. It is an enrichment, never a step in drawing: no model,
no cached name or a rejected answer leaves the map byte-identical. Names are
cached in `region_names` **by the region's key**, the hash of the topics it
started with, which it keeps as it grows; the model that wrote one is
recorded but is not part of the key (a name is validated prose, not a vector in
a model's own space, so switching models must not orphan the library's names).
Failures are counted per region and per model in `region_name_failures`, so a
model that cannot do the job stops being asked. `atlas_naming_model` (Settings
→ AI & Models) runs naming on a different model than chat; empty follows chat.
The learner can rename any region by hand: `PUT`/`DELETE
/api/atlas/regions/:signature/name`, stored under the same key with
`model = 'user'`, and a completed sweep or a rename invalidates the atlas
cache, or the new names would not appear until the library itself changed.

Cached against what the map would draw: the topic space (vector count, sidecar
state, embedding model) and, per topic and course on the map, the values the
page shows at the precision it shows them (`drawnPrint` in `server/atlas.js`),
so a card rating on a card already met costs nothing and a finished topic
rebuilds. `GET /api/atlas/naming` is what Settings → AI & Models reads beside
the naming model: how many regions on the last map built the naming model gave
up on (null, and nothing shown, until a map has been built). It never builds one.

Guard: `tools/atlas-gates.mjs` covers the degenerate libraries (one topic, all
identical/zero-variance PCA, none alike), the landfill (a chain whose ends are
unrelated), topic placement, and the label table.

### 7.3 Mastery transfer (`server/masteryTransfer.js`)

Seeds a topic's BKT **prior** from a semantically identical topic proven in
another project (proven as the gate reads it, `estimateProven`: card reviews and
drills never make a twin). The boundary *is* the design:

- **It never closes a gate**, enforced twice: `TRANSFER_CEILING` caps a seeded
  prior strictly below any sane threshold, *and* the gate's BKT clause is
  suspended until the node has `MIN_GATE_QUESTIONS` answers of its own.
- **Cross-project only.** Two similar topics inside one course are its author's
  deliberate structure, not the learner's repeated work.
- **Contributions combine with MAX, not a sum.** Two curricula covering the same
  material are the same knowledge twice.
- Each contribution is the twin's **decayed** mastery × similarity, so a head
  start withdraws itself as its source fades.
- Seeding applies only while `total_attempts = 0`. Provenance is kept afterwards
  (`spent`), because it still explains why the estimate did not start at zero.

**An answer that never arrived is never a verdict.** An empty neighbour list
means the twins cannot be *seen*, not that none qualify, so `computeTransfer`
reports `available: false`, and nothing may be withdrawn on it.

Guard: `tools/mastery-transfer-gates.mjs`.

---

## 8. API surface

All routes are under `/api` and behind the optional auth gate, except the ones that
must answer a locked app: `/auth/*` itself, the desktop launcher's status and
heartbeat (`/desktop/status`, `/desktop/ping`), and the app icon (`/icon/:name`;
`/manifest.webmanifest`, outside `/api`, is public for the same reason).
Grouped by area, paths shown without the `/api` prefix; `server/routes/` (plus
`server/desktop.js` and `server/appIcon.js`) is the exhaustive list.

Each file in `server/routes/` holds one area's routes. It records them on a
`routeTable` (`server/routes/routeTable.js`) instead of an Express app and exports
them as blocks; `createApp` in `server/app.js` mounts every block in one list,
because Express answers in registration order and that order is behaviour (a static
path registered after a `:param` that matches it is never reached). `server/app.js`
builds the app without listening; `server/index.js` binds the port and starts the
background work. `tools/route-table-gates.mjs` fails on a route file that is never
mounted, a route before the password check that is not on the public list above,
and a route an earlier one answers first.

| Area | Routes |
|---|---|
| Projects | `/projects`, `/projects/:id`, `/projects/reorder`, `/projects/:id/pace`, `/projects/:projectId/study-dashboard`, `/projects/:projectId/daily-plan` (no screen or gate requests it since the Dashboard's daily list was removed; the gates call `generateDailyPlan` directly), `/projects/:projectId/completion` (+ `/seen`), `/projects/:projectId/teaching` |
| Nodes | `/projects/:projectId/nodes` (the outline: no topic's Overview or notes, a `has_text` flag instead; `?shape=titles` for id, parent, title, kind and position only), `/nodes/:id/text` (one topic's Overview and notes, read when it opens), `/nodes` (POST), `/nodes/:id` (PUT/DELETE), `/nodes/:id/move`, `/nodes/:id/wrap`, `/nodes/:id/undo-move`, `/nodes/:id/delete-effect`, `/nodes/:id/weight`, `/nodes/reorder`, `/nodes/labels`, `/nodes/:nodeId/resources`, `/resources`, `/resources/:id`, `/resources/reorder` |
| Scheduling | `/projects/:id/schedule` (POST/DELETE), `/projects/:id/recalibrate`, `/schedule/overview` |
| Mock exams, look back | `/projects/:projectId/mock-exams` (+ `/draw`), `/projects/:projectId/exam`, `/mock-exams/papers/:paperId` (+ `/sittings`, `/n-term`), `/mock-sittings/:id` (+ `/answers`, `/scores`, `/pause`, `/resume`, `/stop`, `/finish`, `/away`), `/projects/:projectId/look-back` (GET offer, POST start, + `/skip`) |
| Feed | `/feed` (`?projectId=` / `?nodeId=` scopes), `/feed/consume`, `/feed/items/:id`, `/feed/nodes/:id/pre-questions`, `/feed/lessons/:id/explain`, `/feed/lessons/:lessonId/rating`, `/projects/:projectId/ghost-questions` |
| Mastery | `/nodes/:nodeId/mastery`, `/nodes/:nodeId/mastery/drill`, `/nodes/:nodeId/drill-scores`, `/nodes/:nodeId/mastery-check/draw`, `/projects/:projectId/mastery`, `/projects/:projectId/mastery/mastery-check`, `/mastery/model`, `/mastery/optimize`, `/mastery/params` (a card's evidence has no route; it is written on the rating path, `server/cardEvidence.js`) |
| Placement | `/placement/:projectId` (GET/DELETE), `/placement/:projectId/start`, `/placement/probe/:probeId/answer`, `/placement/probe/:probeId/finish` |
| Cards and decks | `/projects/:projectId/flashcards` (+ `/due`), `/flashcards/due`, `/ai/flashcards*`, `/projects/:projectId/deck` (+ `/queue`, `/settings`), `/srs/status`, `/srs/optimize`, `/srs/params` |
| Quizzes | `/ai/quiz*`, `/ai/quizzes/:nodeId`, `/ai/quizzes/:quizId` (DELETE), `/ai/quizzes/:quizId/attempt`, `/ai/quizzes/:quizId/draw`, `/projects/:projectId/quizzes` |
| Assistant | `/ai/assistant/stream` (one turn; `conversationId` null starts a conversation), `/ai/conversations` (GET the list; `?q=` the conversations with a message or title holding every word, best first, each with its best message, a snippet and the matched ranges), `/ai/conversations/:id/messages`, `/ai/conversations/:id` (DELETE), `/ai/chat/message/:id` (PUT a repaired visual back), `/ai/attachments` (POST a file for the chat), `/ai/attachments/:id` (GET/DELETE, + `/file`), `/assistant/cards` (POST adds a proposed card, `DELETE /assistant/cards/:id` undoes it only while it has never been reviewed) |
| Paper | `/paper/capability`, `/paper/:feedItemId/grade`, `/self-grade`, `/solution`, `/paper/attempts/:id/image` |
| AI | `/ai/create-project`, `/ai/cancel-creation`, `/ai/creation-status`, `/ai/generation-status`, `/ai/check-answer`, `/ai/explain-question`, `/ai/nodes/:id/find-resources`, `/ai/bulk` (+ `/projects/:id/bulk-candidates`), `/ai/models*`, `/ai/status`, `/ai/endpoints`, `/ai/key` (write-only), `/ai/openrouter/start\|finish`, `/ai/chatgpt/start`, `/ai/efforts`, `/ai/connections` (GET/POST), `/ai/connections/:id` (PATCH/DELETE), `/ai/connections/:id/test\|use\|models\|plan-notice` |
| Visuals | `/ai/repair-visual`, `/ai/widget/compile`, `/ai/visual/author`, `/ai/visual/caption`, `/ai/visual/build-failed`, `/visual-feedback` (+ `/export`) |
| Authoring | `/authoring/outline-brief`, `/projects/:projectId/authoring/phases\|material-brief\|material` |
| Vault | `/documents*`, `/documents/upload`, `/documents/search`, `/documents/:id/text\|original\|recover` |
| Media | `/media/:hash`, `/media/:hash/info`, `/media/:hash/describe`, `/media/:hash/description` (PUT), `/media-descriptions` (`?after=<cursor>`), `/media-descriptions/run\|status\|cancel` |
| Semantic | `/embeddings/status\|settings\|reindex`, `/node-embeddings/status\|reindex`, `/nodes/:id/similar`, `/nodes/:id/transfer`, `/nodes/search-semantic`, `/atlas`, `/atlas/regions/:signature/name` |
| Agents (the MCP server, `docs/MCP.md`) | `/agent/state`, `/agent/find`, `/agent/due`, `/agent/topic`, `/agent/mastery` (reads, plain text for a model plus the figures), `/agent/claims` (POST a claim); `/agent/check/*` (`where`, `start`, `questions`, `submit`, `completion`, `completed`) and `/agent/review/*` (`where`, `start`, `next`, `reveal`, `rate`, `undo`), the mastery check and card review an MCP host draws, each call after `start` naming its sitting token |
| Tasks | `/tasks`, `/tasks/stream`, `/tasks/:id/stream`, `/tasks/:id/cancel`, `/tasks/:id` |
| Import/export | `/export/:projectId`, `/export/:projectId/bundle`, `/export/:projectId/anki`, `/import`, `/import/bundle`, `/import/anki/inspect`, `/import/anki/commit`, `/import/anki/:stagingId` |
| Search | `/search`, `/search/suggest`, `/search-providers` (GET/POST/PUT/DELETE), `/search/keys` (write-only keys for the hosted engines, + `/test`), `/searxng/test` |
| Auth | `/auth/status\|setup\|login\|logout\|change\|confirm\|disable\|apikey\|pair` |
| Devices | `/devices`, `/devices/pair`, `/devices/:id` (DELETE), `/devices/tailscale` (PUT), `/devices/tailscale/serve` |
| Updates | `/version`, `/build`, `/updates`, `/updates/check`, `/updates/auto`, `/updates/channel` (stable or nightly) |
| Desktop | `/desktop/status` and `/desktop/ping` (public), `/desktop/info`, `/desktop/quit`, `/desktop/keep-running`, `/desktop/start-at-login`, `/desktop/autostart-window`, `/desktop/window-mode`, `/desktop/open-data-dir`, `/desktop/restore-library` |
| Misc | `/health`, `/settings`, `/settings/:key` (secret keys refused), `/today`, `/today/activity`, `/onboarding` (+ `/dismiss`), `/languages`, `/activity` (+ `/export`) |
| Study time | `/study-time` (POST a flush), `/study-time/nodes/:id`, `/study-time/projects/:id` |

Streaming endpoints use **SSE**. Long-running generations register in
`server/tasks.js` so they survive a page reload and appear in the TaskDock.

---

## 9. Frontend

### 9.1 Routing

**The URL is the source of truth.** Routes: `/` (feed), `/projects`, `/atlas`,
`/settings`, `/project/:projectId/:view?/:nodeId?`. The old `/schedule` and
`/calendar` redirect to `/projects`, where each course card carries its own dates;
a course's old `/timeline` and `/calendar` views (with or without a topic) redirect
to its `/dashboard`. A course's plan is the pace verdict in its header and the plan
dialog that opens from it.

`useRouterStoreSync` decodes the pathname and calls `applyRoute`, which is the
**only** writer of the mirrored nav fields (`view`, `currentProjectId`,
`workspaceView`, `selectedNodeId`). Navigation *actions* are thin `navigate()`
wrappers. Data loading hangs off `applyRoute`, so a deep link or a refresh
rebuilds full state. **Never `set` those four fields directly.**

### 9.2 Store (`src/store.ts`)

Zustand. Feed cards are **append-only and deduped by key**: on-screen cards are
never reordered and consumed cards keep their size, so the reader's scroll
position is never disturbed.

### 9.3 Shared utilities

`src/utils/tree.ts` (tree build, leaf rule, UTC dates) ·
`src/utils/projectShape.ts` (`countsInCards`: is a project measured in cards met;
it also decides that Study opens the review session, `deck/DeckStudy.tsx`) ·
`src/utils/srs.ts` (FSRS-7 via `ts-fsrs`, the single source of interval logic) ·
`src/utils/mathText.ts` (mechanical math-typography repair) ·
`src/utils/color.ts` (accent triplets) · `src/utils/platform.ts` (input
capability) · `src/utils/scan/` (client-side page scanning) ·
`src/utils/escapeKey.ts` (`pageMayTakeEscape`: when a page may act on Escape;
the atlas's layer order) · `src/hooks/useRootFontSize.ts` (the root size
`ui_scale` sets, for code that measures in px) · `src/components/ui/Popover.tsx`
(`placePopover` + `MenuPopover`/`MenuItem`: a menu from a button, on its edge,
inside the screen).

### 9.4 UI invariants

**Input capability is never a width breakpoint.** A phone held sideways clears
`sm:`. Keyboard hints gate on `(pointer: fine)`; hover-revealed controls gate on
the `can-hover:` variant and must also reveal on `focus-visible`.

**Colour comes from the theme.** The accent is a CSS variable
(`--accent-rgb`) set per project inside a workspace and to a neutral default
elsewhere. Use the Tailwind `accent` / `accent-fg` colours, not a fixed palette
class.

**Math renders on every surface.** AI-authored strings go through
`MathText`/`Markdown`, never a bare `{value}`.

`fixMarkdownMathTypography` repairs two rendering artefacts no prompt can
prevent: a formula alone on a line must be promoted to **display** math (and the
three-line `$$` form is load-bearing: `$$x$$` on one line is still parsed as
inline), and punctuation after a formula must be bound with a word joiner or it
starts the next line.

---

## 10. Security

See [SECURITY.md](SECURITY.md) for the full threat model.

- Express binds `127.0.0.1` by default.
- Optional single-user gate: scrypt password (async, at most two checks at a
  time) + a signed session cookie backed by a row in `auth_sessions`
  (`server/authSessions.js`: SHA-256 of the session id, 14-day sliding expiry;
  Sign out deletes the row, Sign out everywhere deletes them all), plus a bearer
  API key for scripted clients, and a per-address login throttle (IPv6 by /64).
  Covers every `/api` route except the public ones listed in §8.
- A request is this machine's own (`isLocalRequest`) only from a loopback address,
  with no proxy header, and with a loopback `Host`; `exposedWithoutPassword()`
  tells the client to show a banner while the app is set up to be reached from
  elsewhere with no password.
- Data directories are created `700` and library files `600` on POSIX
  (`server/privateFiles.js`, umask set first by `server/ownerOnlyUmask.js`).
- Error responses go through `server/clientError.js`: a learner-facing refusal
  keeps its words, anything internal becomes one sentence with a log reference.
- Other devices get in without the password three ways (`server/devices.js`): a
  device connected by a one-time QR code (its key's SHA-256 in `auth_devices`);
  a computer that syncs with this library, whose key opens only `/api/sync/*`;
  or, only once its switch is turned on (`auth_tailscale_trust` = `on`; a new
  library has no row, which is off) and while no password is set, the
  computer's own Tailscale account as vouched for by `tailscale serve`.
  Under the desktop owner proof the Tailscale path also needs the daemon at
  the other end of the connection and a relayed address that is not this
  computer's own (`openedByTailscale`, `remoteAccessOf`).
  `identifyRemoteAccess` (in `auth.js`) decides once per request, before the
  public auth routes, and leaves it on `req.remoteAccess`.
- The database is **not encrypted at rest**, and one library is one person; several people each
  get their own library.
- **Search providers run no code.** Manifests are declarative; `validateUrlTemplate`
  is the entire attack surface, because its output lands in an `href`:
  https-only (which is what blocks `javascript:`), no embedded credentials, only
  the documented placeholders, and the URL is parsed with placeholders filled by
  inert text so it is judged in its real shape.

---

## 11. Verification

Verification is deterministic guard scripts against scratch databases, with no model
calls. `npm test` discovers them by filename, so this list cannot go stale.

```bash
npm test                       # every guard suite
npm run test:quick             # the same, without the jsdom harnesses and the browser suites
npm run check                  # types: the frontend, then the server
node --check server/app.js     # and each server file you touched
npm run i18n:audit             # translation coverage, report only

# Read your own library or call a live model, so they are not in the suite:
node tools/leaf-invariant.mjs
node tools/feed-audit.mjs
node tools/feed-regen.mjs
node tools/quiz-audit.mjs
node tools/fsrs-optimize.mjs
node tools/anki-refresh-text.mjs

# Advisory, report-only:
node tools/style-lint.mjs
node tools/a11y-lint.mjs
node tools/contrast-audit.mjs
```

---

## 12. Other subsystems

### 12.1 The activity log (`server/activityLog.js`)

A local record of what the app DID: model calls, background jobs, projects created
or deleted. **Metadata only**: no titles, prompts, notes or model output; ids travel
as ids and a project's name is looked up only on the way to the screen. The download
also says how much and when you studied (below), so read it before choosing who gets
it. A ring buffer of `MAX_ROWS` rows (overridable with the `ACTIVITY_LOG_MAX`
environment variable), switched by `activity_log_enabled`
(absent means on), with no FKs so a deleted project keeps its rows. Read in
Settings → Library & about, downloaded one event per line (`GET /api/activity`,
`/api/activity/export`, `DELETE /api/activity`). Guard:
`tools/activity-log-gates.mjs`, which also scans every `logActivity(` call site for
learner content.

`server.started` opens each run with `version <package.json> · <deployment> · channel
<stable|nightly> · commit <short>` (commit when known), then the server mode, Node.js
and platform (`appVersion()`, `server/version.js`). A failure's detail is
`failureFacts()` (`server/failureFacts.js`): a word from a fixed list or an HTTP
status, never the error's text. Code that turns a model's answer down marks the error
with `rejected(err, word)`, a word from `REJECTIONS` (`unusableReply`, `vetoed`), which
the task's failure record keeps as `rejection`, so a failed task whose throw is marked
reads that word instead of `error`. Marked today: the feed's lesson plan, and the quiz and
flashcard writers' parse, answer-check and defect-gate refusals (`server/studyMaterial.js`).
`ai.request` and `ai.stream` add `usageFacts()`
(`server/usageFacts.js`): tokens in and out from any usage block, and `USD <cost>` only
on the OpenRouter wire, whose `usage.cost` is sent by default on every response. A
stream on a wire in `USAGE_AFTER_FINISH` (OpenRouter's) is read on for up to `USAGE_WAIT.ms`
(1 s) after its finish chunk, because there the usage block comes on a chunk of its own; any
other stream ends at its finish. Nothing after the finish is yielded. An error chunk in that
wait ends it without throwing (the whole answer is already out); a caller's abort in it still
throws.

A saved key that is added, replaced or removed writes one row through
`logKeyChange()`: `key.added`, `key.replaced` or `key.removed`, detail
`connection=<id> kind=<kind>` or `search=<engine>`. A connection's key is logged in
`storeKey`/`forgetSecrets` (`server/aiConnections.js`), which every AI key reaches,
the one saved through `/api/ai/key` by `reconcile()`; a search key in
`setSearchBackendKey`. The app's own access key and a ChatGPT sign-in are not
keys of this kind and write no row. Guard: `tools/key-activity-gates.mjs`.

The download opens with a **study summary** (`server/studySummary.js`,
`activityExport()`): counts computed from `study_time`, `review_log` (source `app`),
`mastery_evidence`, `nodes` (topics marked done, by `completed_at`), `node_mastery` (proven = `estimateProven` over work leaves, the
finished-project screen's rule), `mock_sittings` and `placement_probes` when the file is
made: besides the totals, minutes per study-clock activity, the app's card reviews by
rating (Again, Hard, Good, Easy), and mock exams not `done` plus placement checks still
`ready` as unfinished. Never from
the log, so an empty, cleared, switched-off or capped log does not change it. Days are
the learner's days (`studyDay.js`) in the zone the page puts in the link (`?tz=`, since
a plain link sends no `X-Time-Zone`; an unknown name falls back to the stored zone).
Weeks start on Monday in that calendar, empty weeks included, a day after this week
counted in this week's line, at most 52, with a line saying so when older weeks are
left out. A summary that cannot be worked out becomes one
`#` line naming the error class plus an `activity.summary_failed` event, and the events
still follow. Every line starts with `#`, so a reader of one event per line skips it; it
selects no text column. The gate seeds a library with marked text and a non-UTC time
zone and pins every count, the week lines and the absence of the marks, and holds the
proven, answer, review and study-day counts to `projectCompletion()`'s on one course.

### 12.2 Module map

The modules the sections above do not cover, one line each.

| Module | Owns |
|---|---|
| `ankiImport.js`, `ankiCollection.js`, `ankiNotes.js`, `ankiExport.js`, `ankiFields.js`, `ankiTemplates.js`, `ankiMedia.js` | Anki `.apkg` in and out: both collection schemas, field roles read from names, sides and card count from templates, media with the review history. The collection is read and its notes become cards in a child process (`ankiCollection.js`: tables and indexes only, a memory, time and reply limit; `ankiNotes.js`: the mapping). Import stages first (`/import/anki/inspect`) and always makes a new project |
| `decks.js`, `deckStructure.js`, `nodeRole.js` | A deck as a project: sections from the deck's own order (subdecks, tags, then stages sized from `STAGE_SIZES`), the per-day ration of new cards, and whether a project's topics are taught at all |
| `media_files` via `ankiMedia.js`; `mediaDescribe.js`, `mediaContext.js` | The content-addressed store for card and question media (type sniffed by magic bytes), and vision descriptions of card images on a serial chain of their own |
| `vaultStorage.js`, `extract.js`, `officeProcess.js`, `isolatedProcess.js`, `pdfRecovery.js` | The Vault: originals stored by SHA-256, text extraction (Office files parsed in a child process with its own memory cap, through `runIsolated`), and math recovery for PDFs whose formulas came out empty |
| `studyMaterial.js`, `bulkGen.js` | The one unattended authoring path (`generateMaterial`: mastery-check banks and cards), shared by the feed's look-ahead and bulk generation, which runs on its own chain |
| `questionLog.js` | Which question of a bank is asked next, for the feed, the mastery check and a saved quiz |
| `progress.js`, `completion.js` | What progress means (a closed topic is 1, a card topic earns cards met) and whether a project is finished, with the counts its completion screen shows |
| `fsrsOptimizer.js`, `bktOptimizer.js` | Fitting FSRS weights and BKT rates to the learner's own history; defaults ship until a fit wins on held-out data |
| `visualBuilds.js`, `visualAuthor.js`, `visualFeedback.js` | When a widget or scene is built, the specialist pass that draws `animation`/`p5` from a brief, and the learner's "Fix" notes kept as a file they can share |
| `webContext.js`, `citations.js`, `searchBackends.js` | Web lookups for an answer, numbered sources resolved into titles and links, and the hosted engines reached only with a saved key |
| `netSafety.js`, `urlSafety.js`, `originGuard.js`, `uploadGuard.js` | Outbound fetch vetting (private addresses refused, every redirect re-checked, the socket pinned to the vetted address through undici's own `fetch` + `Agent`), link sanitising, the same-origin and host check on every request, and the cap on an upload's total size |
| `version.js` | The update check (see SECURITY.md, *The update check*) |
| `masteryCheck.js`, `cardWrite.js` | The one write of a mastery check's result (`recordMasteryCheck`, once per attempt id) and of a card's rating (`writeCard`), shared by the app's own routes and an agent's sittings so both write the same rows |
| `agentSittings.js` | The mastery checks and card reviews an MCP host draws (`mcp/views/`): the app draws, grades and schedules; a sitting is a random token held in memory (two hours idle, 64 at a time) and keys leave only after the check is submitted |
| `agentReads.js`, `claims.js`; `mcp/` | What an outside agent reads, built on the assistant's own readers (never a topic's private notes, which `searchAll(…, { notes: false })` does not search either, and a read never writes), and its claims. `mcp/` is the MCP server itself, a separate process that reaches the library only through `/api/agent/*` and `PUT /api/nodes/:id` (the app's own completion gate, which `check_complete` sends after a passed check) (`docs/MCP.md`) |

## 13. Limits and edge cases

- BKT's first-`score`-of-N ordering approximation on the per-question path (§4.1).
- A document the embedding model keeps refusing is retried three times per run of
  the server, then waits for Settings → "Re-index all" or a restart; one whose
  index ended in `error` (the model answered with a fault) is never retried on its own.
- `GET /api/embeddings/status` probes the model live by default; `?probe=false` skips
  the probe. Settings paints from a `?probe=false` call and then probes behind it, so
  behind a model-swapping proxy opening Settings can still swap a model in.
- Recall difficulty comes from the question log alone, which began in September 2026:
  a library answered before then has no per-question record, so its recalls start
  from the format prior until new answers arrive.
- A lazy route chunk is not precached: the first visit to a route needs the
  network, and the stamped service worker caches the chunk for the next time.
