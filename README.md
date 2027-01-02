<p align="center">
  <img src="brand/terramentor-wordmark.png#gh-light-mode-only" alt="Terramentor" height="56">
  <img src="brand/terramentor-wordmark-dark.png#gh-dark-mode-only" alt="Terramentor" height="56">
</p>

<p align="center"><b>Learn anything, from scratch to proven mastery. AI gets better, so do you.</b></p>

<p align="center">
  <a href="https://learn.terramentor.com/site/sign-up"><b>Start in your browser</b></a> ·
  <a href="https://github.com/ValeraZSD/terramentor/releases/latest">Download</a> ·
  <a href="#install">Install</a> ·
  <a href="docs/GETTING_STARTED.md">First steps</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="https://github.com/ValeraZSD/terramentor/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/ValeraZSD/terramentor?style=flat-square"></a>
  <a href="LICENSE"><img alt="AGPL-3.0" src="https://img.shields.io/github/license/ValeraZSD/terramentor?style=flat-square"></a>
  <a href="docs/SECURITY.md"><img alt="on your computer: no account needed, no tracking" src="https://img.shields.io/badge/on_your_computer-no_account_needed%2C_no_tracking-blueviolet?style=flat-square"></a>
  <img alt="Windows, macOS and Linux" src="https://img.shields.io/badge/platform-Windows_%7C_macOS_%7C_Linux-informational?style=flat-square">
</p>

Tell Terramentor what you want to learn and by when. AI drafts the course and writes every
lesson, diagram and question. Terramentor plans the course against your deadline, asks you to
prove each topic rather than tick it off, and makes sure you remember what you learn.

There are two ways to use it:

