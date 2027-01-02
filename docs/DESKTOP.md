# The desktop app

Terramentor runs as a desktop program on Windows, macOS and Linux: download a
zip, unpack it, double-click (on a Mac, drag the app into Applications first).
On Windows an installer is the other way in. The app carries its own runtime,
so your machine needs nothing else, and you need no account.

This page is for two readers: someone running it, and someone changing how it
is built. The first half is for the first reader.

## Running it

Get the zip for your system from the
[latest release](https://github.com/ValeraZSD/terramentor/releases/latest) and unpack it
into a folder where it can stay: `C:\Apps`, `~/Applications`, a USB stick. Updates
replace the app inside that folder, so keep it out of folders you clear out from
time to time, such as Downloads.

| System  | Start it with                                                                      |
|---------|------------------------------------------------------------------------------------|
| Windows | `Terramentor.exe` (`Terramentor.cmd` does the same with a console, for diagnosing) |
| macOS   | `Terramentor.app`, dragged into Applications first (Apple Silicon Macs)            |
| Linux   | `./terramentor.sh`; run `./install-desktop-entry.sh` once for a menu entry that also opens course files |

The app opens in its own window. On macOS and Linux closing the window stops the app; on
Windows the notification-area icon keeps it running (see below). Opening it
again picks up where you were. A second double-click while it is running opens
another window on the same library rather than a second copy of the app.

**Windows** may show a SmartScreen warning the first time ("Windows protected
your PC") because the launcher is not code-signed. *More info → Run anyway*.
The first start also adds a Start Menu shortcut.

**Windows has two downloads.** Beside the zip is
`Terramentor-<version>-win32-x64-setup.exe`, an installer:

- It installs the app for your account only, with no administrator, into
  `%LOCALAPPDATA%\Programs\Terramentor`. It adds the app to the Start menu and
  to the list of installed apps in Windows Settings, where you uninstall it,
  and makes `.studyvault` course files open in the app by double-click.
- The installed app updates itself the same way as the zip ([Updating](#updating)).
- Uninstalling removes the app, its Start menu entry and the file type. Your
  library (below) stays where it is, and so does a portable `data` folder.
- An older installer run over a newer installed copy changes nothing: an older
  version may not open a library the newer one has already updated.

The installer is unsigned too, so SmartScreen asks the same way. The zip stays
the portable copy: unpack it anywhere, a USB stick included. It writes nothing
to the registry and adds no file type.

### Opening a course file

A `.studyvault` course file opens in the app from the file manager: by
double-click once the Windows installer has added the file type, with *Open
with* once `./install-desktop-entry.sh` has run on Linux, or dropped on
`Terramentor.exe`. A running copy shows it in its window; otherwise the app
starts first. The window shows the course before anything happens: its name,
its topics and its first card, with one button to add it. Nothing is added
until you press it. A file holding a whole library asks first; a newer edition
of a course you have offers its update. macOS does not open course files from
Finder yet: use *New course → Import a course* there.

**macOS**: the zip holds `Terramentor.app` and a README. Drag the app into
Applications and open it from there. The app is not notarized, so the first
time macOS 15 and later may say it cannot check it: press *Done*, open *System
Settings*, then *Privacy & Security*, press *Open Anyway* beside "Terramentor was
blocked to protect your Mac", and confirm. On macOS 14 and earlier,
right-click the app → *Open*, once. If there is no *Open Anyway* button:

```
xattr -dr com.apple.quarantine /Applications/Terramentor.app
```

Everything the app runs is inside the bundle (`Contents/Resources/app`), so it
works wherever the bundle is. Opened straight from the folder it was unzipped
into, macOS runs it from a temporary read-only copy (App Translocation): it
starts, but it cannot update itself and is not offered as a login item, and a
strip under the header says to move it into Applications. Moving it with
Finder ends the translocation. The library is never inside the bundle; on
macOS there is no portable `data` folder.

### Where your data is

| System  | Folder                                                         |
|---------|----------------------------------------------------------------|
| Windows | `%LOCALAPPDATA%\Terramentor`                                   |
| macOS   | `~/Library/Application Support/Terramentor`                    |
| Linux   | `~/.local/share/Terramentor` (or `$XDG_DATA_HOME/Terramentor`) |

Everything is in that folder: the library (`terramentor.db`), every uploaded
file and imported card media (`vault/`), your API keys, sign-ins and password
(`terramentor.secrets.json`, kept apart from the library on purpose), the log
(`logs/app.log`), and the window's own browser profile. **Back up that folder
and you have backed up everything.** To give someone a copy of your library
without your keys, leave `terramentor.secrets.json` out; the copy then asks for
each connection's key. Settings → Library & about → *This computer* opens it.

**Keeping the library on another disk.** That folder is on your system drive,
which is the drive most likely to be full, since a library with a few imported decks
in it runs to gigabytes. Put a file called `library-location.txt` in it
containing one line, the full path you want instead:

```
D:\Terramentor-data
```

Blank lines and lines starting with `#` are ignored, so the file can explain
itself. Delete it to go back to the default. Move your existing folder to the
new path first; the app does not move it for you.

If the path is not there when the app starts (an unplugged drive, a typo), the
app **says so and stops**, naming the file to delete. It will not quietly open an
empty library beside your real one.

If the pointer file itself goes missing, the app would fall back to the default
folder and open an empty library. So every packaged launch notes where the
library was (`last-library.txt`, beside the pointer), and the first launch that
lands somewhere else says so on the home page, with a button that writes the
pointer back.

**Portable use (Windows and Linux):** create an empty folder named `data` next
to `Terramentor.exe` or `terramentor.sh` before the first start and the library
lives there instead, so the whole app then moves with the folder. This beats
the pointer file. On macOS there is no portable folder (an update replaces the
app folder inside `Terramentor.app`, `Contents/Resources/app`, where the folder
would sit); to keep the library on a USB stick, name the stick's folder in
`library-location.txt`. A Mac copy from before the app
moved inside the bundle may have a `data` folder beside `Terramentor.app`: this
version does not look there, so write that folder's path into
`library-location.txt`.

The full order, first match wins: `--data-dir` on the command line, then
`DATA_DIR` in the environment, then a `data` folder beside the app (not on
macOS), then the pointer file, then the per-user folder above.

### Updating

The app updates itself, in two presses:

1. When a check finds a newer version (Settings → Library & about → About → *Check now*,
   or *Check automatically*, which asks every four hours, and on waking when the last answer is over an hour old), a button appears at the top of the window: **Update to**
   and the new version's number (**Update available** on the nightly channel). Resting the pointer on it shows the first few changes in the new version;
   on a phone, a tap opens a dialog with the notes. The dialog shows them in the interface
   language (in English when a release is not fully translated), the big changes listed and the
   small ones folded under one line, up to 40 changes a release with a link to the rest on
   GitHub, and keeps the list while the update downloads and
   once it is ready. Press it and the new
   version downloads in the background. The press first asks GitHub once more,
   so it is always the newest release that downloads. Only the files that
   changed are fetched, usually a few megabytes (the dialog names the most it
   can be), and every one is checked against the release before it is kept.
   *Stop download* keeps what has arrived for the next press.
2. The button turns into **Restart to update**. Press it when nothing important
   is running. The window shows the update going in while the new version is put
   in place, and a few seconds later it is that version, with a note saying what
   it now is; *What's new*
   on that note lists the changes. If an even newer version came out after the
   download, Restart downloads that one instead and says so, and nothing is
   installed until it has arrived.

If the new version does not start, the updater puts the previous one back,
starts it, and the app says so. The same happens when the computer loses power
while an update goes in: open the app as always, and it starts as the version
you had. That holds for updates made by a version after 2.0.1: up to there,
download the app again if it does not open after such a cut. (On a Mac it needs
a copy downloaded after 2.0.1 once, since an update never replaces the part of
the app that macOS starts.) The previous version is kept in `.update/previous`
inside the app's folder until the next update.

*Channel* in the same panel picks Stable (tested releases) or Nightly (a build
of the newest work most days). Switching never installs an older version.

Updating in place needs a folder you may write to. A copy unpacked into
`Program Files` cannot replace itself; move the folder somewhere of your own,
such as Documents, or update by hand: download the next zip, unpack it, and
delete the old folder. A normal copy keeps its library outside the application
folder, so deleting the folder loses nothing. A **portable** copy keeps it in
the `data` folder inside the application folder: move `data` into the new
folder first, start the new copy and check your library is there, and only then
delete the old folder. (A one-click update never moves `data`.) A copy updated
by hand: start it once and what opened the old one
follows it (the Start Menu shortcut on Windows, and the start-at-sign-in item if
you turned it on). A copy from before one-click updates is updated by hand once.

The first time a new release or nightly starts, before it may change the
database format, the app copies the file next to it (the three most recent
copies are kept). If that copy cannot be
written, the app does not start, and its message says why and what to do
([INSTALL.md](INSTALL.md#updates)). An older version does not open a library
whose database format a newer one has changed: it says which version to
install, and changes nothing.

### The notification-area icon (Windows)

On Windows, `Terramentor.exe` puts an icon in the notification area, the tray
by the clock, and that icon **is** the app:

- **Double-click it** to open a window, whenever you like.
- **Right-click → Quit Terramentor** to stop the app.
- **Closing the window does not stop anything.** The icon stays, the server
  keeps serving, and your phone keeps its connection.

That last point is the difference the icon makes: on Windows, *Keep running in
the background* is simply how the app behaves, so the panel says so instead of
drawing a control that cannot change it.

Quitting from the tray closes the window too, and stops the server cleanly (the
database is checkpointed before the process goes). Quitting while the window is
open is the same thing from the other end: Settings → Library & about → *This computer*
→ *Background, sign-in and quitting* → *Quit*. Every switch in this document
lives in that section; open it to see them.

On macOS and Linux there is no such icon; see *No tray icon elsewhere* below.
There, **Keep running in the background** is a switch in that section, and it does
the same job: the server stays up with the window closed, until you press
*Quit*.

### Starting it when you sign in

**Start when I sign in** writes an ordinary login item, a shortcut in your
Startup folder on Windows, a LaunchAgent on macOS, an XDG autostart entry on
Linux. You can delete it by hand from the same place; turning the switch off
removes it. Nothing is written to the registry and no service is installed.

On Windows a second control appears beside it: **When it starts with the
computer**: *In the background* or *Window*.

- *In the background* (the default) means the app comes up behind the tray icon with
  no window, ready for your phone, out of the way of whatever you actually
  signed in to do. A notification says where it went, once.
- *Window* opens a window as if you had started it yourself.

Either way, **opening the app yourself always opens a window**; the setting is
only about that first start at sign-in. It is a Windows control because it needs
the tray icon to be safe: with nothing on screen to open a window from, coming
up hidden would leave a running app you cannot reach, so on macOS, Linux and a
source checkout a sign-in start always opens a window.

**No console window.** The thing a login item starts is windowless on every
supported path: the compiled `Terramentor.exe` for a packaged copy, and
`wscript.exe` running `desktop/wrappers/launch-hidden.vbs` for a source
checkout, because `node.exe` is a console program and the console it opens is
the server, since closing it to tidy the desktop would stop the app.

The login item **names your library explicitly**, because it inherits nothing
from the session that wrote it: no `.env`, no exported `DATA_DIR`, no working
directory. If you move your library, turn the switch off and on again so the
new location is written into it.

### How the window opens

*Maximised* (the default), *Window* or *Full screen*, applied the next time the
app starts: the window is a Chromium app window and its state is chosen at
launch, not from inside the page. With no Chromium-based browser installed (Edge, Chrome,
Brave, Vivaldi, Chromium) the app
opens in your default browser instead, which ignores this choice. On Linux these browsers
also count when they are installed from Flathub; the app starts them with `flatpak run` and
lets that run reach only the window's own profile folder.

On Windows the installed app then checks the window it opened: a *Maximised* window that
the browser left smaller is maximised, and the window is brought in front of
other programs, including the one that opens after *Restart to update*. A
window that opens at sign-in is not brought in front, so it does not take the
keyboard from whatever you started typing in.

The window's browser profile is the app's own and does not sync with a
browser account. Edge otherwise signs a new profile in to the Windows account,
asks about sync over the app, and opens the welcome pages of your synced
extensions in a second window in front of it.

### No tray icon elsewhere

The Windows icon exists because the launcher there is a small compiled program
of the project's own (`desktop/wrappers/Launcher.cs`, built with the C# compiler
Windows already ships). macOS and Linux have no equivalent that costs nothing to
ship: the window belongs to Chromium and the server is a headless Node process,
so an icon there would mean bundling a second runtime for it to live in. On
those systems, start-at-login plus keep-running keeps the app always there,
and *Quit* is in Settings.

### AI

The model does the teaching: lessons, questions, visuals and the assistant all come
from it. The first start opens a welcome screen that connects one. **Connect
OpenRouter** signs you in at openrouter.ai and brings back a key, or paste a key
for any OpenAI-compatible service. A model on this computer ([Ollama](https://ollama.com/download),
LM Studio, llama.cpp) works too, and teaches well with 24 GB of video memory or more; on an 8 GB card it writes weaker
lessons, slowly.
Change it any time in Settings → AI & Models. Without a model the app still opens
your saved courses and flashcards.

While a course is being built, the computer does not go to sleep on its own, so
you can lock it or walk away and the course keeps building, and so do the courses
waiting in line after it. The screen still turns off. Closing a laptop's lid or
choosing Sleep yourself still puts it to sleep. Some Windows laptops running on
battery sleep anyway a few minutes after their usual sleep time; plugged in, they
stay awake until the course is built. On Linux the app asks the desktop not to
idle, and some desktops' own sleep timers do not ask before they suspend.

### The screen teacher (Windows)

The screen teacher (Settings → AI & Models → Labs) watches one program you pick
from a list and marks that program's window itself, with a strip of controls
beside it. Ctrl+Alt+Shift+P pauses it from any program when the strip names that
key; when it does not, another program holds the key, and Pause on the strip does
the same. The app asks Windows to leave its marks and the strip out of other
screen recordings and screen shares, which Windows may refuse; the teacher's own
pictures show the program alone either way. While a password field in that
program has the focus, the teacher sees nothing of it and the strip says
"Hidden while you type a password". That relies on the program telling Windows
the field holds a password, so if the strip does not say it, pause before you
type anything private. It needs Windows 10
version 2004 or later; on an older Windows, and on macOS and Linux, it watches a
window you share through the browser and marks a copy of it in the app. What it
reads and sends: [SECURITY.md](SECURITY.md), "The screen teacher".

### Something is wrong

The log is `logs/app.log` in the data folder. On Windows, `Terramentor.cmd`
starts the app with a console so the same lines are on screen. Settings →
Library & about → About → *Copy details* gives a block to paste into an issue.

## How it is built

`node tools/build-desktop.mjs` produces `release/Terramentor-<version>-<os>-<arch>/`
and a zip of it, for the machine it runs on. The release workflow runs it on
all three operating systems and attaches the zips to the GitHub release.

What is in the folder:

```
runtime/node(.exe)   the Node binary the build ran on, copied; the only runtime
dist/                the built app
server/              the API, minus the database, vault and certificates
desktop/             the launcher (launcher.js + lib.js); on Windows also
                     helper/, the screen teacher's helper, compiled from
                     desktop/helper/LiveHelper.cs, with its source beside it
node_modules/        the server's production dependencies only, from package-lock
build.json           version, commit, build time; the app's identity
Terramentor.exe      Windows: a windowless launcher with a tray icon, compiled
                     from desktop/wrappers/Launcher.cs
```

On macOS the same app folder is inside the bundle, and the zip's top level is
the bundle and the README:

```
Terramentor.app/Contents/Info.plist
Terramentor.app/Contents/MacOS/Terramentor      a shell script: runs the node and
                                                launcher below, nothing outside
Terramentor.app/Contents/Resources/icon.icns
Terramentor.app/Contents/Resources/app/         the folder above, files.json included
README.txt
```

A one-click update replaces `Contents/Resources/app` and leaves `Info.plist`
and the script alone, so Finder shows the version the bundle was downloaded
as until the next download by hand. The build starts a copy of the bundle on
its own in another folder, read-only, before it zips it
(`tools/build-desktop.mjs`), and `desktop-gates.mjs` runs the bundle's script
from a copy of the `.app` alone beside a decoy app.

On macOS the launcher starts the browser through LaunchServices
(`open -n -a "<browser>.app" --args --app=… --user-data-dir=…`), not as its
own child: macOS then treats the browser as a separate app instead of naming
the bundled `node` in its privacy prompts, and a browser that is already
running still opens its own `--app` window (`browserCommand` in
`desktop/lib.js`).

Design decisions worth knowing before changing it:

- **No Electron, no Tauri.** The app is a server plus a browser page, and every
  machine this targets already has a Chromium (Edge ships with Windows). The
  launcher opens a Chromium `--app` window with a dedicated profile: its own
  taskbar entry and icon, no address bar, a remembered size, and independent
  of the person's daily browser. When no Chromium exists it opens the default
  browser as a tab and everything still works. The 1.8.0 zips are 118 MB
  (Windows), 121 MB (macOS) and 127 MB (Linux), a Node runtime included, and
  `better-sqlite3` needs no Electron-ABI rebuild.
- **The window is not the process.** A native app dies with its window; a
  server does not know a tab closed. So the page heartbeats
  (`src/hooks/useDesktop.ts` → `POST /api/desktop/ping`) and the server stops
  itself when every window has been silent for 90 s (`server/desktop.js`).
  The rule is wall-clock, not "the browser process I spawned exited", because
  Chromium hands off to a running instance and exits at once, and because a
  phone over Tailscale is a window too.
- **The Windows launcher is the app's owner, and only on Windows.** It holds the
  server as a child process, shows the tray icon, and is the single instance at
  the program level (a named mutex keyed on the install folder, so two portable
  copies stay two apps). It is ~16 KB of C# compiled at build time by the
  compiler inside Windows PowerShell: no toolchain, no second runtime. That
  compiler speaks C# 5, so nothing in `Launcher.cs` may use a newer form; the
  build script treats a compile failure as a warning, so the way such a failure
  would surface is a package holding only the console `.cmd`.
- **The tray icon stops the server by closing its standard input**, not over
  HTTP. Windows has no `SIGTERM` to send a child, and `/api/desktop/quit` sits
  behind the password gate on purpose; that gate is what stops someone on your
  tailnet shutting the app down, and a menu item must not need an exception to
  it. The pipe works both ways: kill the tray icon and the server goes with it,
  so there is no orphan holding the port.
- **Awake while a course is built, through a helper that dies with the server.**
  Node has no call to keep a computer awake, so `server/keepAwake.js` starts
  one small process while any creation run holds a model slot: PowerShell
  calling `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` on
  Windows (defined at run time, no compiler), `caffeinate -i -w <server pid>`
  on macOS, a logind idle inhibitor on Linux (never a sleep lock, which would
  refuse a suspend the person asks for; a desktop's own suspend timer may not
  consult it). The screen may still turn off. On Windows and Linux the helper
  waits on a pipe the server holds, and on macOS `-w` watches the server, so a
  crashed server cannot leave the request behind. The helper outlives the last
  run by a few seconds, so a course waiting in line, which takes its hold only
  once its slot comes free, takes over the running request instead of leaving
  a moment without one. A run that has sent nothing and started or ended no
  model call for longer than one outline call can take on a whole model list,
  plus a few minutes for web searches (50 min, `longestCreationSilenceMs` in
  `creationCalls.js`), is taken as stuck and stops holding; a sign of life
  takes it back. A helper that cannot start or stops while still
  wanted is logged once per cause, and the next run starts another. Desktop
  app only; `tools/keep-awake-gates.mjs`.
- **Single instance by probe, not by lock file.** Before starting, the launcher
  asks `/api/desktop/status` on each port the app could be on; a running
  Terramentor on the same data directory gets a new window instead of a second
  server. A lock file would go stale after a crash; a probe cannot. The probe
  carries a fresh random challenge, and only a server that answers it with a
  proof made from the data directory's own key (`instance.key`, readable by
  this user only, `server/instanceKey.js`) counts as "already running"; the
  updater asks the same question before it calls a new version started.
- **The window proves it is the owner's.** With no password, a server the
  launcher started answers a loopback request only when it proves it can read
  that same key (`server/auth.js`), because every account on a shared computer
  reaches `127.0.0.1`. The launcher opens the window on a one-time page it
  writes into the window's profile folder (`lib.js` `writeLaunchPage`), never on
  an address in the command line, which other accounts can read on Linux and
  macOS. The page hands a proof to `/api/auth/launch`, which takes it once,
  sets the window's cookie and redirects to `/`. `--check` and the MCP server
  on stdio send a fresh proof with each request instead (`X-Terramentor-Proof`);
  the MCP server's HTTP listener sends none and needs a password and an API key.
- **Data lives outside the application folder** (`server/paths.js`):
  `DB_PATH`/`VAULT_ROOT` if set, else `DATA_DIR`, else the historical layout
  under `server/` for a checkout. The launcher sets `DATA_DIR` in-process
  before importing the server. Under Program Files the folder is unwritable and
  an update replaces it; per-user app data is what every platform reserves for
  exactly this.
- **Port fallback is opt-in** (`PORT_FALLBACK=1`, set by the launcher). A
  developer running two servers wants `EADDRINUSE` loudly; a person with
  something else on 3001 wants the app to open. `server/index.js` exports
  `serverReady`, which resolves with the port actually bound.
- **The staged copy is started before it is zipped**, in a temp directory
  outside the repo; inside it, Node would resolve a missing package from the
  repo's own `node_modules` and the check would pass with an empty package.
  `desktop/launcher.js --check` starts the server on a scratch data directory,
  reads its version and desktop status, and quits.
- **Server dependencies are scanned, then pruned.** `npm ci --omit=dev`, then
  `package.json` is rewritten to only the packages `server/**` imports and
  `npm prune` removes the rest at lockfile versions, and the client's packages are
  already inside `dist/`. 635 MB of `node_modules` becomes about 200 MB.
- **Not code-signed.** The README and the zip's README.txt say what
  SmartScreen and Gatekeeper will show.
- **One README per system.** `desktop/README.txt` is one template; lines
  between `@only <systems>` and `@end` go only into those systems' zips
  (`tools/lib/readmeForPlatform.mjs`), so a Windows zip carries no macOS or
  Linux steps and the three copies cannot drift apart.

Guard: `node tools/desktop-gates.mjs` (path resolution on every platform, the
launcher's decisions, the shutdown rule, the lifecycle router on a real Express
app, the icon containers, and that every packaging piece exists).

**A Windows zip on a machine that has never run it.** CI starts the staged
copy, but never as a person opens it: a GitHub runner is Windows Server with
developer tools on it, and nothing there was downloaded by a browser.
`tools/windows-sandbox-check.ps1` runs a release zip (`-Tag`, the latest stable
by default, checked against its `SHA256SUMS`) or a local build (`-Zip`) in
Windows Sandbox, a throwaway copy of the Windows it runs on. Inside,
`tools/windows-sandbox-run.ps1` marks the zip as downloaded from the internet,
unpacks it with Explorer's zip folder (which carries the mark onto every file),
opens `Terramentor.exe` through Explorer as a double-click does, answers
SmartScreen with *More info → Run anyway*, waits for the page, then
double-clicks again and quits. Screenshots of every prompt and of the first
screen, the app's log and `result.json` come back under
`temp/windows-sandbox/`, and the sandbox is closed (`-Keep` leaves it open).
While it runs, the sandbox's window is kept past the edge of the screen, the
keyboard is taken back each time the window grabs it while starting, and its
sound is muted, so the machine stays usable (`-Watch` leaves the window in
view). The sandbox itself is a virtual machine at normal priority, so run it
when nothing heavy is running. For 1.8.0 the run inside took 75 s:
38 s to unpack, the first screen 7 s after the double-click.
It needs the Windows Sandbox feature (Pro, Enterprise or Education), which no
hosted runner offers, so it is run by hand. The sandbox is always the host's
own Windows build, so Windows 11's Smart App Control stays outside what it can
show; so does a UAC prompt, since the sandbox runs with UAC off, and so does
anti-virus: on Windows 10 22H2 Defender's service is stopped inside the
sandbox (the run reads its state and says when it is not scanning).
