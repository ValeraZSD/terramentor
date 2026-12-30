# Getting started

A five-minute tour of the study loop: **Discover → Plan → Study → Prove → Remember**. The words
it uses are defined in the [glossary](#glossary) at the end.

## Before you start

**Install.** Download the zip for Windows, macOS (Apple Silicon) or Linux from the
[latest release](https://github.com/ValeraZSD/terramentor/releases/latest), unpack it into a folder where it can stay (not Downloads) and start
it; it carries its own runtime, so nothing else is installed. Its window is drawn by a
Chromium-family browser already on the computer (Edge, Chrome and the like); with none, it opens
in your default browser as a tab and works the same. The steps for each system, and
where your data is kept, are in [DESKTOP.md](DESKTOP.md). Docker and running from source are in
the README's [Install](../README.md#install) section.

**What a model costs.** The app is free; the model is paid to whoever runs it. With a hosted
model you pay the provider per use, under your own key, or use a ChatGPT Plus or Pro plan you
already have. What you spend depends on the model, the subject and how much you study. A lesson
is written once and kept, so reading it again costs nothing, and the provider's dashboard shows
what you have spent.

**What a local model needs.** A model on your own computer costs nothing per lesson. The open
models that teach well want 24 GB or more of video memory, or a large amount of system memory,
where they run more slowly. A typical 8 GB graphics card runs smaller models, which write weaker
lessons, more slowly. For most people a hosted model is the quicker start.

## The welcome screen

A new library opens on two or three short steps, and then on **New course**:

1. **Language and theme.** Later, Settings → General → *Background pattern or photo* puts a pattern
   behind the pages, a design of your own made from shapes (*Your design*), or a photo of your
   own (*Your photo*). In the desktop app this step also offers **Start when I sign in**, off
   unless you tick it. On Windows the app then runs in the background from sign-in, so your phone
   can reach it; on macOS and Linux it opens its window, and stays reachable after you close it
   only with **Keep running in the background** on as well. It is the same switch as Settings →
   Library & about → *This computer*.
2. **About you**: what you do and what you already know, in one optional field. It is sent with
   your lesson and chat requests, so both are more personal from the first course on, and your
   answers shape the app further as you study. Skip it, and Today asks once more after your first
   lesson, on a card you can close for good. Write or change the text at any time in Settings →
   Learning → *Learner profile*.
3. **A model.** The model writes every lesson, diagram and question, so this is the step that
   matters. **Connect OpenRouter** signs you in at openrouter.ai and brings back a key you own
   (you can cap or revoke it there); or paste a key for OpenAI or another OpenAI-compatible
   service; or point it at a server on your own computer (Ollama, LM Studio, llama.cpp), which
   teaches well with 24 GB of video memory or more. Then pick a model from the list: a recent one from
   a major lab, and a fast, low-cost one is enough for most subjects. On a server whose owner
   has already chosen the model, this step is left out.

**New course** offers two ways: **Create a course**, where you name what you want to learn and
press **Create with AI** (a goal is optional), or **Import a course** from a course file, an Anki
deck or a word list.

Every step can be skipped, and Settings changes any of it later. Skipping the model step means
the app opens your courses, lessons and flashcards but writes nothing new until a model is
connected. Until your first lesson is written, Today shows a **Start here** card with the one
next step: with no course yet, its button opens the New course form. When no model can write a
course (none connected, AI switched off, or the chosen model not answering), the card's main
button is **Open the sample course**, beside **Create a course**: a short course on how memory works, with lessons, questions
and flashcards that all work without a model. After that, the *Getting started* checklist at
the top of the feed is the short version of this page: five steps, each ticked by doing the
thing, and a step whose place is on Today has the button that takes you there (**New course**,
**Choose a date**, **Go to the lesson**, **Go to the question**, and **Go to the check** or
**Take the check** once a lesson is read).

## The feed

The home page, **Today**, is a **learning feed**. The app decides what comes next and you scroll;
a course or a single topic streams the same way from its own **Study** button. Today takes one
course at a time, under that course's name: its lessons, questions and cards, then the next
course once this one's share of the day is done. The line at the top (*4 topics for today*) opens
the day's plan: the topics by course, in the order they are taught, and the cards to review.

Cards come in a few kinds:

- **Lesson**: a short piece of teaching for the topic you are due to study. Long topics arrive as
  several parts, in order. Under a part, *Explain it back in your own words* asks you to say what
  it is about and why it works; the model marks it, and an unclear explanation gets a question
  back before its verdict, as a short chat.
- **Question**: a check right after the lesson. Answer it; being wrong is useful information, not
  a penalty.
- **Flashcard**: a spaced-repetition review of something you learned earlier.
- **Recall**: a question from a topic you did well on earlier, brought back so you remember it.
- **Paper practice**: near the end of a topic, an exercise to work by hand. Photograph the page and
  it is marked against a rubric, or mark it yourself. It can be switched off in Settings →
  Learning.
- **Checkpoint**: the end of a topic, where you can complete it or take its mastery check.

Overdue work is served first. After three days or more without studying, or after days off, a large
pile of reviews is spread over the coming days by itself: each day's share holds the cards that have
waited longest, and new cards wait until the pile is done. You can choose how fast. A phone away from
your computer starts this only if all your courses are downloaded on it, finished and archived ones
too.

You can also enter days off, such as a holiday. Reviews wait on those days, and topics are planned
around them, unless they cover every study day a course has left before its deadline.

A topic learned by looking (a style of building, a bird, a painter's work) comes with real photos
from Wikimedia Commons, each with its author and licence, shown in its lessons. The course's
**Tell them apart** tool practises naming what each photo shows, and the photos become
flashcards. A course made
before photos existed offers **Find photos** among its tools.

## Courses and the tree

A **course** is one learning goal: a subject, an exam, a skill. Open one from the Courses tab.

Inside, topics form a tree. Two rules are worth knowing:

1. **A leaf is what gets proved.** A leaf is a topic with no sub-topics under it. Parents just roll
   up their children's progress.
2. **Notes are material, not structure.** A topic can carry note children (readings, worked
   examples) and still be a leaf. Notes are never scheduled and have no status of their own: they
   are what the topic is *made of*.

Deleting a course, a topic, a note, a card, a quiz or a link moves it to Settings → Library &
about → *Recently deleted*, from where it comes back with everything you studied in it.

**Courses** shows every course you are studying as a card: its name, how many topics you have
finished and how many of its flashcards you have met (a deck shows only its cards), how far along it
is, and **Study**. The **⋮** menu on a card holds the rest, such as its plan and its export. One line
above the cards says how many courses are behind schedule; open it to see which. Finished and
archived courses have their own views.

The percentage on a card is how much of the course is done, so it can differ from the share of
topics you have finished:

- A finished or skipped topic counts in full.
- An open topic counts by the share of its flashcards you have reviewed at least once. Without
  flashcards it counts once you finish it.
- A topic with a full overview, a note or questions weighs one. A topic that is only flashcards
  weighs as many as it has cards, so 50 cards weigh as much as 50 other topics.

For example, 6 of 41 topics finished is about 15%. The card can say 13% when one of the open topics
is six flashcards you have not reviewed yet, and more than 15% once you have reviewed cards in the
open topics.

**New course** first asks whether to create a course or import one. **Create a course** asks for
a name, what you want to learn, and optionally its material: any number of files and links (a web
page, a PDF, a YouTube video), mixed. When you leave the name, the tile beside it takes an icon and
a colour that fit it; press the tile to choose your own. The **Size** row starts on **Auto**, where the model judges
the size from the name, the goal and the material: a small source with a plain goal usually
becomes a short course of a few topics with no dates; anything bigger, any material over about
40,000 words, and any run whose size or short course the model could not write, becomes a full
course in phases. **Short** (3 to 12 topics on one level), **Medium** (about 12 to 24 topics in 2
or 3 phases) and **Long** (more, in phases) set it yourself; Short still becomes phases when the
material is too long for one level. For a
full course the model drafts the whole curriculum; with files, the course follows their chapters
and each lesson draws first on the pages its topic came from. When your goal does not say which
parts of a file you need, the app shows them with its own choice ticked, and goes on with that
choice if you do not answer within ten minutes. **Parts of your files** changes the choice at any
time later, and Undo takes a change back. Lessons are written in your language unless
you pick another, and a course that teaches a language is explained in yours. The draft runs in the
background. Its screen is your own globe: each new topic lights up on the land, next to the topics
of your other courses it is closest to in meaning, under a count of the topics written and the time
left (without an embedding model, a list of the phases stands there instead). **Outline** lists the
topics, and its **Activity log** every stage. Closing the screen does not stop the draft, and the
task bar at the bottom of every page shows how far it has got. You can start studying as soon as
the first lesson is written (the draft's screen offers **Start Studying** then); Today and the course's Study show
a lesson still being written in its place, and it appears there when it is ready. Up to three drafts run at once on a
hosted model; on a model running on your own computer the next one waits its turn. A course file
(`.studyvault` or JSON) or an Anki deck is opened with **Import a course**, the dialog's other first choice.

## Scheduling and pace

Set a start date and a deadline with **Set dates** in the menu of the course's card (or **Set
Schedule** at the top of the course, **Plan** on a phone), and the app lays the open topics out over your study days.

The app then judges the date against **your own pace**: the topics (in a card deck, the new cards)
you closed each week across all your courses, your recent weeks and your best month. One word
says how it looks: *on pace*, *under pace*, *tight*, *out of reach*, or *learning* while it has
under two weeks of your record. Once it has four weeks of your record it can name a range of
likely finish dates, never a single one, because a pace that comes in bursts cannot give
one. From two weeks on, courses with dates share your weekly pace (topics and cards counted
apart), the nearest date first; a course that cannot make its date takes the rest of the week,
and later or undated courses counted the same way (topics, or cards) wait. A paused course
takes no share.

**Open plan** shows that verdict with a chart of your weeks and what you can do about it:

- **Study only the topics that fit**: when they cannot all fit, choose in the outline what to study
  and skip the rest.
- **Plan your weeks**: lay the open topics out on your study days, up to the date.
- **Check what you already know**: a quick check across the course. A topic you already know gets a
  head start: a short review, then its mastery check.
- **Move the date**: only for a date you set yourself.

Tick **Exam date, cannot move** for a date that is not yours to change, and save. The app then never offers
to move it, the date is locked, and there is no **Remove schedule**. Take the tick off to change the
date; **Remove schedule** is back once you save.

## Proving it: the mastery gate

A topic's last part ends on a card that says in one sentence how the topic stands, and offers its
**mastery check**: a short quiz on that topic alone. Passing it completes the topic.

Three modes, in Settings → Learning → *Proving a topic*:

- **Just track**: the card offers **Complete topic**, and no check.
- **Ask me**: until the topic is proven, the check leads and **Mark done without the check** sits
  beside it. A topic closed that way says *Completed, but not proven yet* and keeps the check on offer.
  Once it is proven, **Complete topic** is the only button.
- **Require proof** (the default, marked *Recommended*): completion needs proof.

**Skip** is available in every mode. Skipped means *"I moved on without proving it"*: it counts as
closed for progress and pace, but it is tracked separately from a verified completion. The point is
that the app never has to lie to you about what you actually know.

A typed answer to a question that asks for two things, right on one and silent on the other, is
marked **Partly right**; it is scored as a miss.

Got a question wrong? On the review screen every missed answer offers **Teach me this** and a video
search, so you can close the gap without leaving the app. Once your answers show it, the course page
names the topics you are weakest in, and **Practise these topics** asks ten saved questions from
them.

A topic's panel shows **What the app thinks you know** about it and the answers that estimate
rests on; its **Questions and cards** tab holds everything it can ask you.

## Remembering: reviews and recall

Learning something once is not knowing it. Three mechanisms fight the forgetting curve:

- **Flashcards**, scheduled by **FSRS-7**, the newest FSRS. Rate a card by how hard it was; easy cards come back in
  weeks, hard ones tomorrow, and "Again" means minutes. The scheduler fits itself to your own
  review history once there is enough of it. Each course has its own **Recall target** (90%
  unless you change it): a higher one brings its cards back sooner and asks for more reviews.
- **Recall cards**: saved questions from topics you did well on and have not practised for a
  while. They open the feed as a short round, one question per topic, starting with the hardest
  one you have answered right before. Answering one refreshes both the estimate and the timer.
- **Look back**: every two weeks or so, or when you have just finished a part of a course, the
  stream opens with an offer of ten questions from across the course, the topics you practised
  longest ago first, mixed so that two on one topic follow each other only when there is no
  other way, or when nearly all come from two topics. It has no clock and no pass line, and it shows the right answers at the end.
  A topic you answer wrong (here or on a mock exam) comes back as a recall card the next day you
  study, until you answer it
  right. In the three weeks before an exam whose date cannot move, or one you have described, the
  offer is the full mock exam instead. **Not now** puts it off until the next one. A card deck has none: its reviews already
  mix every card.

This is what makes the plan cumulative instead of a checklist you sweep once and forget.

## The Vault, short courses, and the assistant

Ways to bring things in, and to ask about them:

- **The Vault**: upload PDFs, notes and documents to a course. They are indexed and searched when
  the AI answers questions about that course, so the assistant and the lessons work from *your* material, not only
  its own knowledge.
- **Short courses**: when **New course** is given a small source (an article, a video, a short
  document) and a plain goal, the model may judge it a short course: three to twelve topics on one level, written
  from that material. It joins the feed and your reviews the same day, with no dates to set, and
  its page shows its topics as one list. A single fact you want to
  keep goes in as a card on the topic it belongs to: ask the assistant for one.
- **The assistant** (the speech-bubble icon, at the bottom right on a phone and the top right on a wider
  screen, press **a**, or **Ask the assistant** in a topic): it
  sees every course at once. Ask what to do today, what to drop when you are behind, or about
  whatever is on screen; with a topic open it knows that topic, your notes on it and its
  documents, and teaches it. It can look up a course's progress for itself and read the documents
  in your library page by page. It can prepare a mastery check, a flashcard, a short course
  from a link, a list of words to learn (up to 100, without the ones you have, made into a new
  deck), a deck on any other subject (up to 100 cards, or up to 50 with a free photo as the
  question or beside the answer: "40 European birds, with photos"), a change to a course (its name, colour, description, a topic's title) or to its
  outline (topics added, moved, described anew, removed or skipped, each step listed under its
  section first), or a problem report, but nothing is added, changed or sent until you press the
  button under its answer, and a change can be undone. A topic you have started or studied, or
  that holds your notes, answers, chats, documents or a practice set the app wrote for it, is
  skipped rather than deleted (one you already finished stays as it is); anything else it removes, saved links and cards included, comes
  back with Undo. Two texts that read best next to each other (a sentence and its translation, a
  sentence before and after a fix, the same code in two languages) it shows in one card, side by
  side (one above the other on a phone), each with its own Copy. The words a fix changed are
  marked, and an arrow shows which text was made from which: a fix or a translation you asked
  for gets one, two versions that are both right do not. When it names a topic, the pair can be
  kept as a flashcard. The **+** beside the box attaches a file, a photo or a screenshot (or drop
  or paste one onto the panel), and the model looks at it itself. **New chat** starts a fresh
  conversation; the clock icon lists the earlier ones, with a search field above them that
  finds a conversation by its words. Ask about something said in an old chat and the assistant
  looks there itself.
- **Explain**: select a word, a phrase or a formula in a lesson and press **Explain** for its
  meaning beside it; a short term can then be added as a flashcard.
- **Word lists**: **New course → Create a course → Or make flashcards from a word list** takes a
  word list (one word per line, or a word and its translation), typed, pasted or opened from a
  .csv, .tsv or .txt file, and makes it a deck; **Import a course** opens such a file the same way. The words a lesson glosses,
  and the key terms of any other lesson, come back as flashcards on their own, up to 12 a topic.

All of it is written by the model you connected on the welcome screen; change it in Settings → AI
& Models. Your library itself stays on this machine unless you turn on sync.

## What to do next

1. Go to **Courses**, press **New course** and describe what you want to learn.
2. Give it a deadline: **Set Schedule** at the top of the course.
3. Come back to the feed tomorrow.

## Glossary

The words the app and these documents use, each in one place.

- **Course**: one learning goal, such as an exam, a subject or a deck. The technical documents and
  the course files call it a *project*.
- **Phase**: a top-level part of a course's tree, planned as one block of the schedule.
- **Section**: any entry in the tree that has topics under it. A deck's rows are sections too.
- **Topic**: an entry with no topics under it; the unit that is taught, scheduled and proved.
  The technical documents call it a *leaf* (a *work leaf* when the distinction from a deck's
  page-sized slices matters).
- **Note** (*Material*): reading attached to a topic, such as a worked example. A note is part
  of its topic, never a topic of its own, and is never scheduled.
- **Overview**: the short text that introduces a topic, usually written by the model.
- **Lesson part**: one card of a topic's lesson. A long topic is taught as several parts, shown
  as "Part 2 of 4", and Today marks how many parts you have read. A finished topic keeps its
  parts as they were taught; its details open them from a *Lesson in N parts* row.
- **Question**: a check in the feed right after a lesson part. Practice only; one answer never
  closes a topic.
- **Mastery check**: a set of questions drawn from a topic's bank, which is written from the
  topic's lessons once they are all written; one taken earlier, or on a head start, is written
  from the topic's outline and, once answered, stays in the bank. Passing it is what makes the
  topic **proven**.
- **Proven, done, skipped**: proven means passed a mastery check (or the evidence reached the
  same bar); done means closed; skipped means closed without proof, and stays visibly different.
- **Recall question** (a *Recall* card in the feed): a question from a topic you did well on and
  have not practised for a while, brought back so you remember it. The code and the
  technical documents call them *ghost questions*.
- **Flashcard**: a card reviewed on the FSRS-7 schedule; "Again" brings it back in minutes.
- **Head start**: a topic the placement check or another course suggests you already know. It
  is taught as a shorter review and offers the mastery check first; it never counts as proof.
- **Pace**: the topics (or new cards) you close each week, across all your courses; a date is judged against it.
- **Short course**: a course of three to twelve topics on one level, made when the model judges the input small, never scheduled.
- **Vault**: the documents you upload, to a course or to the whole library, which the assistant
  can read; a course's own documents also feed its lessons.
