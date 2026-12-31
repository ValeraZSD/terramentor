# The MCP server

Terramentor ships an [MCP](https://modelcontextprotocol.io) server in `mcp/`. With it, an agent
in another app can read your library before it teaches you, then tell Terramentor how you did.
The other app can be Claude Code, Claude Desktop, VS Code or Cursor. It can see:

- what you study;
- what is due today;
- a topic's lesson text;
- how well you know a topic.

The agent itself can write two things back: a **claim** that you answered one of its questions
right or wrong, and practice it builds for a topic, which Terramentor checks before it counts
([Building practice with your own agent](#building-practice-with-your-own-agent)).

A claim is never proof. A right claim may lift a topic's estimate a little, never past 60%,
and cannot pass the mastery gate; only questions Terramentor graded itself do that (its mastery
check, quizzes and the questions in your study stream, a paper exercise). Card reviews are not
proof either: they keep a topic's estimate fresh but never pass the gate, in the agent's window
or in the app. In an app that can show it, the agent can open that check, or a review of your
due cards, right in its own window, and an app that can ask you to fill in a form gets the
check as one form; see
[The check and the review in the agent's window](#the-check-and-the-review-in-the-agents-window).

The server is a separate program that talks to the running app over its HTTP API. It never
opens the database. Security details: [SECURITY.md](SECURITY.md#the-mcp-server-an-agent-in-another-app).

**What the agent reads goes to its model.** With a cloud model (Claude, GPT, Gemini), the
topic text, mastery figures and outlines it reads go to that company, under its terms, the same
as anything you paste into a chat. Your private notes, your "About you" profile, your settings
and keys are not readable through it.

## What you need

- **The MCP server itself.** It comes with Terramentor: the desktop app's folder and the Docker
  image both carry `mcp/`, and the desktop app's folder carries the Node that runs it. A source
  checkout works too, with Node 24.7 or newer and `npm install` run in it
  ([Install and update](INSTALL.md), "from source"). The app never starts the MCP server; the
  other app does, each time it needs it.
- **Terramentor running.** It runs on `http://127.0.0.1:3001` by default. If the desktop app
  found 3001 taken and chose another port, use the address your browser shows.
- **The API key, if your library has a password.** Find it in Settings → Devices & security →
  API key; if it shows none, press Generate key there. If the library has no password, it
  answers only this computer, and you can leave the key out. An app on another computer
  answers only once it has a password, so set one there first.
- **With the desktop app and no password: the same user account.** The desktop app then answers
  only the account that owns the library, and the MCP server shows it is that account by
  reading the library's `instance.key` (it finds the library the way the app does). Start the
  other app as the same user. If you start Terramentor with `--data-dir`, set `DATA_DIR` to the
  same folder in the server's `"env"`.

### Which command starts it

Every example below starts it with `node /path/to/Terramentor/mcp/index.js`. Use the line for
how you run Terramentor, with the full path to the folder you unpacked or cloned:

| you run | command | arguments |
|---|---|---|
| the desktop app, Windows | `C:/Apps/Terramentor/runtime/node.exe` | `C:/Apps/Terramentor/mcp/index.js` |
| the desktop app, macOS | `/Applications/Terramentor.app/Contents/Resources/app/runtime/node` | `/Applications/Terramentor.app/Contents/Resources/app/mcp/index.js` |
| the desktop app, Linux | `/path/to/Terramentor/runtime/node` | `/path/to/Terramentor/mcp/index.js` |
| Docker (the `terramentor` container of `docker-compose.yml`) | `docker` | `exec -i -e TERRAMENTOR_API_KEY terramentor node mcp/index.js` |
| a source checkout | `node` | `/path/to/Terramentor/mcp/index.js` |

On Windows, write the drive letter and forward slashes; in JSON, doubled backslashes work too.
The desktop app updates itself in place, so the path stays right after an update.

**Docker:** the server runs inside the container and reaches the app there. A library in Docker
has a password once you have set it up in the browser, so it needs the key. `-e
TERRAMENTOR_API_KEY` with no value hands the container the key from the other app's own `env`,
so the key stays out of the arguments. In Claude Desktop, for example:

```json
{
  "mcpServers": {
    "terramentor": {
      "command": "docker",
      "args": ["exec", "-i", "-e", "TERRAMENTOR_API_KEY", "terramentor", "node", "mcp/index.js"],
      "env": { "TERRAMENTOR_API_KEY": "<key>" }
    }
  }
}
```

## The tools

| tool | what it does | changes anything? |
|---|---|---|
| `project_state` | Every course, or one course's outline, with real ids, status, dates and progress | no |
| `find_in_library` | Search courses, topics, saved links and documents for a word or two. Never your private notes | no |
| `get_due` | Today's work in your own day: overdue and planned topics, cards due, deadlines and pace | no |
| `topic_material` | A topic's Overview, Material and the lesson written for it, in parts if it is long. Never your private notes | no |
| `get_mastery` | A topic's estimated mastery, whether it passed the gate, the measured evidence, the claims, and the questions you missed in its last mastery check | no |
| `record_claim` | Record that you answered the agent's question on a topic right or wrong | adds a claim |
| `mastery_check` | Open a topic's mastery check: in the agent's window where it can show it, as one form where it can ask you to fill one in, otherwise a link to the topic in Terramentor | your answers, once you submit |
| `review_cards` | Open a review of the cards due in one course, or in every active one: in the window, or a link | each rating you give |

What a claim does:

- **A right claim** may lift the topic's estimated mastery one small step, up to 60%, or one
  point under your mastery threshold if that is lower: the most a head start from placement or
  a related course gives. Several right claims can add up to that cap and no further; an
  estimate already at it or above stays where it is, and it lifts nothing while a wrong claim has lowered the topic since
  you last answered on it in Terramentor, so a loop of right and wrong claims cannot move a
  topic up and down. The lift is not counted by the mastery gate, now or after later answers.
- **A wrong claim** may lower the topic's estimated mastery, once. Further wrong claims on
  that topic change nothing until you answer on it in Terramentor itself, or the app rebuilds
  the estimate from your own answers (after you report a question as wrong, say). A claim
  never drops the estimate below a head start from placement or a related course while that
  head start stands.
- **Neither moves a topic on or off the review list.** A topic you once answered well comes
  back as a recall question after you leave it alone for a while (14 days by default), and a
  wrong claim does not stop that, even when it takes the estimate under one half. A topic
  that was under one half before the claims stays off the list, however far right claims lift
  it. Once you answer on the topic in Terramentor, the estimate after your answer decides.
- **Neither** ever counts toward the mastery gate.
- **Sending the same `attempt_id` again** records nothing new, so a harness can retry safely.
  The same `attempt_id` for a different answer is refused.

`get_mastery` shows claims apart from the evidence the app measured.

## Building practice with your own agent

Your agent can build a topic's practice instruments: small programs that make practice
questions from a seed, each with its key. The agent writes them on your own plan; Terramentor
runs them in its sandbox, judges them with the same six checks its own builder uses, and saves
them. Ask the agent to "build practice for" a topic.

| tool | what it does | changes anything? |
|---|---|---|
| `build_start` | Open a build on a topic, naming the agent's own model. The answer is the brief: the guide, the contract, the topic and a token | opens the build |
| `build_write`, `build_edit` | Write a draft instrument, or replace one exact piece of it | the build's drafts |
| `build_run`, `build_render` | Make a few items in the sandbox and see them; draw one as you would see it, light and dark | no |
| `build_check` | Checks 1-4: the contract, behaviour over many seeds, the proof rule against blind guessers, the pictures | no |
| `build_submit` | All six checks, then the instrument is saved in the course with its report (three counted submits per instrument) | saves an instrument |
| `build_list`, `build_read` | The saved instruments and the drafts; one of them, or the topic, read again | no |
| `build_finish` | End the build; every draft is saved | saves the drafts |

- **Nothing the agent sends runs anywhere else.** Terramentor runs each draft in its own
  sandbox process, with no network, no files and no clock, and answers with what came out.
- **Checks 5 and 6 run on Terramentor's own connection**, the model chosen under Settings → AI
  & Models → Which model does each job → Checking answers: a ChatGPT sign-in, a local model or
  an API key, under the app's own token caps. They take a model of another family than the one
  the agent says it is: a Claude agent is checked by GPT or Gemini, say. When the only model
  there is of the agent's own family, the checks run on it and each report says "checked by the
  same family". With no model
  connected, `build_submit` runs checks 1-4, says what it needs, and does not count.
- **Each instrument names the model that built it**, as the agent named itself, marked as
  self-reported.
- **One build per topic**, whether the agent or Terramentor itself started it. A build ends with
  `build_finish`, or after 30 minutes without a call; its drafts are saved either way.
- A run or a check that takes longer than one tool call answers "still running"; the agent calls
  the same tool again to wait for it, and the run happens once.

## The check and the review in the agent's window

Ask the agent to check whether you know a topic, or to go through your due cards, and it opens
Terramentor's own screen inside its window:

- **The mastery check** draws its questions from the topic's checked question bank, the same
  draw as the check in the app, passing over any question with a picture or a sound, which only
  Terramentor shows. You answer, move between questions and submit; Terramentor grades it and
  records it exactly as its own check. A pass completes the topic in the same step, so closing
  the window on the result loses nothing.
- **The card review** shows each card's front, then the answer and Again / Hard / Good / Easy
  with what each would schedule. Space reveals, 1 to 4 rate, Z takes the last rating back.
  Terramentor's scheduler handles each card exactly as the review screen in the app does.

While a check is open the agent sees none of it: it is told only that the check opened, and
it never sees a card. Once you submit and Terramentor has graded the check, the agent is told
your score and each question you missed, with your answer, the right one and why, so it can
teach you what you got wrong. Nothing of the questions you got right. The screen passes this
on to an app that hands a screen's updates to its model (MCP lets an app refuse them), and
`get_mastery` shows the last check's either way. One exception: while another check on the same
topic is open, the agent gets the score but not the missed questions, from the form, the screen
and `get_mastery` alike. Once no check on the topic is open, `get_mastery` shows the missed
questions of the newest graded check, so when that other check is graded too, its own missed
questions are the ones shown. Like anything the
agent reads, it goes to the model of the AI app you use, under that provider's terms. After a
review the agent hears how many cards you reviewed.

**The check as a form.** An app that does not draw the screen but can ask you to fill in a
form (MCP elicitation, form mode) gets the whole check as one form: each question with its
own choices (an ordering as one choice per place, an assembly as one per gap) or a line to
type in. Like the screen, a form leaves out questions with a picture or a sound, and it also
leaves out code questions, which need Terramentor's editor; the check is drawn from the rest.
Leave a question blank if you do not know it; a blank counts as wrong, as in the app.
Terramentor grades and records the form as the topic's mastery check, as it does one taken in
the app, and a pass completes the topic. Decline or close the form and nothing is recorded. It
works on both protocol versions the server speaks (2025-11-25 and 2026-07-28).

**Which apps show it.** The screen is an MCP App, an extension of MCP that a client may or may
not draw. One that draws no views and takes no form gets a link that opens the topic, or your
due cards, in Terramentor. Every client connected over HTTP on the 2025 protocol gets the link
too: the HTTP listener keeps no session, so it cannot know that a client draws views or takes
a form. The views were tested in the
[MCP Inspector](#try-it-without-a-model) 2.13. Claude Desktop on Windows does not yet show
these views for servers on your own computer
([anthropics/claude-ai-mcp#1069](https://github.com/anthropics/claude-ai-mcp/issues/1069)).

**How it looks.** It takes the other app's colours and fonts, in light and dark, and fits a
window as narrow as a phone. It speaks the language you chose in Terramentor, or the other
app's language if you chose none. One note is in English in every language: that a card has a
picture or sound only Terramentor plays. Messages from the server, such as errors and what the
agent is told, are in English too.

**Why the script sits inside the page.** A view is one HTML file, delivered as text, with no
address of its own to load a script file from. Its Content-Security-Policy allows exactly the
script and style inside it, by their SHA-256 hashes, and forbids every connection. The other
app may put its own policy in front of the view's (the MCP Inspector does), and the view's
code opens no connection either way. [SECURITY.md](SECURITY.md#the-mastery-check-and-the-card-review-in-the-agents-window)
has the details.

## Claude Code

```sh
claude mcp add terramentor -e TERRAMENTOR_API_KEY=<key> -- node /path/to/Terramentor/mcp/index.js
```

Leave out `-e TERRAMENTOR_API_KEY=<key>` when the library has no password. Add `-s user` to have
it in every project, not only the current folder. Never add it with `-s project`: that writes
the key into `.mcp.json`, a file meant to be committed. Check it with `claude mcp list`, or
with `/mcp` inside a session.

## Claude Desktop

Settings → Developer → Edit Config opens `claude_desktop_config.json`:

- Windows: `%APPDATA%\Claude\`
- macOS: `~/Library/Application Support/Claude/`
- Linux: `~/.config/Claude/`

Add:

```json
{
  "mcpServers": {
    "terramentor": {
      "command": "node",
      "args": ["/path/to/Terramentor/mcp/index.js"],
      "env": { "TERRAMENTOR_API_KEY": "<key>" }
    }
  }
}
```

Quit Claude Desktop completely (from the tray or menu bar, not just the window) and start it
again. If the server does not appear:

- **Node may not be found.** An app started from the dock may not see the `node` your terminal
  sees. Put the full path in `"command"` (the output of `which node`, or `where node` on
  Windows).
- **The log says why.** It is `mcp-server-terramentor.log` in Claude's `logs` folder.

## VS Code

In `.vscode/mcp.json` (this workspace) or your user `mcp.json` (MCP: Open User Configuration):

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "terramentor-key",
      "description": "Terramentor API key (Settings → Devices & security → API key)",
      "password": true
    }
  ],
  "servers": {
    "terramentor": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/Terramentor/mcp/index.js"],
      "env": { "TERRAMENTOR_API_KEY": "${input:terramentor-key}" }
    }
  }
}
```

VS Code asks for the key the first time the server starts and keeps it out of the file. With no
password, leave out both `inputs` and `env`.

## Cursor

In `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "terramentor": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/Terramentor/mcp/index.js"],
      "env": { "TERRAMENTOR_API_KEY": "<key>" }
    }
  }
}
```

Put a key only in the file under your home folder. A project's `.cursor/mcp.json` may get
committed.

## Over HTTP instead of stdio

Every client above starts the server itself over stdio, which is all most people need. If a
client can only connect to a URL, or several should share one server, run it yourself:

```sh
node mcp/index.js --http              # http://127.0.0.1:3002/mcp
node mcp/index.js --http --port 3050  # another port
```

Point the client at `http://127.0.0.1:3002/mcp`. If the library has a password, the client
sends the key itself, as a header:

```sh
claude mcp add --transport http terramentor http://127.0.0.1:3002/mcp --header "Authorization: Bearer <key>"
```

For other clients, use the `"url"` and `"headers"` of their server entry. The listener answers
only this computer. It ignores `TERRAMENTOR_API_KEY`, because a listener holding the key would
hand the library to every program on the computer. For the same reason it does not vouch for
its callers to the desktop app, so with the desktop app it needs a password and the key.
[SECURITY.md](SECURITY.md#the-mcp-server-an-agent-in-another-app)
lists everything it refuses.

## Settings

| variable | meaning |
|---|---|
| `TERRAMENTOR_URL` | Where the app runs. Default `http://127.0.0.1:3001`. |
| `TERRAMENTOR_API_KEY` | The library's API key, when it has a password. Read on stdio only. From 2.1.0, at the default address it is sent only to an app that shows it holds the library's `instance.key`; an address you set yourself is trusted. |
| `DATA_DIR` | The library's folder, when the desktop app was started with `--data-dir`. Read on stdio only, to find `instance.key`. |

The server sends the app your computer's time zone, so "today" in `get_due` is your day.

**If you serve the app over HTTPS** (`.certs/` in the checkout), set `TERRAMENTOR_URL` to its
`https://` address. Node must also trust the certificate: set `NODE_EXTRA_CA_CERTS` to
mkcert's `rootCA.pem`, in the folder `mkcert -CAROOT` prints. A plain `http://` address on
another computer is refused, because the key would cross the network unencrypted.

## When something goes wrong

Each error is the tool's answer, so the agent can tell you what to do:

- **"Terramentor is not running, or this MCP server could not reach it"**: start the app, or
  check `TERRAMENTOR_URL`.
- **"This Terramentor library has a password, so the MCP server needs its API key"**: add the
  key as above. If Settings shows no key, press Generate key.
- **"…refused the API key"**: the key was regenerated or deleted. Copy the current one.
- **"…did not find that library's key"**: the desktop app has no password, and the server
  could not read the library's `instance.key`, or read another library's (a `DATA_DIR` that
  points elsewhere). Start the other app as the same user, set `DATA_DIR`
  if Terramentor runs with `--data-dir`, or set a password and add the key.
- **"…cannot vouch for whoever calls it"**: the HTTP listener and the desktop app with no
  password. Set a password and send the key as a header.
- **"…has no password yet"**: `TERRAMENTOR_URL` points at an app on another computer, which
  answers only once it has a password. Set one there, press Generate key, and add the key.
- **"…answered with a redirect"**: `TERRAMENTOR_URL` is an address that forwards elsewhere.
  The server does not follow it, because the key would go along. Use the app's own address.
- **"…an older version without the MCP routes"**: update Terramentor itself to the version
  that matches the checkout.

## Try it without a model

The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) calls the tools directly,
so nothing reaches a model:

```sh
npx @modelcontextprotocol/inspector@2.13.0 --cli -e TERRAMENTOR_API_KEY=<key> node mcp/index.js --method tools/list
npx @modelcontextprotocol/inspector@2.13.0 --cli -e TERRAMENTOR_API_KEY=<key> node mcp/index.js \
  --method tools/call --tool-name get_due
```

To see the views, start its web page instead and open the **Apps** tab:

```sh
npx @modelcontextprotocol/inspector@2.13.0 -e TERRAMENTOR_API_KEY=<key> node mcp/index.js
```

`tools/mcp-gates.mjs` is the test. It starts a scratch library and drives the real server over
stdio and HTTP. It checks that a claim cannot clear the gate, that no key appears in any answer,
that your private notes are neither read nor searched, that the HTTP listener refuses another
computer and a web page from any other address, and that a check taken in a view or a form is
graded and recorded by the app, with no key reaching the agent before you submit and only the
questions you missed after.

## Clients that need a public server

- **ChatGPT, and other clients that only connect to remote HTTPS servers.** They need
  Terramentor reachable from the internet; the app stays on your machine, so they do not reach it.