- **In your browser**, on a computer or a phone, with the AI included:
  [make an account](https://learn.terramentor.com/site/sign-up), from age 18. No bank card needed.
- **On your own computer or server**, with an AI model you choose. The app is free and needs no account.
  The model is paid per use under your own key, covered by a ChatGPT Plus or Pro plan you already have,
  or run on the computer itself.

The app on your own computer runs on Windows, macOS and Linux, and opens in your phone's browser once
you [pair the phone](docs/INSTALL.md#from-your-phone). The interface comes in twenty languages
(twenty-five in the nightly builds).

![From an empty library to a marked answer: a short course on standing waves is drafted, its first lesson opens, the lesson's standing-wave animation plays, and a question is answered and marked.](docs/screenshots/hero.webp)

> "Terramentor is what I had hoped NotebookLM would be. It feels like the right way to learn
> things through AI."
>
> *Floris Vrij, IT student*

> "I really like to use Terramentor, because it's extremely customizable and it wraps a whole
> course around a few given sources."
>
> *Wieger Jacobs, software developer, learning Korean and x86 assembly with Terramentor*

Terramentor has been in development since March 2026 and open source since September 2026. It
is a whole learning system built around today's AI models, on methods with strong research
records: testing yourself, feedback on every answer and reviews spaced out over time. The goal is
the best possible affordable way to study and learn, staying open source and built with the
security and privacy of your data in mind. It aims for a
[stable release](https://github.com/ValeraZSD/terramentor/releases/latest) every week, with nightly
builds in between and fixes for what the learners who use it report.

## How it works, and why

A chatbot explains anything you ask, and the AI companies' study modes add quizzes and
flashcards, but their own pages describe no reviews timed so you remember what you learned and no
check you must pass before a topic counts. Anki times the reviews, once you have written the
cards or found a deck. Terramentor runs the whole loop. Each step below says what it does and,
where there is research behind it, what that research found. The pictures come from one physics
course; the Atlas shows a library of nine.

### Discover

Describe what you want to learn and the model drafts a course: phases, then topics, each with an
overview, in your language. Add a book or your notes and the course follows their chapters, and
its lessons draw on their pages. The draft runs in the background, and you can start the new
course as soon as its first lesson is written; Today and Study show the lessons still being
written. Material can be any mix of files and links (a page, a PDF, a YouTube video). The size is
yours to pick (Short, Medium or Long) or the model's on Auto: a small source with a plain goal can
become a short course of a few topics with no dates, and anything bigger is built in phases. You
can also import a course file, an Anki deck or a word list, which becomes a deck of flashcards.

### Plan

Give it a start date, a deadline and the days of the week you study. Your pace is measured
week by week against what the date needs, and after your first two weeks of study the course's
header says in one line whether you will make it. Open the plan to see the topics you have done
since the start as a line, carried on at your recent pace to where it lands against your date,
and what to do if it slips: plan a set number a week, study only the topics that fit, or move
the date.

<p align="center"><img src="docs/screenshots/plan.webp" width="520" alt="A course's plan: the verdict, a strip from the start to the date, the topics done so far as a line carried on at the recent pace, and the start date, deadline and study days."></p>

### Study

The home page is a stream, one course at a time: lessons in short parts, a question after each
part, flashcards, and questions from earlier topics so you remember them. Diagrams, charts and animations are
written by the model as code and checked before you see them, and an animation is drawn ahead of
time and waits under Play. Under each part you can explain it back in your own words, and an
unclear explanation gets a question back before it is marked. A topic learned by looking, such
as a style of building or a bird, comes with real photos from Wikimedia Commons, practice in
telling them apart, and photo flashcards. The assistant, open beside any
screen, teaches the topic in front of you, answers from your own files, looks at a photo or a
document you attach, and can change a course for you, its outline included: it shows the change
first, and Undo takes it back. On a photo or a screenshot you attach, it can highlight the part
it is talking about, and it finds what was said in your earlier chats. Select a word or a
phrase in a lesson and Explain gives its meaning beside it; a short term can be kept as a
flashcard.

Being asked about what you just read makes it stick better than reading it again, and more so
when each answer comes with why it is right or wrong; both have strong research records.

![A lesson on total internal reflection whose animation turns one ray in glass from refracting out into the air, through the critical angle of 41.8°, to total internal reflection at 60°.](docs/screenshots/study.webp)

### Prove

A topic is proven when you pass its mastery check, written from the topic's lessons once they are all written (an outline
check you already answered stays among its questions), or from its outline when you take it earlier or already know the topic (choices,
numbers you work out, answers you type, steps you put in order, a sentence or an equation you
build from pieces; code if you ask for it, with Python and JavaScript run against tests on your
own device), or when you work an exercise on paper, photograph it and have it marked. A typed
answer that gets one part of two right is marked Partly right. Before you see a question with
one right answer, the model answers it again without the answer key, and a key it disputes is
thrown out, as is a question the lessons did not teach. That catches slips in the key before a
question reaches you, not a misconception the model holds both times. You
can always skip a topic; it then stays marked as skipped, not as known. A pass mark before moving
on has a weaker, more mixed research record than testing and feedback; Terramentor keeps it so
that a topic counts only once you have answered for it.

![A passed mastery check, 8 of 9, with the one wrong answer shown beside the right one and explained.](docs/screenshots/prove.webp)

### Remember

The words and terms a lesson teaches become flashcards (the app writes up to 12 a topic on its own), and they come back at intervals timed so you
remember them (scheduled with FSRS-7, the newest FSRS, and fitted to your own reviews once there
are enough of them). Reviews spread over days beat the
same reviews crammed together, by a wide margin in the studies below.
Every two weeks or so a course offers a look back: ten questions from across it, and a topic you
miss comes back as a question the next day you study. In the weeks before an exam whose date cannot
move, or one you have described, the offer is a full mock exam: the course's own questions on
screen, or a past paper you add, with an exam clock if you want one.
Anki decks come in with their media and review history. They go back out as `.apkg` with the
interval and due date each card has earned: a card already overdue is due on the day you export,
and a card not yet scheduled a day or more ahead goes as new.

![A flashcard review: the seven base SI units, with four rating buttons and the next interval on each.](docs/screenshots/remember.webp)

### The atlas

Every topic in your library on a map, or on a planet you can turn, placed by what it is about
rather than which course it belongs to. Each region is a country, stronger in colour the more
of it you have proven, in one colour or a colour per course. Zoom in and it opens into cities, one
per topic, each with a circle: empty before you start, half full while you study, full once you
have proven it. Pick a course and it replays the order you finished its topics in,
and can save the replay as a video or a GIF. The list beside it opens with up to three topics to study next,
each close in meaning to one you have finished. Drawing it takes an embedding model, a second,
small model that groups topics by meaning ([where to get one](#the-model-is-the-teacher));
everything else works without it.

The clip shows nine example courses taking their own colours, then Physics replaying its 14 finished topics in order:

<picture>
  <source type="image/avif" srcset="docs/screenshots/atlas-replay.avif">
  <img src="docs/screenshots/atlas.webp" alt="A library of nine courses as named territories on a planet, stronger in colour where more is proven, beside a list of regions that opens with three topics to study next.">
</picture>

### Built like a course, not a chatbot

Trials of AI in teaching are mixed: students given a plain chatbot for maths practice leaned on
it and did worse on the exam after, while trials that built the AI into set lessons found gains
from 0.06 to 0.63 standard deviations, two of them against pupils who had no extra lessons at
all. Terramentor is built like the set lessons. The model writes the lessons, the questions and
their answer keys before you start. The app itself, with no model involved, decides what you see
next, the pass mark and when each review is due. A model marks typed and photographed answers,
and nothing said in the chat counts as proof. None of these studies tested Terramentor itself.

<picture>
  <source media="(min-width: 1170px)" srcset="docs/evidence/effect-sizes-wide.svg">
  <source media="(min-width: 584px) and (max-width: 767.98px), (min-width: 848px) and (max-width: 1169.98px)" srcset="docs/evidence/effect-sizes-medium.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/evidence/effect-sizes-dark.svg">
  <img src="docs/evidence/effect-sizes-light.svg" alt="Bar chart of effect sizes from research studies. Techniques the loop uses: testing instead of rereading 0.50, quizzes in classrooms 0.50, feedback 0.48, tests spread over time 0.74, a pass mark before moving on 0.29 on standardised tests. Tutoring: human tutoring 0.29, an AI tutor given worked solutions 0.63, AI maths practice in Ghana 0.36, AI in guided sessions in Nigeria 0.24, an AI maths coach 0.06 per school year, an AI assistant offered in university courses minus 0.29, not statistically significant. The last four are working papers or preprints.">
</picture>

The studies behind each step, and what the AI companies' own study modes offer, are in
[Why it works](docs/WHY_IT_WORKS.md).

## The model is the teacher

In the browser version the AI is included. This section is about the app on your own computer, where
you choose the model.

Lessons and questions are written by the model you connect, pitched at what you told it about
yourself. Switch to a newer model and the next lessons are better, with no app update.

A hosted model is the right choice for most people; a model on your own computer teaches well
with 24 GB of video memory or more, while one that fits an 8 GB card writes weaker lessons, slowly. A lesson is written once and kept, so you pay for writing it,
never for reading it again, and the provider's dashboard shows what you have spent.

Settings → AI & Models connects any of these; the welcome screens offer all but the ChatGPT plan:

- **OpenRouter**: **Connect OpenRouter** signs you in at openrouter.ai and brings back a key you
  own, for models from every major lab on one account.
- **ChatGPT**: sign in and use your own ChatGPT Plus or Pro plan, with no key.
- **Your own key** from Anthropic, OpenAI, Google, DeepSeek, Z.ai, Alibaba (Qwen) or Moonshot AI
  (Kimi).
- **Your own computer or server**: Ollama, LM Studio, llama.cpp, or any address that speaks the
  OpenAI API.

The embedding model the atlas needs also searches your files by meaning; without it, that search
goes by keywords. On OpenRouter the app picks one for you, on Ollama it uses `nomic-embed-text`,
and on another endpoint you choose one it offers under Settings → AI & Models. A ChatGPT plan and
Anthropic serve none, so with those the embeddings can run on Ollama.

Without a model you can import a course file or an Anki deck and study its saved lessons,
questions and flashcards. To get a course with no key at all, open **New course → Import a
course → Or make a course with an external chatbot**: copy the prompt into a chatbot you already
use and paste its reply back. The course arrives with its outline, an overview of each topic and
links to read, and a second prompt per phase writes a reading for each topic. Writing questions,
flashcards, lessons and visuals, and the assistant, take a connected model.

## Your data

In the browser version, your library is kept on a server in Germany. Nothing from it
goes to the AI until you allow it. After that, the text and pictures an AI task needs go to Anthropic
in the United States. To look things up, the server sends short searches to DuckDuckGo, Wikipedia,
GitHub or Wikimedia Commons, and a search can hold words from your question, course, files or About
you. The [privacy policy](https://terramentor.com/privacy) has the details. The rest of this section
is about the app on your own computer.

Your library is one SQLite file on your own disk, with a folder beside it for documents and card
media. Without sync, this project never receives it. From version 2.0.1 the app you install
shares [anonymous statistics](docs/SECURITY.md#anonymous-statistics), such as whether it is
in use and on which system, to help us improve it. You can turn this off in Settings, and in most EU and EEA countries
the app asks you first. If you turn sync on, the server you connect to keeps a copy of your
library and can read it: `learn.terramentor.com`, which this project runs, or another one you choose. Apart from that, what leaves the machine is what a lesson or an answer needs, sent to the model provider you chose, and web pages: searches for reading on a
course's topics while it is drafted, photos from Wikimedia Commons for the topics learned by
looking, and a topic's links read when its lessons are written (all three on by default, three
switches in Settings → AI & Models), and the search terms the assistant writes when an answer
needs something looked up or a photo shown (on in a new library, one switch in Settings → Web & research).
From 2.1.0, when you press Make the deck on a deck the assistant proposed, its words are looked up on Wikimedia
Commons for photos or recordings.
Talk with the tutor and the screen teacher, off until you turn them on, connect to Google with your own Gemini key. [SECURITY.md](docs/SECURITY.md) lists every outbound connection.

## Accessibility

You can study, review cards and answer questions with only a keyboard, and NVDA reads a card
review, a quiz and maths. Any list or card you can drag also moves from the keyboard. Settings
→ General → Text & interface size makes everything up to 160% of its usual size, with larger text
and buttons beside it, and Settings → Accessibility holds contrast, motion, text spacing, a reading line,
reading aloud, time limits, confirming before an answer is graded and the single-key shortcuts. The target is WCAG 2.2 AA; [docs/ACCESSIBILITY.md](docs/ACCESSIBILITY.md)
says how that is tested, gives the status of each criterion, and how to report a barrier.

## Install

**Desktop.** Download the zip for your system from the
[latest release](https://github.com/ValeraZSD/terramentor/releases/latest), unpack it and start
`Terramentor.exe` (Windows), `Terramentor.app` (macOS, Apple Silicon) or `./terramentor.sh`
(Linux). There is nothing else to install. On Windows, the `-setup.exe` beside the zip installs
it for your account instead (no administrator) and opens course files by double-click. The launcher
is unsigned, so Windows asks once (*More info → Run anyway*). On a Mac, drag `Terramentor.app` into Applications first; if macOS
blocks it the first time, open *System Settings*, then *Privacy & Security*, and press *Open Anyway*.
Every release has a `SHA256SUMS` file with the SHA-256 hash of each download, so you can check
one before you open it: `certutil -hashfile <file> SHA256` on Windows, `shasum -a 256 <file>` on a Mac,
`sha256sum <file>` on Linux.

**Docker:**

```bash
curl -O https://raw.githubusercontent.com/ValeraZSD/terramentor/main/docker-compose.yml
docker compose up -d
```

Then open <http://127.0.0.1:3001>.

**From source** (Node.js 24.7 or a later 24 or 25 release; CI tests on 24):

```bash
git clone https://github.com/ValeraZSD/terramentor.git
cd terramentor
npm ci
npm run standalone
```

Then open <http://127.0.0.1:3001>.

Updates, the Docker password and phone access are in [docs/INSTALL.md](docs/INSTALL.md). The
interface comes in twenty languages, Arabic and Persian right to left; the nightly builds have five
more, Hebrew among them ([docs/I18N.md](docs/I18N.md)).

## Documentation

- [First steps](docs/GETTING_STARTED.md): a five-minute tour.
- [Install and update](docs/INSTALL.md): desktop, Docker, from source, phone access, upgrades.
- [Why it exists](docs/CoreIdea.md): what this is for, and what it is not.
- [Why it works](docs/WHY_IT_WORKS.md): the research behind the loop, and its limits.
- [MCP server](docs/MCP.md): let Claude Code, Claude Desktop, VS Code or Cursor read your
  library and tell it how you answered. Where that app can show it, you take the mastery check
  or a card review right in its window.
- [Architecture](docs/ARCHITECTURE.md): React and TypeScript, Node and SQLite, and why. Start
  here to contribute.
- [Technical reference](docs/TECHNICAL_DOCUMENTATION.md): schema, engines, API.
- [Security](docs/SECURITY.md): threat model and every outbound connection.
- [Accessibility](docs/ACCESSIBILITY.md): what is tested and the WCAG 2.2 report.
- [Contributing](CONTRIBUTING.md), [Roadmap](ROADMAP.md), [Changelog](CHANGELOG.md).

Found a wrong lesson or a bug? **Settings → Library & about → About → Report a problem** fills in
GitHub's form for you to check and send.

## Licence

Copyright © 2026 Valerii Kozhevets (ValeraZSD). **AGPL-3.0-or-later**, see [LICENSE](LICENSE);
third-party code is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The running app
links to its own source under Settings → Library & about → About.

**What you make is yours.** The licence covers the app's code, not what you make with it. Your
courses, cards and notes, and the files you export (`.studyvault`, JSON, `.apkg`), belong to you:
keep them, share them or sell them, on any terms you choose. Material you brought in from someone
else (a book, class notes, a deck) keeps its own owner and licence, a photo or recording from
Wikimedia Commons keeps its author's licence and credit, and text a model wrote falls
under your model provider's terms and your country's copyright law. You may say a course was made
with Terramentor; you may not sell it as an official Terramentor course or use the name and logo as
its brand ([TRADEMARKS.md](TRADEMARKS.md)).

This project is tested with BrowserStack.
