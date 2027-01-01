# Roadmap

Terramentor is a free study app that runs on your own computer. An AI model you connect writes
the course, its lessons and questions; the app plans the course against your deadline, tests
whether you know each topic, and makes sure you remember what you learn. All of that works
today. Below is what comes next.

## Where it is going

**Your library on every device.** With the app on your computer, it lives on that one computer,
and a phone reaches it over your own network. Next, first as early access, every computer you
connect from the desktop app keeps the same courses, cards and progress, through your account
online or a Terramentor server you run yourself, and you can open them in any browser. That server
runs the app itself, so it has to read what you sync: sync is not end-to-end encrypted. A library
you never connect is never sent to it. After that come reviews on a phone with no connection, and
then the phone app can work with a library of your own.

**Catching the model's mistakes.** The lessons and questions a model writes are checked before
you see them. A question whose answer the check disputes is thrown away. One that is correct but
weak is used only when no better one gets written, and its weakness is recorded. A lesson that
fails is rewritten, and if every rewrite fails, the last one is shown with the fault recorded
against it. Anything the check could not read is marked unchecked, and an unchecked question
never counts as proof that you know a topic. Anything wrong that gets through can be flagged
where it appears, and each kind of mistake that gets through can become a new check.
Recall questions will get better at picking the topics most worth a review.

**A tutor you can talk to.** Talking out loud with the tutor about a topic and its files is in
Labs. Next, it follows your accent and pronunciation and hears how you are
doing from your voice.

**More languages.** The interface comes in twenty-five languages, and so do the server's own refusals,
such as a file over the size limit. Next are the messages a file reader passes on, more languages
and native speakers reading the translations.

**Courses you can share.** A course can already be exported as one file, and each question and
card a model wrote says which model it was. Next, a course you imported can fetch its author's
corrections and new editions when you ask it to.

## Not doing

- **Requiring an account to learn.** The app on your computer needs none, and your library is a
  file on your disk. The phone app opens a Terramentor site, which has accounts. Syncing between
  devices will be optional.
- **Tracking how you use it.** In the app on your computer: no ID, no record of what you do, no
  crash reporting. An installed app shares [anonymous statistics](docs/SECURITY.md#anonymous-statistics), and a switch turns that off.
  [SECURITY.md](docs/SECURITY.md#checking-what-leaves-your-computer) shows how to check this yourself
  with a packet capture.
- **Gamification.** No streaks, points or leaderboards. The measure is whether you can prove you
  know the material ([CoreIdea.md](docs/CoreIdea.md)).
- **Rationing learning.** No daily lesson limit, no locked topics, no feature held back to sell
  an upgrade.
- **Lock-in.** Courses export as files, decks as Anki packages, and the database opens in any
  SQLite tool.
- **A cloud-only version.** If Terramentor runs on a server for people who cannot install it, it
  is the same app. Under the AGPL, anyone who runs a modified copy for others over a network
  must offer those people its source.

## Where help counts most

Read the interface in a language you speak natively and fix what sounds wrong: one file per
language, see [docs/I18N.md](docs/I18N.md). For anything bigger, open an issue first so two
people do not build the same thing.
