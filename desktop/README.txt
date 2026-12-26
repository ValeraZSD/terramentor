Terramentor __VERSION__ for __SYSTEM__
=====================================

A local-first mastery engine for self-directed learners. Your library is on
this computer: a single SQLite file plus a folder of the files you upload. If
you turn on sync, the server you connect to keeps a copy it can read.

STARTING IT
@only windows
  Double-click Terramentor.exe. (Terramentor.cmd does the same with a console
  window, useful when something goes wrong.)
  The first time, Windows may say "Windows protected your PC", because the
  app is not code-signed. Press More info, then Run anyway. It asks once.
  The first start also adds Terramentor to your Start Menu, so afterwards it
  is where your other programs are.
@end
@only macos
  Drag Terramentor.app into your Applications folder, then open it from there.
  The first time, macOS 15 and later may say it cannot check the app. Press
  Done, open System Settings -> Privacy & Security, scroll down to
  "Terramentor was blocked to protect your Mac", press Open Anyway and
  confirm. (macOS 14 and earlier: right-click the app -> Open, once.) If there
  is no Open Anyway button, run this once in Terminal and open the app again:
    xattr -dr com.apple.quarantine /Applications/Terramentor.app
  Opened where it was unzipped, macOS runs a temporary copy of the app that
  cannot update itself or start when you sign in; the app says so, and moving
  it into Applications ends it.
  This build is for Macs with Apple Silicon (M1 and later); it does not run
  on a Mac with an Intel processor.
@end
@only linux
  Run ./terramentor.sh from this folder. Run ./install-desktop-entry.sh once
  to get it into your application menu.
@end

The app opens in its own window.

@only windows
THE ICON BY THE CLOCK
  Terramentor puts an icon in the notification area, and that icon is the app.
    - double-click it to open a window
    - right-click -> Quit Terramentor to stop the app
    - closing the window does NOT stop it: the icon stays and the server keeps
      running, which is what lets your phone keep using it
@end
@only macos linux
CLOSING IT
  Closing the last window stops the app, unless you turn on "Keep running in
  the background" in Settings -> Library & about -> This computer ->
  "Background, sign-in and quitting". Keeping it running is what lets your
  phone keep using it.
@end

STARTING WITH YOUR COMPUTER
  Settings -> Library & about -> This computer -> "Background, sign-in and
  quitting" -> "Start when I sign in".
@only windows
  "When it starts with the computer" then chooses whether that first start
  opens a window or comes up quietly behind the icon. Opening the app yourself
  always opens a window. No console window appears either way.
@end

WHERE YOUR DATA IS
@only windows
  %LOCALAPPDATA%\Terramentor
@end
@only macos
  ~/Library/Application Support/Terramentor
@end
@only linux
  ~/.local/share/Terramentor
@end
Back up that folder and you have backed up everything. Settings -> Library &
about -> This computer -> Open folder opens it for you.

Keeping it on another disk: put a file called library-location.txt in the
folder above, containing one line: the full path you want instead. A big
library on a full system drive is the reason this exists. Delete the file to
go back. If the path is not there when the app starts (an unplugged drive,
say), it tells you rather than quietly opening an empty library.

@only windows linux
Portable use: make an empty folder called "data" next to this file before
the first start, and the library lives there instead (on a USB stick, say).
@end
@only macos
The library is never inside Terramentor.app (an update replaces the app), so
there is no portable copy: to keep the library on a USB stick, name the
stick's folder in library-location.txt.
@end

USING IT FROM YOUR PHONE
  Install Tailscale on this computer and on your phone, sign both in to the
  same account, and run:  tailscale serve --bg 3001
  Then, on the computer, open Settings -> Devices & security -> Other devices
  -> Show code, and scan the code with the phone. The phone opens the app at
  the https://...ts.net address; add it to your home screen. Set a password
  first: Settings -> Devices & security.
  Full instructions: docs/REMOTE_ACCESS.md in the source repository.

UPDATING
  When a newer version is out, a button appears at the top of the app. Press
  it to download the update, then press "Restart to update" when it suits you.
  If the new version does not start, the app goes back to this one by itself.
@only windows linux
  By hand: download the next version, unpack it anywhere, delete this folder.
  Your library is not in this folder, unless you made a "data" folder here
  (a portable copy): then move "data" into the new folder first, check your
  library is there, and only then delete this one.
@end
@only macos
  By hand: download the next version and drag the new Terramentor.app into
  Applications over the old one. An older copy may keep its library in a
  "data" folder beside Terramentor.app; this version does not look there, so
  write that folder's full path into library-location.txt (see above) and it
  opens that library.
@end
  The app backs the database up automatically before any release that
  changes it.

AI
  Lessons, questions and the tutor are written by a model you connect. The
  welcome screen on the first start connects one: "Connect OpenRouter" signs
  you in there and brings back a key you own, or paste a key for any
  OpenAI-compatible service, or point it at Ollama, LM Studio or llama.cpp on
  this computer. Change it later in Settings -> AI & Models. Without a model the
  app still opens your courses, their saved lessons and questions, and your
  flashcards, but writes nothing new.

USING IT FROM AN AI AGENT (MCP)
  Claude Code, Claude Desktop, VS Code, Cursor and other MCP clients can read
  your library, and open Terramentor's mastery check or card review in their
  own window. The server they start is in the app's folder; give your client
  the full path of each part:
@only windows
    this folder, then  runtime\node.exe  and  mcp\index.js
@end
@only linux
    this folder, then  runtime/node  and  mcp/index.js
@end
@only macos
    /Applications/Terramentor.app/Contents/Resources/app, then
    runtime/node  and  mcp/index.js
@end
  If your library has a password, also give it the API key from Settings ->
  Devices & security -> API key, as TERRAMENTOR_API_KEY. The app never starts
  this server itself. Full instructions: docs/MCP.md in the source repository.

PROBLEMS
  The log is in the data folder, under logs/app.log. Settings -> Library &
  about -> About -> "Report a problem" fills in GitHub's issue form for you to
  check and send ("Copy details" copies the same facts). Source code and
  issues: https://github.com/ValeraZSD/terramentor

@only windows linux
Licence: GNU AGPL v3 or later (see LICENSE). The bundled Node.js runtime is
MIT-licensed (runtime/NOTICE.txt).
@end
@only macos
Licence: GNU AGPL v3 or later. The bundled Node.js runtime is MIT-licensed.
Both texts are inside the app, in Terramentor.app/Contents/Resources/app
(LICENSE and runtime/NOTICE.txt).
@end
