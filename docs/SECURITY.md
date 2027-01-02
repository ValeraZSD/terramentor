# Security

## What this app is, in security terms

A study app that runs as a single-user Express server on your own machine, stores everything in
one SQLite file in a folder you can open from Settings, and talks to a language model at an
endpoint **you** configure, usually a hosted one under your own key. The app you install on your
computer needs no account, and unless you turn on sync, or use the browser version at
learn.terramentor.com, this project never receives your library. What it does receive are
anonymous statistics, such as whether an installed release is in use and on which system (see
"Anonymous statistics"). The model
provider you choose receives what each request needs, under its own terms (see "What is NOT
protected").

Everything below is about that app, except the section "The phone app". The app in `mobile/` opens a
Terramentor site that you sign in to, so your library is on that site, under that site's privacy
policy, which its Settings link. That section says how it signs in, what it keeps on the phone and what it sends by itself.

That shapes the whole threat model. With the app on your own machine and
sync off, the security claim here is **architectural, not cryptographic**: it is not "we
encrypt your library so we can't read it", it is "we never receive your library at all." Those are
different claims and we only make the second one.

**Sync is off until you connect it, and it changes that claim.** The server you connect to keeps
a copy of your library and runs the app on it, so that you can open it in any browser. It has to
read that copy to do so: sync is not end-to-end encrypted, and whoever runs the server can read
what you sync. That is this project for `learn.terramentor.com`, and you for a Terramentor server
of your own. What is sent is listed under (h) in "What is protected".

## How the protections fit together

The rest of this file is detailed, so here is the shape of it first. Each line below is
described in full further down, with the file that does it.

- **Who can reach the server.** It listens on `127.0.0.1` unless you choose another address
  (the Docker image listens on every address inside its container, and its compose file
  publishes the port on `127.0.0.1` only). A web page may call its API only when the app served
  that page itself (same scheme, name and port as the request) or from an address you listed, so
  a site you visit cannot use it through your browser (`server/originGuard.js`; browsers older
  than Safari 16.4 or Firefox 90 get an older form of this check). With no password, the app
  answers this computer, the devices you connected with a one-time code, and the computer's own
  Tailscale account if you turn that switch on (it starts off). In the desktop app, "this
  computer" means the account that owns the library: its window and its local programs prove
  that with
  `instance.key`, a key in the library's folder that other ordinary accounts cannot read when
  that folder is yours alone. With a password set, every other request needs the password, the
  API key or a connected device.
- **What a caller may change.** A page may write only the settings `server/settingsSchema.js`
  lists, each in the shape its reader expects. Where the app sends requests (model addresses,
  keys, the search address) and the desktop's own controls (quit, restoring a library) change
  only from this computer or with the password; a connected device cannot change them. With a
  password set, adding, changing or removing an address or key also takes the password typed
  again within the last five minutes. It may
  install an update only while no password is set, and only the newest signed release.
- **What leaves the computer.** A short, closed list of connections, each named below. With
  sync off, none of them tells this project who you are or what you do in the app; an installed
  release shares anonymous statistics, and one switch turns that off. A request whose address came from
  content (a link in a course, a page the model picked) goes through `server/netSafety.js`, and so
  do the hosted search engines, the update download, the ChatGPT sign-in and the anonymous statistics:
  private and loopback addresses are refused, the connection is pinned to the address that was
  checked, every redirect is checked again, and a redirect to another origin loses the request's
  keys. Addresses you typed yourself (a model server, SearXNG) may be on your own network, as such
  servers are, and are never followed through a redirect. The few fixed public hosts the code names itself (the built-in DuckDuckGo,
  Wikipedia and GitHub searches, the update check, OpenRouter's key exchange) are called
  directly.
- **Where credentials live.** Provider and search keys, sign-in tokens, the password hash and
  the API key are kept in `terramentor.secrets.json` beside the library, never in the library
  file, so a library file you copy or share carries none of them (a copy of the whole data
  folder does). A provider key is sent only to the address it
  was saved for.
- **What runs content the app did not write.** The page runs only the app's own scripts
  (Content-Security-Policy). AI-drawn visuals and code answers run in sandboxed frames that
  are given no way to send anything out, and a picture from another site loads only when you press it.
  An instrument (a small program that makes practice questions) runs on the server in a
  WebAssembly engine inside a separate process, and is handed no file, network or key.
- **How updates are trusted.** The update check ships off, and nothing downloads until you
  press the button. A one-click update installs only a release whose manifest is signed with a
  key the installed copy already holds, every file is checked against that manifest, and a
  separate updater checks it all again and goes back to the previous version if the new one
  does not start.

These layers keep your library from the network and from sites you visit. On a computer with
other accounts, the desktop app also keeps it from their programs, more so once a password is
set; the two ways round it are under "What is NOT protected". A program that runs under your
own account, and an administrator of the computer, are different cases, covered there with the
other limits.

## What is protected

- **Your study data never leaves your machine** unless you send it somewhere. The only outbound
  connections the app makes are these:
  - **(a) The AI endpoint configured in Settings.** Embeddings go to the same endpoint once you
    have set one up, never to a built-in default address and never to a connection that has no
    embeddings, such as an Anthropic key or a ChatGPT plan; or to your Ollama address if you
    route them there. Besides it: the one key exchange of *Connect OpenRouter* when you press
    it, the test calls of a connection you add or test (including OpenRouter's `/key` route,
    and its public model list for the thinking levels a model offers), and with *Continue with
    ChatGPT* the sign-in, token refresh and revocation at `auth.openai.com` (all below).
  - **(b) Resource curation while the AI creates a course**, which is **on by default**
    (Settings → AI & Models → Model jobs → "Resource hunting"), and the same curation for one topic when you
    press **Find resources** on it, whether that switch is on or not. It sends search queries
    the model writes from each topic's *title* (and, while a course is being created, the
    one-line description the AI has just written for it), aimed by the course's goal (the
    level, the exam or the use it names; the model is told to put nothing about you in a
    query), never from your notes or the text of your documents, to
    DuckDuckGo, Wikipedia and GitHub, plus your own SearXNG if you configured one, plus any
    hosted search engine whose API key you saved in Settings (Tavily, Brave, Jina: see "Web
    search for answers"; a host is reached only if its key is saved).
  - **(b2) Reading a topic's links while its lessons are written**, which is **on by default**
    (Settings → AI & Models → Model jobs → "Let lessons read their topic’s links"). When a lesson
    is written for a topic, the app opens that topic's first two web links (no videos, no
    PDFs), an ordinary page request (the site sees your IP address, the page's address and a
    generic browser `User-Agent`, and that a lesson is being written now; nothing about you or
    the course content is sent), through the same URL vetting (`server/netSafety.js`, a bounded
    read, 15 seconds), and gives the model the one passage of each page that matches the
    lesson, after the course's own documents and only into the room they leave
    (`server/lessonSources.js`). The links read are whatever the topic holds, so a course file
    you imported from someone else can name the pages your machine opens; turn the setting off
    while you study such a course if that matters. A page is normally opened once every few
    hours however many lessons the topic has (the app remembers the last 32 pages, forgets them
    when it restarts, asks a page that timed out or whose server failed again after a few
    minutes, and a page the site refused or does not have only hours later), and a lesson that
    used one ends with a link to it.
  - **(b3) Naming a link you paste into a topic.** With that same setting on, pasting a link into a
    topic's resources opens that one page once, to name the link by the page's title
    (`readLinkTitle` in `server/linkReader.js`): the same ordinary, vetted request as (b2), at
    most 256 KB of the page and 10 seconds (a site name still being looked up then is waited for
    up to 5 seconds more, and nothing is sent after it). A YouTube link is asked of
    `www.youtube.com/oembed`, which is sent the video's address. A name you give the link is never replaced, and a page
    that cannot be read leaves the link named by its site. With the setting off, or AI features
    off, nothing is opened.
  - **(c) Fetching a URL you explicitly asked it to fetch.**
  - **(c2) Reading a link you add as course material.** In the New course window a link is read
    when you paste or drop it there, or press Add link (several at once, up to 100 sources in
    all), and when you press Create on a short course the assistant prepared from a link
    (`server/linkReader.js`).
    - A web page or a PDF is one ordinary request to the address you gave, through the same URL
      vetting (`server/netSafety.js`: an address on your own machine or network is refused
      before any connection unless the server was started with `ALLOW_PRIVATE_FETCH=1`, a
      redirect is vetted again), with a generic browser `User-Agent` and an `Accept-Language`
      naming the app's language; a page is read up to 3 MB, a PDF or other file up to 25 MB (a
      page served under another type is downloaded under that 25 MB limit, and only its first
      3 MB decoded and parsed).
    - A YouTube video is read from its captions: up to three requests to YouTube's player API
      (`www.youtube.com/youtubei/v1/player`, carrying the video's id, the app's language as `hl`
      and the fixed identity of one of YouTube's own apps, never a cookie or an account; each
      answer read up to 4 MB), each followed by at most one request for the caption track it
      names, which is fetched only if it is on `youtube.com` (and a redirect only followed if
      it stays there) and read up to 8 MB.

    The site sees your IP address, the address or video read and the language asked for,
    nothing about you or your library.
  - **(d) The update check** described below, which is **off by default**, and the update
    download, which happens only when you press the update button.
  - **(e) Web search for an ANSWER**, described under "Web search for answers", which is **on
    in a new library**, whatever model or provider it uses (Settings → Web & research → "Let
    answers use the web"). A library made by an earlier version keeps the setting it had: off,
    unless you had turned it on.
  - **(f) Photos, and recordings of words**: photos for a topic learned by sight, from Wikimedia Commons, while a course is
    created with the "Photos" job on (**on by default**), when you press **Find photos** on a
    course that has none, and when you press **Look again** on such a topic, and, for the examples the archive was too busy to answer for, up to three times later by itself, described under
    "Photos for topics learned by sight"; and, only while (e) is on, when the assistant's photo lookup (`find_photos`) looks for photos for an answer, described under "Photos in the assistant's answers".
    Also when you press **Search** for a picture to make cards from, described under "Pictures
    found for covered cards", and when you press **Make the deck** on a deck with photos the
    assistant proposed, described under "Photos for a deck".
    And when you press **Make the deck** on a list of words in a language the assistant
    proposed, described under "Recordings for a deck of words".
  - **(g) The screen teacher**, a Labs feature that is **off by default** (Settings → AI &
    Models → Labs), described under "The screen teacher". While a session runs, and only then,
    the server holds one connection to Google's Gemini Live and sends it your voice and pictures
    of the one window or tab you shared (in the desktop app on Windows, of the one program you
    picked and its pop-ups); to place a mark or draw a sketch it also sends the newest picture in
    a request of its own to the same host. **Talk with the tutor**, the other voice feature there and also
    **off by default**, holds the same kind of connection while a talk runs, and sends your
    voice and what the tutor needs to know of the topic, described under "Talk with the tutor".
  - **(h) Sync of a desktop library**, which is **off until you connect it** (Settings → Account
    & sync → "Sync with my account"). It reaches one server: `https://learn.terramentor.com`, the
    server named by `TERRAMENTOR_SYNC_MASTER`, or the address you type under "Use a server of
    your own". That address must be `https`; plain `http` is
    accepted only on this machine or with `TERRAMENTOR_SYNC_ALLOW_HTTP=1`. Connecting opens
    that server's sign-in page in your browser and then sends it the one-time code, a PKCE
    verifier, this library's device ID and the computer name you see in Settings; the server
    answers with a key for this computer. The browser's way back
    (`/api/sync-client/return`, which needs no sign-in and no same-origin header because the
    browser arrives from the server's page) is accepted only from this computer and only with
    the secret of the connection it started, so another device cannot finish it with an account
    of its own. On Linux and macOS it must also come from a program of the account the app runs
    under, since other accounts on the computer can read a browser's command line; inside WSL a
    browser on Windows arrives through a relay that runs as root, which is accepted too.
    While connected, the server receives the library's changes (courses, cards, notes, answers,
    progress and the library's own settings, your About you text among them) and the stored files
    they use, what is still in Recently deleted included, and it can read all of it. Chats with
    the assistant are not sent, nor are your "This is wrong" reports, though what they
    changed in your questions, cards and lessons is. The server sends back the changes and files
    made on your other devices, plus the account label, storage used and the names and last
    activity of the computers on the account, shown on the Sync screen. The key and the address live in
    the credentials file (`server/secrets.js`), never in the library, and go only to that
    address as a `Bearer` header. Every request goes through `localEndpointFetch`
    (`server/netSafety.js`): cloud metadata addresses are refused and redirects are not
    followed. **Turn off** stops all of it at once and asks the server to drop this computer's
    key. The copy already on the server stays until it is deleted there. If the server cannot be
    reached at that moment, the key stays listed until it is removed on the server. Before a library is replaced by the other one, it is saved whole beside
    the library file (`before-sync-<time>.db`, without the credentials; the newest three are kept).

  - **(i) The anonymous statistics**, from an installed release only, described under "Anonymous
    statistics": at most one small message on a day somebody opens the app, to
    `https://learn.terramentor.com/site/count`. It has no ID. In most EU and EEA countries the
    app asks first and sends nothing without a yes; elsewhere it tells you first and is **on by
    default**. Settings → Library & about → About → **Share anonymous statistics** turns it off.

  Nothing else. There is **no crash reporting and no record of what you do in the app**;
  "Checking what leaves your computer" below shows how to check it yourself.
- **A fetch for content goes only where it was checked to go** (`server/netSafety.js`,
  `safeFetch`). A course you import, a model choosing pages from search results, or a link
  someone sent you could otherwise point the server at a service on your own computer or
  network (a local model server, your router, a cloud metadata address) and bring its answer
  back as course material. So before every such request:
  - the address must be `http` or `https`, with no name or password inside it;
  - every address its host resolves to, including a number written in an unusual form, must be
    public. In IPv4, loopback, the private ranges, link-local, carrier-grade NAT (where
    Tailscale lives), the documentation ranges, multicast and the reserved blocks are refused;
    in IPv6, loopback, unique-local, link-local, site-local, multicast, discard-only and Teredo
    are, and an IPv4 address written inside an IPv6 one is judged as itself. One bad answer
    among good ones refuses the name. One rarely routed block, `198.18.0.0/15`, is left open on
    purpose: proxy tools in fake-IP mode answer every public name from it, and refusing it
    would refuse every fetch on such a machine;
  - the connection is pinned to the addresses that were just checked, so a name that answers
    differently a moment later (DNS rebinding) cannot move it; the URL keeps its name, so the
    TLS certificate is still checked against that name;
  - a redirect is not followed blindly: each hop is resolved, checked and pinned again, three
    at most, and a hop to another origin (scheme, host or port) carries only `Accept`, `Accept-Language`, `User-Agent`,
    `Content-Type` and `Range` (which bytes to send; an update downloads only the files that changed
    from the host a release download is sent on to), so a search engine's API key cannot be redirected to someone else; a
    caller whose body holds a credential (the ChatGPT sign-in) also names which hosts a
    redirect may reach, and any other is refused before anything is sent.

  `ALLOW_PRIVATE_FETCH=1` opens your own computer and network again for course material that
  lives there (a wiki on your LAN); only metadata addresses stay refused then. Addresses you typed into
  Settings yourself are handled separately, under "A model request goes to the address you
  entered" below.
- **No model or asset is fetched at first use.** The one thing that could be: PDF math recovery
  falls back to OCR, and tesseract.js downloads its language model from a CDN unless it is told
  where the model already is. This app ships the English model inside the install
  (`@tesseract.js-data/eng`, pointed at by `server/pdfRecovery.js`) and there is deliberately no
  CDN fallback: a fallback would fire on the machine least able to want it. That is what lets
  the "OCR only" recovery mode call itself fully offline.
- **A scanned page is sent only after you press.** Adding a PDF looks for pages that are
  pictures, on this computer. When you start reading them, each page goes as one picture to
  the model of the "Reading files" job (Settings → AI & Models; it follows "Reading pictures"
  until it has its own). A model of unknown sight first reads a number from a test picture,
  and gets no page if it cannot; "Prefer vision model" skips that test. With no model that reads
  pictures, or in "OCR only", pages are read by the OCR in the app and go nowhere.
- **The server binds `127.0.0.1` by default.** It is not reachable from your network unless you
  deliberately put something in front of it.
- **Only pages served from a name you could plausibly be reaching the app by may call `/api`**
  (`server/originGuard.js`). Every request is checked twice: the `Origin` header answers "which
  page is asking", and the `Host` header answers "what name did they arrive by", which is what
  stops a public DNS name being pointed at your loopback address to make a hostile page
  same-origin (the ranges are matched against IP **literals** only: a DNS name like
  `10.evil.com` begins with the characters "10." but resolves wherever its owner points it).
  An `Origin` must also answer to the request: a page from *another* device of your network
  (`http://192.168.1.50:8080`, a sibling machine's mDNS name) does **not** get the API just by
  being local: your browser can always reach your own loopback, so such a page is a real
  drive-by. What is trusted: loopback (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`), the private
  LAN ranges (`10/8`, `192.168/16`, `172.16/12`, IPv6 `fc00::/7`), link-local, `*.local` (mDNS;
  but not on a loopback socket, since a neighbour can answer that name with `127.0.0.1`),
  a Tailscale tailnet (`*.ts.net`, and the `100.64.0.0/10` addresses it hands out), this
  computer's own name exactly as the operating system reports it (on a loopback socket only,
  and only a name without a dot: `<name>.local` or a domain built on it is not), and, always,
  the very origin the request itself arrived on, which covers
  the phone on your tailnet, the laptop on your LAN, and the single-origin standalone build.
  "The very origin" is the whole of it, scheme and port included: a second web service on
  another port of the same machine shares the name `localhost` and nothing else, and a page it
  serves does not get this API for that.
  `tailscale serve` passes the browser's own `Host` through, so its requests are the very origin
  they arrived on. A reverse proxy that rewrites `Host` to the app's address must say which host
  the browser asked for in `X-Forwarded-Host` (with the scheme in `X-Forwarded-Proto`), and only a
  page on exactly that host and scheme is accepted; a proxy that sends no `X-Forwarded-Host` needs
  its origin in `ALLOWED_ORIGINS`. **Upgrading with such a proxy:** earlier versions accepted a
  local-network page on `X-Forwarded-Proto` alone, so a proxy that rewrites `Host` and sends no
  `X-Forwarded-Host` (nginx's `proxy_pass` does this unless told otherwise) now gets 403 on every
  change the app makes, while pages still load. Add `proxy_set_header X-Forwarded-Host $host;`
  (or your proxy's equivalent) beside its `X-Forwarded-Proto` line, or list the address you open
  the app on in `ALLOWED_ORIGINS`. A plain `<img>` or `<script>` on another site
  sends no `Origin` at all, so a third label is read too: the browser's `Sec-Fetch-Site`, which
  must say the request came from this app's own page (`same-origin`) or from an address you typed
  (`none`). Every current browser sends it; one too old to (Safari before 16.4, Firefox before
  90) gets the older protection only. A request carrying none of these headers is not a browser
  (`curl`, the repo's own `tools/*.mjs` scripts) and is unaffected. If your
  deployment needs a different name, `ALLOWED_ORIGINS` and `ALLOWED_HOSTS` (comma-separated)
  extend the list; setting them does not narrow the defaults, so a deployment that must trust
  *less* than a private LAN should be reached over a private network and put behind the auth
  gate rather than by editing that list.
- **Every response carries `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`,
  plus a Content-Security-Policy that is partly report-only.** Eight directives are enforced
  (`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`,
  `frame-src 'self'`, `connect-src 'self'`, `worker-src 'self' blob:`, `script-src 'self'`),
  because no feature uses what they forbid: the page's own connections (fetch, beacons,
  sockets, workers) go only to its own server, and the app's requests to other hosts are made
  by the server, where they are vetted. An image from another host is the exception, loaded by
  the browser only when you press it (below), and a link you open goes to its site in a new
  tab. `script-src 'self'` means the page runs only the app's own script files: no inline
  script, and no code built from a string (`eval`, `new Function`). Nothing in the page needs
  either. Charts are evaluated by an interpreter, and a chart cannot choose another way to be
  drawn (`src/components/visuals/sanitizeVega.ts`, pinned by `tools/visual-sanitizer-gates.mjs`);
  the function plotter's formulas by an
  interpreter of their parse tree (`src/components/visuals/mathCodegen.cjs`), chart rows written
  as CSV or TSV are read without compiling a row builder (`src/components/visuals/vegaDsv.ts`),
  and a sketch is syntax-checked by the frame it runs in. The worker that opens a downloaded
  course has a policy of its own: it runs SQLite, which is WebAssembly, so that policy is
  `default-src 'none'; script-src 'wasm-unsafe-eval'`. It may start WebAssembly, runs no string
  as code and can load or ask for nothing: the page hands it the course and passes on its
  answers. Pinned by `tools/script-src-gates.mjs`,
  which runs the formula and CSV readers with code generation switched off. The rest ships in
  `Content-Security-Policy-Report-Only` so it can be read from the console while the app is
  exercised, and is only promoted to enforcing once nothing in a real session reports a
  violation.
- **Content the app did not write does not make the browser fetch.** An image in a lesson, a
  chat answer or an imported course that points at another host is shown as a button naming that
  host and loads only when pressed; one that points at this app loads by itself only from the
  media store and the built files, never from an API route that does work when asked; a chart
  draws only the data written into it, fetching no address at all; and a diagram keeps no
  picture, image shape or stylesheet address. An AI-drawn animation keeps only the SVG drawing
  and animation elements on an allowlist (DOMPurify's SVG profile plus SMIL), so nothing from
  another namespace survives; it keeps no link, `url()` or `image-set()` that leaves the
  drawing, and its stylesheet is rewritten to reach only that drawing, so it cannot restyle the
  page it sits in (`tools/security-gates.mjs` §11).
- **A link in an answer or a lesson says where it goes.** A link to another site opens in a new
  tab and names its host beside the text unless the text starts with that very host (an address written as
  `//host` or with another scheme counts as another site); only a link to a page of this app
  stays in the tab; an address of the app's own API is shown as text, not a link
  (`src/utils/sameOrigin.ts` `planLink`).
- **An optional single-user auth gate** (scrypt-hashed password, bearer API key for scripted
  access, brute-force throttling: eight wrong answers per address in 15 minutes, an IPv6
  address counted by its /64 since one machine usually holds the whole block, and 32 for
  everything a proxy on this machine relayed with an `X-Forwarded-For` header together,
  because that header can name any address; a proxy that sends no such header shares this
  machine's eight; changing or removing the password counts too. The 32 are one budget for
  every relayed sign-in, so 32 wrong guesses through `tailscale serve` or another local proxy
  refuse every relayed sign-in, your own phone's included, for 15 minutes; signing in on this
  computer is unaffected) covers every `/api` route
  except the sign-in endpoints themselves, the desktop launcher's status and heartbeat probe
  and its request to open a course file (answered only to a proof made with the library's key,
  see "Opening a course file from the file manager"), the app icon and manifest, and the boot
  report a page that never started sends (one sanitised, rate-limited line in the server log);
  none of these carries library data. It is
  **off by default**, because on a loopback-only bind there is nothing to authenticate against.
  - **A sign-in is a record on the server** (`server/authSessions.js`, table `auth_sessions`):
    the HttpOnly cookie carries a random id signed with the session secret, and the library
    keeps only the SHA-256 of that id. A sign-in lasts 14 days from its last use (renewed at
    most once a day) and never more than 90 days from the sign-in itself, **Sign out** deletes the record, so a copy of the cookie stops working
    too, and **Settings → Devices & security → Security → Sign out everywhere** ends every other sign-in and
    removes every connected device without changing the password (this device stays signed
    in; the API key is left alone, Delete key or Regenerate key end it). Setting, changing or
    removing the password ends every sign-in as well. The session cookie is accepted only as
    a cookie: `Authorization: Bearer` takes the API key and nothing else. Sign-ins made by a
    version before this one are not recognised, so everyone signs in once after the upgrade.
  - **Changing an AI key, or where requests go, takes the password again** (`server/reauth.js`).
    With a password set, saving or clearing the model key or a search key, adding a model
    connection, giving one a new key, address or region, removing one, starting the OpenRouter
    or ChatGPT sign-in, changing the model provider (`ai_provider`) or the model's, Ollama's or
    SearXNG's address in the settings, choosing the embeddings provider, connecting this library
    to a sync server, choosing which of two libraries to keep, and giving another computer a key
    to this library are refused until
    that sign-in (or that API key) has typed the password within the last five minutes. The
    window belongs to the one sign-in that typed it and is not extended by use; a password
    change, **Sign out everywhere** or removing the password closes every window. Wrong
    answers count against the same sign-in throttle. So a session cookie on its own, copied
    or left open, cannot add, change or remove an endpoint or key. Switching between
    connections already saved is not asked: it reaches only an address and key the owner
    saved.
  - **A new password has at least 10 characters.** A password set before that rule, shorter
    than 10, still signs in until it is changed. Checking a password runs scrypt off the main
    thread, at most two at a time with sixteen waiting; past that a sign-in is answered "busy,
    try again" and counts as no wrong guess. The throttle's record of addresses is capped
    (10,000) and swept of spent entries, so many addresses cannot grow it without bound.
  - **Until it is on, the app answers only its own machine and the devices it knows.** A
    request counts as this machine's only when all three hold: it arrived from a loopback
    address, it carries no header a proxy or tunnel adds (`Forwarded`, `Via`, any
    `X-Forwarded-*`, `X-Real-IP`), and its `Host` is empty, a loopback name (`localhost`,
    `127.x.x.x`, `[::1]`), or this computer's own name without a dot (Debian and Ubuntu map
    it to `127.0.1.1`, so `http://<name>:3001` opened on the machine itself is still this
    machine; only its own hosts file answers that name). Anything else is refused, and setting the first password from
    another device takes a one-time setup code printed in the server's log, so whoever
    reaches an unlocked app first cannot choose its password. A device already let in (below)
    needs that code too: a password set from it would make it the owner and sign this computer
    out. A container always sees its
    requests arrive from outside, so the Docker image asks for the code on first use
    (`docker compose logs app`). `AUTH_ALLOW_OPEN_REMOTE=1` turns this off. **What the app
    cannot see:** a raw TCP tunnel that sends `Host: localhost` and adds no header looks
    exactly like this computer; set a password before running one. (The desktop app also asks
    such a request for the owner proof below, which a tunnel does not carry, so there it reads
    nothing from the library.)
  - **In the desktop app, "this computer" means the account that owns the library.** Every
    account on a computer can reach `127.0.0.1`, so when the desktop launcher starts the server
    (`TERRAMENTOR_DESKTOP=1`), a loopback request with no password also has to show that it can
    read `instance.key` in the library's folder (`server/auth.js`, `server/instanceKey.js`).
    On Linux and macOS the app makes that file readable by the owning account only. On Windows
    it takes the permissions of its folder: the desktop app's folder under your user profile is
    yours alone, and a library kept elsewhere (a portable copy's `data` folder, another drive)
    has that folder's. It shows that in one of two ways:
    - **The app's window** opens on a small page the launcher writes into its own browser
      profile folder, inside the library's folder, rather than on an address in the browser's
      command line, which other accounts can read on Linux and macOS. The page goes straight on
      to `/api/auth/launch` with a proof signed with the key: it names the port, lasts five
      minutes and is taken once. The server answers by setting an HttpOnly, `SameSite=Strict`
      cookie, `sp_own_<port>`, signed with the same key, and redirects to `/`, so the address
      bar never keeps the proof, and one found later in the browser's history is already
      spent. The cookie ends when the window's browser closes, and the server stops taking one
      older than 30 days. While the app is used it is renewed once a day, and every launch
      makes a new one.
    - **A program on this computer** (the launcher's own checks, the MCP server on stdio) sends
      a fresh proof in an `X-Terramentor-Proof` header with each request.

    Any other loopback request reads nothing from the library, except one that the Tailscale
    daemon itself relays from another of the owner's devices while that switch is on (see "Two
    ways in without the password" below; the other limits are under "What is NOT protected").
    The page it opens says
    to start Terramentor from its icon or to set a password, and setting the first password from
    there takes the one-time setup code, like any other device. Once a password is set, the password
    decides, as it does everywhere. `npm run dev`, `npm run standalone` and the Docker image do
    not ask for the proof: the first two are started by the person at the keyboard, and a
    container's requests never look local, so it already asks for the setup code.
  - **The app says when it can be reached from elsewhere with no password.** With `HOST`
    other than a loopback address, `ALLOWED_HOSTS`/`ALLOWED_ORIGINS` naming a host that is
    not this computer, or `AUTH_ALLOW_OPEN_REMOTE=1`, and no password, a strip under the
    header says so on every page, with a button to set one; it goes when a password is set.
    The server does not refuse to start in that state: the Docker image binds `0.0.0.0`
    inside its container by design, and the rules above still keep other devices out until
    the setup code is used.
- **Keys and sign-ins are not in the library file.** Every credential the app keeps (the provider
  keys of your connections, a ChatGPT sign-in's tokens, the password hash and session secret, the
  bearer key, the search engines' keys) is in a separate file beside the library,
  `terramentor.secrets.json`, created readable by your account only where the system has file
  modes. On Windows it takes the permissions of the folder it is in: the desktop app's folder
  under your user profile is yours alone, a library you keep elsewhere has that folder's.
  `SECRETS_PATH` puts it somewhere else (a writable place: the app saves into it).
  **The library is kept to your account too** where the system has file modes (Linux, macOS,
  the Docker image): the server and the desktop launcher start with umask `077`, the data
  folder and the vault are created `700`, and the library file, its `-wal`/`-shm` files, the
  upgrade snapshots and every vault file `600`. A library folder made earlier and still open
  to other accounts is not changed under you; the server prints, once at start, that it is
  and the `chmod` that closes it. On Windows none of this applies (file modes are not how
  Windows decides access): the folder's permissions do, as for the credentials file. So the library
  file (`terramentor.db`), the snapshot taken before each upgrade, and a copy of that file you
  hand to someone or sync carry none of them. **A copy of the whole data folder does** (the
  credentials file is in it), and so does a backup of the Docker `/data` volume unless
  `SECRETS_PATH` points elsewhere; leave `terramentor.secrets.json` out of anything you share.
  The library keeps only which address each key belongs to, and a key is sent only when the
  library and that file agree on it: a library moved or restored without the file asks for each
  connection's key again and starts with no password, so it answers only its own computer
  (unless `AUTH_ALLOW_OPEN_REMOTE=1`, or a proxy on the same machine forwards requests without
  saying who sent them). A credentials file that is there but cannot be read is an error, never
  "no password". A library written by 1.2.0 or earlier is emptied of its credentials on its next
  start, before that start's snapshot, and compacted, so no deleted copy is left in its unused
  pages; if that move cannot finish, the credentials stay in the library and are used from there,
  that start's snapshot is made without them, no key or password can be changed until a later
  start moves them, and the log says so. A backup from before that start, restored
  later, does not bring back an older password, bearer key or provider key over the current one,
  and a restored ChatGPT sign-in keeps its newest tokens. 1.2.0 does not read the credentials
  file, so a downgrade to it runs without the password and asks for every key until you come
  back to this version; a downgrade to 1.2.0 and back keeps
  what was changed in 1.2.0. Backups made **before** that start (an older
  `terramentor.db.pre-<version>.bak`, or a copy you took yourself) still hold the keys of their
  time: the app does not change them; the three it keeps itself are replaced by later snapshots
  over the next upgrades. If one has left your machine, revoke the keys it holds.
- **Three ways in without the password** (`server/devices.js`), each holding a proof a stranger
  on the network does not have:
  - A **connected device**: Settings shows a QR code holding a one-time code (24 random bytes,
    in the URL fragment so it reaches no log, ten minutes, one use, a new one retires the old,
    wrong guesses share the login throttle; with a password set, showing one takes the
    password again, so a stolen session cannot mint a device). The device that spends it gets
    a 32-byte key in an HttpOnly cookie, and the library stores only its SHA-256. Each device
    is listed with a Remove that ends it on its next request; one unused for 180 days is
    forgotten; setting the first password, or changing it, ends every one but the device that
    did it. Neither way in may press the desktop's own controls (quit, open the data folder,
    start at login, window mode, restore a library, and, while a password is set, download or
    install an update) or
    change where the app sends requests (the model connections and addresses, the models each
    job runs on, the search address and its test, the hosted search keys, the embeddings provider, the
    ChatGPT sign-in, pulling or deleting a local model): those stay with this computer or a password session. A connected device cannot read or change the API key, which
    needs the password. With no password, whoever is in (a connected device, the owner's
    Tailscale) may also connect or remove devices: no password means the owner trusts
    whoever reaches the app that way. With a password set, a connected device's key alone
    removes only that device itself and cannot turn the Tailscale switch: removing another
    device or changing the switch takes this computer or a password session, so a stolen
    key cannot lock the owner's other devices out. On the plain-HTTP local-network path the
    key crosses the network in clear, like a password does, and like every cookie it is sent to any other
    site on the same host name whatever its port.
  - A **computer that syncs with this library**: another Terramentor desktop connected to it from
    this library's `/connect` page (a one-time code, ten minutes, bound to that computer by PKCE;
    with a password set, the page takes the password again first, and with none, a machine that
    only reached an app opened with `AUTH_ALLOW_OPEN_REMOTE` gets no code). The computer gets a
    32-byte key, of which the library stores only the SHA-256. The key opens the sync routes
    (`/api/sync/*`) and nothing else of the app, and only for the computer it was made for; there
    it reads and writes the whole library and may replace it, after a backup is saved here. It also
    reads the names of the computers that sync here and when each was last active, and it can end
    only itself: removing another computer takes this library's own Settings, so a key from a stolen
    laptop cannot cut your other computers off. It is listed
    with a Remove that ends it on its next request, and a changed password or **Sign out
    everywhere** ends it too. It does not run out when unused: a laptop back after half a year
    still holds its edits, so remove a computer you no longer have.
  - The **computer's own Tailscale account**, **only while no password is set**:
    `tailscale serve` strips any incoming `Tailscale-User-Login` and sets the real one (none for
    tagged devices or Funnel). The app believes it only on a request that arrived over loopback
    with exactly one relayed address, a tailnet one (100.64.0.0/10, fd7a:115c:a1e0::/48), no
    header another proxy or tunnel adds (`Forwarded`, `X-Real-IP`, `CF-Connecting-IP`…), and
    THIS computer's own tailnet name as its real `Host` (an `X-Forwarded-Host` that disagrees
    is refused, never read instead), and only when the login equals the one this computer is
    signed in to Tailscale with (`tailscale status`; a tagged computer has no owner) AND
    Tailscale itself says the relayed address belongs to that login (`tailscale whois`, so a
    header a proxy passed along cannot make an address the owner's). Any program on this
    computer could send the same headers, which is why it counts only when there is no
    password. In the desktop app, where a request from this computer also needs the owner
    proof (above) and `tailscale serve` adds none, two more things must hold. The program
    holding the other end of the connection, found by both of its addresses and both ports, is
    the Tailscale daemon: on Windows the process of the service named `Tailscale`, or a process
    whose parent is that service and that started after it (`netstat -ano` and the service's
    processes, read after the request arrived); on Linux the owner of the established
    connection is root (`/proc/net/tcp`, `/proc/net/tcp6`). An ordinary account can make
    neither. And the relayed address is not this computer's own tailnet address, because the
    daemon relays a browser on this computer, whichever account runs it, with the owner's login
    too. Where the program cannot be read (macOS; a `tailscaled` that runs without root on
    Linux, or a service under another name on Windows; a lookup that fails), the desktop app
    lets no Tailscale request in without the owner proof: use a connected device or a password
    there. A connection's answer is kept while it stays open; one that could not be read is
    asked again on its next request.
    100.64.0.0/10 is also carrier-NAT space, which is why both the Host and whois are checked.
    Off until you turn it on in Settings → Devices & security → *Other devices*. A switch
    turned on before this default changed stays on; one never touched is now off, so its
    devices connect with the one-time code once. The owner and each address's owner are re-read at
    most a minute old. **Without a password, a program that forwards outside connections to
    the app over loopback (a raw TCP tunnel such as `ngrok tcp` or `ssh -R`) and passes a
    `Host: localhost` along makes the outside look like this computer** (see "what the app
    cannot see" above), except in the desktop app, which also asks for the owner proof: set a
    password before running one. Settings can also run `tailscale serve` for the user (a free
    HTTPS port, never one another site holds, never Funnel, and nothing at all when the
    current serve configuration cannot be read); that is a call to the local Tailscale CLI by
    its installed path and opens no outbound connection of its own.
- **An error response carries no internal detail** (`server/clientError.js`). A refusal written
  for the learner (most 4xx answers) is sent as written, with any file path in it replaced; a
  failure of the AI model's endpoint says which status it answered and what to check; an
  address you entered yourself (a model server, SearXNG, a search key) that does not answer
  is described by its timeout, network code (`ECONNREFUSED`) or HTTP status, never by the
  error's text; a malformed request body is answered "Invalid JSON" and logs nothing; anything
  else (a 5xx, a file-system, database or programming error at any status) is one fixed
  sentence with a short reference, and the full error goes to the server log under that
  reference. The desktop app runs the server with `NODE_ENV=production`.
- **The settings dump carries no credentials.** `GET /api/settings` returns preferences (theme,
  model choice, feed dials) and nothing credential-shaped: the auth secrets sit behind their own
  `/api/auth/*` endpoints, and the cloud provider key is write-only: `/api/ai/key` stores and
  clears it, `/api/ai/status` answers only whether one is saved. The key itself never travels
  back to a client, in the dump or anywhere else.
- **The settings writer takes only the settings a person sets.** `PUT /api/settings/:key`
  writes a row only when `server/settingsSchema.js` lists it as one the client sets, and only
  in the shape its reader expects (a colour, a number in range, one of a few words, an
  `http(s)` address with no name or password inside it). An unknown name is refused, and so
  is every row the app writes itself: the update check's answer, the fitted scheduler
  parameters, the desktop switches (which have their own routes under `/api/desktop`), the
  embedding settings. The addresses the app sends requests to (the model's, the local
  model's, SearXNG's) and the provider choice change only from this computer or with the
  password, through this writer and through every other door to them: adding, editing,
  choosing or removing a model connection, choosing which connections a job and its backups
  run on, saving the provider key or a hosted search key, the OpenRouter and ChatGPT
  sign-ins, the embeddings provider, and pulling or deleting a local model. With a password
  set, the doors that add, change or remove an address or key also take it typed again
  within five minutes (see "Changing an AI key" above); choosing among saved connections
  does not. A
  device connected without the password changes everything else, and still reads and tests
  the saved connections and reads each job's models. `settings-registry-gates.mjs`
  fails when the server reads a row that is not in that list.
- **A card's schedule is checked before it is stored.** The review screens compute a card's next
  stability, difficulty and due date in the browser and send them (`PUT /api/ai/flashcards/:id`,
  and the card review in an agent's window). The server reruns the app's own scheduler
  (`server/scheduleBounds.js`) and refuses, with a message the learner can read and nothing
  written: a value outside FSRS's model bounds (stability 0 to 36,500 days, difficulty 1 to 10);
  a review stamped more than a day after the server's clock; a rating whose stability, fast
  trace, interval or due date is more than twice what the scheduler gives for it at the card's
  course target (judged at 0.90 when the course is higher), on the fitted weights or the defaults; and an undo or any other write that gives the card a
  stability or interval higher than its row and review log ever held, or a due date later than
  twice the day its memory falls to 0.70 recall, the lowest target a course can have. The bounds
  catch a broken client, a stale tab and a wrong clock. A client that sets out to push one
  card's schedule out can still gain up to twice per write, inside its own library.
  `schedule-bounds-gates.mjs`.
- **The provider key goes only to the address it was saved for.** It is stored with the origin
  (scheme, host and port) of the base URL it was entered against, and a model call to any other
  origin carries no key. The base URL is a setting, so without this anything able to change it
  could point the app at its own server and collect the key on the next call. A key from the
  environment belongs to the address the environment names: `AI_BASE_URL`, else
  `AI_API_KEY_ORIGIN`, else `https://api.openai.com`. It never follows the stored base URL.
- **Connect OpenRouter makes one request, and only when pressed.** The button (the welcome screen,
  Settings → AI & Models, the feed's setup card) sends your browser to `openrouter.ai/auth` with a
  PKCE challenge, a random state and this app's own address to come back to. It also asks
  openrouter.ai to fill in a credit limit of USD 10 and the label `Terramentor` on the key it
  makes, so a key that leaks can spend at most that; you see both on the approval page and can
  change or clear the limit there. The app sets no limit of its own. You sign in and
  approve there; openrouter.ai sends the browser back with a one-time code and the same state,
  and the server makes one POST to `https://openrouter.ai/api/v1/auth/keys` with that code and
  the verifier it kept in memory. A return whose state is not the one this attempt sent is
  turned away before anything is sent, and the attempt you started stays open. The key it
  receives is stored like a key typed by hand (bound to `https://openrouter.ai`, write-only)
  and never passes through the page. An attempt lapses after ten minutes, and each code and
  verifier is spent once.
- **Saved connections keep their keys on the server, and each key goes only to its own service.**
  Settings → AI & Models can hold several connections (OpenRouter, an Anthropic, OpenAI or Google
  Gemini key, a ChatGPT sign-in, a local server); one is in use. Each key is stored with the origin
  it was entered for, exactly like the key above, and the list the page reads says only whether a
  key is saved and its last four characters. Adding one tests it first, with calls to that
  service only: for OpenRouter its `/key` route, then the model list, then with a model chosen a
  one-word reply. A failed test saves nothing, except a server on your own network (an address
  that resolves only to this computer or a private range), which you may save while it is
  switched off. The hosts are the ones you connect: `api.anthropic.com`
  (Anthropic's own Messages API, not its OpenAI-compatible one), `api.openai.com`,
  `generativelanguage.googleapis.com`, `api.deepseek.com`, Z.ai's `api.z.ai` or
  `open.bigmodel.cn`, Alibaba Model Studio's `dashscope-intl.aliyuncs.com`,
  `dashscope-us.aliyuncs.com`, `dashscope.aliyuncs.com` or `cn-hongkong.dashscope.aliyuncs.com`,
  Moonshot's `api.moonshot.ai` or `api.moonshot.cn` (each lab at the one region you chose), and
  for the thinking levels a model offers, the router's public model list at `openrouter.ai`. Where
  a lab publishes no model list, the test is the one-word reply from the model you typed.
- **A model request goes to the address you entered and stops there.** Calls to a model
  endpoint, and to your own Ollama or SearXNG, never follow a redirect: an endpoint that answers
  with one gets an error naming where it pointed, and nothing (key, prompt or document) is sent
  on. Those addresses may be on your own computer or network, because that is where such
  servers live, but never a cloud metadata address (`169.254.0.0/16`, `100.100.100.200`,
  `fd00:ec2::254`, or one of them written inside an IPv6 address), checked by name as well as
  by number; an IPv6 link-local address (`fe80::/10`) is refused when typed as a number, while a
  machine name on your network may resolve to some beside its ordinary addresses
  (`server/netSafety.js`, `assertNotMetadata`). Every answer is read with a
  ceiling (16 MB for a model's reply, 1 MB for one line of a streamed one, less for search and
  sign-in answers; `server/httpBody.js`), and a failed call's body is cut down to the endpoint's
  own error fields before the page or a log sees it, since some servers quote the request back.
- **A job you give its own models, or a backup model you add, sends that work to those
  connections.** Settings → AI & Models can give each kind of work (the conversation, creating
  courses, questions, checking answers, reading pictures, short tidy-ups) its own ordered list of
  models from your saved connections, and the main model a list of backups. A request goes to the
  first model in its list, and to the next only when that one answers with an error, answers
  nothing, or cannot be reached; never after a cancel or a timeout, and never after any of the
  answer has arrived. A job with its own list uses only that list, so text you keep on this
  computer is not carried to a cloud backup; if every connection on that list is removed, the job
  stops and asks you to choose again rather than falling back to the main model. With nothing
  chosen, every request goes to the connection in use, as above. The job that checks answers is
  sent the topic's material with each question it checks, as the job that wrote the question was:
  the topic's Overview, the notes filed under it and the lesson parts written for the topic (for
  a feed question, its own part and the parts before it), cut to fit 9,200 tokens, each cut
  marked, so a model you choose for checking receives that text
  too; your private notes on the topic are not sent to it, nor to the job that wrote the question. Each key still goes
  only to its own service. Beside each model on that screen the server shows its price and, for
  the job that reads pictures, whether the model can, asked of that model's own connection only:
  OpenRouter's public model list and its `/models/<id>/endpoints` route, or a local Ollama's own model details.
  Nothing is asked of a provider that publishes neither. The screen also notes when each job last
  moved on to its next model; that note stays in the library and holds only the time, the model's
  name, the kind of failure and its HTTP status.
- **Continue with ChatGPT uses OpenAI's open-source sign-in, and only when pressed.** The server
  opens a listener on `127.0.0.1` (port 1455, or another free one) for that one attempt and sends
  the browser to `auth.openai.com` with a PKCE challenge, a fresh state and nonce, and a random
  host id this install keeps (`urn:uuid:…`, not tied to you). The callback is exchanged for tokens
  at `auth.openai.com`, the ID token's signature is checked against OpenAI's published keys, and
  the tokens are kept with the API keys in the credentials file beside the library, never sent
  to the page. Requests then go
  to `api.openai.com/v1/responses` with `store: false`, and count against your ChatGPT plan.
  Removing the connection asks `auth.openai.com` to revoke its refresh token; it is removed here
  either way, and if OpenAI does not confirm the sign-out the app says so and points to ChatGPT's
  own settings, where the app can be disconnected. Because the callback is
  `127.0.0.1`, the sign-in works only in a browser on the computer the app runs on.
- **AI-generated visuals run sandboxed, and cannot send anything out.** p5 sketches, 3D scenes
  and compiled widgets execute in `<iframe sandbox="allow-scripts">` with no same-origin access.
  The libraries a scene or a widget may use (three.js and its add-ons, D3, KaTeX, Matter.js, a
  world map) are bundled into the app at build time and written into the frame's document; the
  frame loads nothing from an address to get them. For a widget that uses modules or a worker,
  the frame's policy also allows scripts from `blob:`, code the document already holds; a worker
  started that way inherits the same policy, and a widget that names any other library in an
  import is refused before it is stored (`server/widgetStage.js`). A name the code only makes up
  while it runs is refused by the policy.
  The frame loads `/sandbox.html` (`server/sandboxFrame.js`), served with a policy of its own,
  and the page posts the sketch or widget document into it: a frame built from `srcdoc` would
  inherit the page's `script-src 'self'` and could not run the inline script it is made of.
  That shell policy allows inline script and nothing that loads from an address, and the
  document adds its own policy on top.
  The model writes their code, so it could write into that code whatever it has read; three
  things keep it in the frame. Each frame's own policy (`default-src 'none'`) refuses every
  fetch, socket and remote load. The app's enforced `frame-src 'self'` keeps a frame from
  navigating anywhere but this app, a document of its own making included, which the
  frame's own policy cannot. And the frame's
  first script removes WebRTC, which no Content-Security-Policy covers, and removes any frame
  the code writes inside its own, which would start with WebRTC intact
  (`src/components/visuals/sandboxLockdown.ts`). A newly built widget, or a sketch or 3D scene
  whose code names one of these ways out, is also sent back to be fixed before it runs
  (`server/leavingFrame.js`); a widget built before that check relies on the three layers
  alone. Pinned by `tools/widget-csp-gates.mjs` and, for modules and workers in a real browser,
  `tools/widget-stage-gates.mjs`; the browser half was measured with a local
  listener: a navigation stopped in Edge, Firefox and WebKit; a WebRTC packet, sent directly,
  from a frame the code wrote, or from a document the frame navigated to, stopped in Edge
  (Firefox headless sent no packet even outside a sandbox, and the WebKit tested has no WebRTC).
- **Code answers run on your device, sandboxed, and are given no way to send anything out.** A Python or
  JavaScript answer is run in the browser (`src/runner/`), never on the server: Pyodide for
  Python, QuickJS-ng (compiled to WebAssembly) for JavaScript, both part of the app's own build
  and served by it, never fetched from elsewhere. The page opens `/runner.html`
  (`server/runnerFrame.js`) in `<iframe sandbox="allow-scripts">`, so its origin is opaque: no
  cookie, storage or address in common with the app, and the API refuses its requests. Its
  policy is `default-src 'none'; connect-src 'none'`, with script only from its one bootstrap
  (by hash) and `blob:`; it needs `'unsafe-eval'` and `'wasm-unsafe-eval'` to start the two
  runtimes, and those apply to that frame alone, never to the page. The code runs inside one
  worker that the frame starts from bytes the page hands it, and a worker inherits the frame's
  policy. WebRTC, which no policy covers, cannot be started from a worker (the standard offers
  its peer connection to pages only), and its names are removed inside the worker as well. Each
  run gets a fresh frame, so one question's code never runs beside another's. Time is enforced from outside the code: the worker is terminated 5 seconds into a
  phase, and the page removes the whole frame 2 seconds later if the frame stops answering,
  because the interpreters' own interrupt hooks do not reliably stop a busy loop. Memory is the
  runtime's own ceiling (256 MB for Python, 64 MB for JavaScript), output stops at 65,536 characters (up to 192 KB as UTF-8), and
  the result is read as untrusted data and shown as text. A test's expected value is never taken
  from the question: the reference solution is run on the same inputs, so a model's `expect`
  that disagrees with its own reference grades nothing. Turning it off (Settings → Learning →
  "Run code answers") sends code answers back to the model grader. Pinned by
  `tools/code-runner-gates.mjs` in headless Edge, which goes red when the sandbox is weakened
  (a network route reaches a local listener, the origin is not opaque, a loop outlives the
  limit, a 600 MB allocation succeeds); measured running in Firefox and WebKit too.
- **Instruments run on the server in two layers, a WebAssembly engine inside a separate
  process, and what they draw is checked before it is drawn** (`server/instruments/`). An
  instrument is a small JavaScript module that makes a practice question from a seed; a model
  may write it, so its code is treated as untrusted wherever it came from. It runs in
  QuickJS-ng compiled to WebAssembly (`sandbox.js`), which has no file system and no network.
  No host function is exposed: the seeded random generator and the capped log it is handed
  are written in JavaScript inside the engine, and `Date`, `performance`, `Math.random` and
  `Intl` are removed. Every call gets a fresh runtime and context, QuickJS's own 32 MB
  allocation limit, a 256 KB stack and a 500 ms deadline; the engine's fixed 64 MB WebAssembly
  memory cannot grow, is shared by the calls in one child process (an engine that faults, or
  whose call cannot be cleaned up, is replaced with a new one), and is the ceiling for everything they hold; its log and its result
  are capped inside the engine with references taken before the instrument's code runs, and
  the result again in UTF-8 bytes on the host. The
  engine runs in a child process (`checkProcess.js`, started through `server/isolatedProcess.js`)
  with V8's old space capped at 256 MB, a wall clock of its own (two minutes for a check, one for
  drawing), the server's environment stripped to the operating system's own variables (`PATH`,
  the temp folder) so no key, password or app path is in it, and no database
  handle; one such process runs at a time. A picture is SVG text, and no SVG library is given
  it: `svg.js` reads it against an allowlist of ten elements and their attributes with no DOM,
  refuses everything else (scripts, links, images, styles, any named entity beyond XML's five,
  a DOCTYPE) and anything too large to draw quickly (coordinates, nested transforms or arcs
  reaching beyond a million units, over 100 texts, dash patterns of more than 10,000 dashes),
  and `render.js` draws the resulting tree with canvas calls in the same child, so
  the only text a native parser reads is path data rewritten from parsed numbers. The result is
  a PNG; no SVG an instrument wrote reaches a page. Pinned by `tools/instrument-gates.mjs`.
  A model may build instruments for a topic (`builder.js`), and other models check them
  (`modelChecks.js`). Both use the app's own model calls on the Courses and Checks jobs, to the
  connections already set up, so they add no outbound host. The builder's tools write drafts,
  run and draw them through the same child process, and save them to the course; none of them
  changes what a check does or reads a file, and the code they run has no network. Only `submit`
  makes calls, the checking models' calls described here; it saves the instrument, then records
  the report the checks wrote, as they wrote it. A report the database will not take leaves the
  instrument saved without a verdict, and `submit` says the report was not recorded. A build has its own caps on
  rounds and tokens (a call sent whose connection reports no usable token counts, including one
  that fails part-way, is charged an estimate of what it sent and got), stays on the model it started with, and stops with its drafts saved when
  a call would go to another one; a draft that cannot be saved (empty code, or a copy of
  another instrument) is listed as unsaved, with why. The checking models see what a learner would (the question,
  the options, the PNG the runner drew, a session's brief) or a rubric and answers to grade,
  never the instrument's code. Pinned by `tools/instrument-model-gates.mjs`.
  An outside agent may build instruments too, through the MCP server's build tools
  (`server/agentBuilds.js`, `/api/agent/build/*`, behind the same password check as every
  `/api/agent` route). It drives the builder's own tools (`buildSession`): what it sends is code
  and a manifest, run only in the same child process and sandbox, never evaluated by the route
  or the MCP server; checks 5 and 6 run on the app's own Checks job under the same caps, so
  there is no new outbound host. The model it names is self-reported and stored as such. One
  build per topic holds against the app's own builder both ways; a build is named by a random
  token, ends after 30 minutes idle, and at most 8 are open at once; one call's arguments are
  600 KB at most. Pinned by `tools/agent-build-gates.mjs`; the password check on the route by
  `tools/route-table-gates.mjs`, as for every `/api` route.
- **An upload is bounded in the aggregate, not only per file** (`server/uploadGuard.js`). A
  multipart body is judged on its `Content-Length` before any of it is read: over the route's
  cap it is refused, and a body that declares no length at all (a chunked upload) is refused
  outright, because the per-file caps alone would let a hundred files sit in memory (or, for
  course and library files, on the learner's disk) at once.
  Browsers always declare the length of a file upload, so no supported client meets that refusal.
- **Course and deck archives are bounded where they are decompressed.** Every ZIP-based input
  is first checked for its entry count (`assertZipSafe`), which an archive cannot understate: it
  is how many records its own directory holds. The SIZES an archive declares are written by
  whoever built it, so they are a cheap pre-filter and never the bound. For a `.studyvault`
  course and an `.apkg` deck the bound is applied while the bytes are produced: every entry is
  read through `readZipEntry`, which stops inflating at a per-entry ceiling and refuses the
  file, and every zstd frame inside an `.apkg` is decompressed under a ceiling of its own. An
  uploaded `.docx` or `.xlsx` is unzipped again inside its parser, so every entry is first
  inflated through the same reader under a 300 MB total and discarded. That bounds the bytes, not
  what the parser builds from them, which can be a hundred times larger; so the parser runs in a
  separate process with a 1 GB memory ceiling and a two-minute limit, and a document that needs
  more is refused while the app keeps running.
  An `.apkg`'s collection is a SQLite database, and SQLite runs what a file's schema says when
  it is read, so it too is read, and its notes turned into cards, in a separate process
  (`server/ankiCollection.js`): a collection holding anything but tables and indexes, or a
  computed column, is refused before a row is read, and its schema is opened untrusted. What
  that check cannot see (a column default is still evaluated) is bounded by the reader's 2 GB
  memory ceiling and two-minute limit, and what it sends back is capped at 512 MB. A deck that
  needs more is refused while the app keeps running; one reader runs at a time across every kind
  (`server/isolatedProcess.js`), so other imports and Office text extraction wait for it. A
  reader ends itself if the app stops first, which matters on Linux and macOS,
  where a child process outlives its parent (`tools/anki-gates.mjs`).
  A picture's masks can be SVG files. They are read as data and never drawn, with limits on
  their size, elements and outline points, for one file and for a deck
  (`server/ankiCovers.js`, `tools/anki-covers-gates.mjs`).
  Archive entry names are never used as filesystem paths — media files and vault originals are
  stored under the SHA-256 of their own bytes.

## The extension point

The app can be given one server module and some client modules of a deployment's own. None ship
with it, and a copy built from this repository loads none.

- **Server**: `TERRAMENTOR_EXTENSION` names a JavaScript file. `server/index.js` loads it once
  at start, before the app is built and before anything listens; nothing reads the variable
  again, and no setting, library, file the app stores or request can name a module. Whoever sets
  the server's environment already chooses the code it runs, so the variable opens no new way in.
  The path must be absolute. The hooks it may provide are listed at the top of
  `server/extension.js`; a name not on that list, or a hook of the wrong type, stops the server
  from starting. With none named, every hook is absent and the app behaves exactly as described
  in the rest of this file.
- **Client**: the build includes every module in `src/extensions/` (empty here) and the texts in
  `src/extensions/texts/`. Vite reads the folder when it builds, so a module is part of the
  build that holds it and nothing at run time can add one. `src/clientExtension.ts` lists what a
  module may provide.
- **What a hook can change** is what the person running the server could change by editing the
  code: who is signed in, which settings the page may write, whether a model may be asked at all
  (every request to one, Ollama's too), which model a call uses and the OpenAI-shaped requests sent
  to it (the native Ollama client does not go through that last hook), and when an isolated child process (a file reader, the instrument runner) may start: its
  `childSlot` hook can hold a child back or refuse it, never change what the child runs or is
  given. It may hide the update and desktop controls; refusing their writes is its request guard's job. A
  request its `authenticate` hook signs in counts as holding the password
  wherever the password's own session counts: the network settings, the connected-device list and the
  Tailscale switch, the API key (read, regenerate, delete) and update controls only the owner may
  change. A code that connects a new device, and passing the app on to the tailnet, still take this
  computer or the password typed again. So do the AI keys and the addresses the model's calls go
  to, and a sign-in the hook made has no password to type: with a password set, those writes stay
  refused to it. A request it refuses is refused on the sign-in routes too:
  it pairs no device, sets no first password and ends no sessions. Its `trustProxy` value decides
  which client address and scheme the server reads from a relayed request: the address the sign-in
  throttle counts, the tailnet check behind Tailscale sign-in, the session cookie's Secure flag and
  the address offered to a phone. A request that carries a forwarded header never counts as this
  machine, whatever the value. A module is trusted like the server itself; it is not
  sandboxed. Its own outbound calls, if it makes any, are not in the list above, which covers the
  app alone.

## What is NOT protected

These are the edges of what the app can promise, and what to do at each one.

- **A program running as you is trusted like you.** The protections above keep your library
  from the network, from sites you visit and, in the desktop app, from other accounts'
  programs. A program that runs under your own account is inside all three: it can read the library,
  `terramentor.secrets.json` and `instance.key` as you can, so it can send requests as the
  owner, read your saved keys and change the app's files. That is the line the operating system
  draws for every program you run, and an administrator (root on Linux and macOS) can read
  every account's files the same way. Run software you trust, and keep the system's own
  protections (its updates, its malware scanner, full-disk encryption) on.
- **On a computer shared with other accounts, set a password.** Without one, the desktop app
  answers only the account that owns the library (see "In the desktop app, 'this computer'
  means the account that owns the library"), with two exceptions, both through the app's window.
  One is a page another account serves on another port of `127.0.0.1`, if you open it in that
  window: a browser sends a site's cookies to every port of that site. The other is a program of
  another account that takes the app's own port while the app is away and its window is still
  open, as it is while an update restarts the app: the window goes on asking there. Either
  receives the window's owner cookie. The server accepts a copy of it for 30 days, and for longer
  when the copy is used, since a cookie in use is renewed.

  With a password set, a copy of that cookie opens nothing: every request needs the password, the
  API key or a connected device, whichever account sends it. A signed-in window's session cookie
  is sent the same two ways, though, and a copy of it works until that session ends. One more
  thing a password does not change is who can read the files. A library in a folder other
  accounts can read (on Windows, a portable copy's `data` folder or one on another drive takes
  that folder's permissions) is readable to them directly, so keep it in a folder only you can
  open.
- **A course downloaded to a device can be read on that device.** Its text, cards, questions,
  pictures, sounds and what you have answered in it are kept in that browser's storage, not
  encrypted, so that they open while the computer cannot be reached. The material you uploaded,
  chats, keys and model connections are not part of a download (`server/offlineCopy.js` lists
  what is). The pictures and sounds are those the course's lessons and cards show, fetched from
  the computer a few at a time through `/api/media`, the route the screens use. The app on a
  phone's Home Screen downloads every active course by itself, unless **Automatic downloads** is
  off in Settings → Library & about → Downloads on that phone. Where the browser says the phone
  is saving data, no course comes by itself; where it says mobile data, the text comes and the
  pictures and sounds wait; a browser that does not say (an iPhone's does not) fetches them
  over any connection.
  With a password set, a device that signs out deletes its downloaded courses, pictures and
  sounds included. One that is signed out from the computer (**Sign out everywhere**, a new
  password, a sign-in that ran out) learns of it when it next reaches the computer: from then on
  its courses stay shut until someone signs in there, and until then they open without the
  password. A picture or sound is a file in that storage, and whoever can inspect the browser can
  read it either way. So lock the phone. Before you lend or sell a device, turn **Automatic
  downloads** off on it and remove its downloaded courses.
- **The database is not encrypted at rest.** `terramentor.db` is a plain SQLite file, kept in
  `%LOCALAPPDATA%\Terramentor`, `~/Library/Application Support/Terramentor` or
  `~/.local/share/Terramentor` by the desktop app, in `/data` in Docker and in `server/` when run
  from source. Anyone with read access to your disk or your backups can read everything in it,
  including your private notes. Neither is `terramentor.secrets.json` beside it: keeping your keys
  out of the library means a copy of the library does not carry them, not that the keys are
  encrypted, and any program running as you can read both files. If you need encryption at rest,
  use full-disk encryption (BitLocker, FileVault, LUKS).
- **One library is one person.** Inside a library there are no roles, no per-user data
  separation and no record of who did what (the Activity log below records what the app did,
  for one person). Do not share one library among a class; give each person their own
  library.
- **The password is built for your own networks.** It keeps other people on your LAN or
  tailnet out (scrypt hashing, the sign-in throttle and server-side sign-ins described above).
  The app has no second factor, and it is not built or tested as a public web service. Over
  plain HTTP on a local network, anyone who can read that network's traffic can read the
  password and the sign-in cookie as they pass; Tailscale and HTTPS encrypt them. Reach it from elsewhere over a private network (Tailscale, WireGuard),
  never by forwarding a port to the internet.
- **Your prompts go to whatever endpoint you configure.** If you point the app at a hosted API,
  your lesson content, questions, notes-in-context, photographed paper and your learner profile
  (the lines you wrote about yourself, which go with the requests that write for you or answer
  you, never with the ones that grade you) go to that provider
  under *their* terms. So do passages from your own documents: the assistant's excerpts from your
  vault, and, when a course keeps documents with text, up to four passages of that course's
  documents (about 3,200 characters) with each feed lesson written for it, so the lesson can
  teach from them (`server/lessonSources.js`). Only that course's documents are searched, never
  the rest of your library. With "Let lessons read their topic’s links" on, the same lesson can
  also carry up to two excerpts of the web pages linked on its topic (about 700 characters each),
  so a course with no documents but with links sends those. With embeddings
  on, the topic and part title of each such lesson also goes to the embedding endpoint to rank
  the passages. The animations and simulations in your next unread lessons are drawn before
  you reach them: while the feed prepares lessons, each one's scene brief (the few lines the
  lesson gives for what to draw) goes to the model with the drawing instructions, and nothing
  else of the lesson or about you. These drawings share the 12 an hour the app may start without
  a press. "Draw a lesson's animations ahead of time" in Settings → Learning turns this off;
  a picture is then drawn only when you press Draw it. Text you select in a lesson, in a
  question you have answered, on a flashcard
  whose answer is shown, or in a topic's overview, material or your notes on it goes there when
  you press Explain on it, with the sentence around it, up to 4,000 characters of the lesson
  part, card or text it sits in (for a question: the question, your answer and its feedback),
  and the topic's
  context, cut to fit 2,000 tokens with each cut marked: the course's name and languages, the
  topic's place in the course, its overview, subtopics, the notes filed under it, resource titles
  and your notes on it, the descriptions of the
  pictures on its cards, the titles of topics you completed, and your learner profile. Nothing
  goes when you only select it; the answer is not stored. A file you attach in the assistant
  goes there too: a picture as itself, to the
  chat model, in the message it was attached to and again in the next messages while it is
  among the newest pictures of that conversation (or when the assistant reopens it), and a
  document as its extracted text. A phone photo is redrawn in the browser before it is
  uploaded, which leaves the camera's location data behind. Attached files are stored on your
  machine with their conversation and deleted with it. Local models (Ollama, llama.cpp) keep it
  on the machine. A remote provider's own terms decide what it does with what you send. What
  the app can do is pass on a term you
  set yourself: `AI_EXTRA_BODY` (see `.env.example`) merges a JSON object into every request to
  an OpenAI-compatible endpoint, chat and embeddings alike, which is how you send something like
  OpenRouter's `{"provider":{"zdr":true,"data_collection":"deny"}}`; retention there is decided
  per request, not by an account setting. It is unset by default, it can only add fields and
  never change the app's own, and it is your provider that honours it, not us.
- **Choosing a provider in Settings does not change who can read your prompts.** *AI & Models →
  Where the model runs* lists the companies your router says can serve the model, and
  your choice is sent as a *preference*: if the one you picked is busy the router uses another,
  because a slower answer beats a failed lesson. So it is a speed, price and consistency control,
  never a privacy one: if it matters that a particular company never sees your material, that is
  `AI_EXTRA_BODY` above, which can say `zdr` and `data_collection` and can refuse rather than fall
  back. Building that list asks the endpoint you configured and no other host, and it asks only
  when you open that panel.
- **AI output can be wrong.** The quality gates in `server/feedQuality.js` reduce this and are
  deliberately readable so you can judge them for yourself, but a mastery estimate is built from
  model-generated assessment and inherits its errors. Both chat surfaces say so under their
  input, and every AI-written row records which model wrote it (`generated_by`).
- **The code runner's limits.** Its walls are the browser's: a hole in the browser's sandbox or
  WebAssembly engine is outside what an app can defend, the same exposure as opening any page.
  A Python answer runs in the same interpreter as the question's reference solution, so either
  can reach the code that compares them: an answer written to cheat (one that reads the expected
  values, or rewrites the comparison) passes, and a course's reference solution can mark every
  answer to that question right or wrong, the same trust a course already has over its answer
  keys. JavaScript runs each side in a context of its own and compares the values outside both.
  A value the runner cannot compare (a function, a promise, a generator, an object with no
  equality of its own) makes the run decline, and the model grades that answer. A course can also ship tests too easy to catch much: a run-graded answer is as honest as
  the person at the keyboard and the course's author (already true before: the reference travels
  to the client for grading). A wrong reference solution agrees with itself; the verifier model
  and "This is wrong" are the checks, neither airtight. Python code can reach the worker's own
  JavaScript through Pyodide's bridge (`import js`): every network route from there is refused,
  but memory allocated on that side is not under the 256 MB ceiling, and a single enormous
  result is copied to the page before it is cut down, so such code can exhaust the tab's memory
  and close it, losing an answer not yet sent; your library is on the server and is not touched.
  A run also keeps one processor core busy until it is stopped. The same goes for a
  phone with little memory under a large program. Timing side channels between the frame and
  the page are left to the browser's own mitigations.
- **The instrument runner's limits.** QuickJS checks its 500 ms deadline every few thousand
  operations, so a loop of slow built-in calls can run past it; the child's wall clock then
  stops the run and the instrument fails, after keeping one core busy for up to two minutes,
  and imports that use the same one-at-a-time child process wait behind it. The 256 MB cap is
  V8's old space, not the whole process: the young generation, the engine's 64 MB WebAssembly
  memory and the canvas's pixel buffers sit outside it, the last bounded by the picture size
  limits. The process bounds time and memory; it is not a file-system or network wall: code
  that escaped both QuickJS and Node's WebAssembly sandbox, or a memory-safety bug in the
  native canvas drawing the parsed picture, would run as the app's own user and reach what
  that user can.

## Anonymous statistics

An installed release, the desktop app or the Docker image, shares anonymous statistics with this
project: that it is in use, since when, and its version, system, processor type and language. They
show how many installations there are and which versions and systems to support; downloads do not,
because scripts download the app too. There is no ID in them, and the server keeps only totals.
They are new in version 2.0.1; an older version sends none.
`server/installCount.js` decides, and `server/routes/installCount.js` sends.

- **What it sends:** a `POST` to `https://learn.terramentor.com/site/count`. This is the whole
  first message of a new installation:

  ```json
  {
    "first": true, "newThisWeek": true, "newThisMonth": true,
    "openedAfterDays": [], "since": "2027-02",
    "version": "2.0.1", "system": "Windows 11", "chip": "x64", "language": "nl"
  }
  ```

  | Field | Sent | What it says |
  |---|---|---|
  | `first` | every time | this installation is counted for the first time |
  | `newThisWeek`, `newThisMonth` | every time | it is counted for the first time this week, this month |
  | `openedAfterDays` | every time | which of 1, 7, 30, 90 and 365 days have passed since it was first counted; each is said once, on the first day the app is opened after it |
  | `since` | with `first`, and when `openedAfterDays` says something | the month it was first counted, or `earlier` if the app was in use before counting began |
  | `version`, `system`, `chip`, `language` | once a month | the release (a nightly is only `-nightly`, without its build), the system and its main version (`Docker` in a container), `x64`, `arm64` or `other`, and the language the app is read in |

  On most days that leaves the first four fields, each `false` or empty. Days, weeks and months
  are counted in UTC. The `User-Agent` is `Terramentor`, with no version, and
  redirects are not followed.
- **How it counts without an ID.** The app itself remembers when it was counted, in
  `install-count.json` beside the library, so it can say "the first time this month" instead of
  sending an ID. That file is never sent and is not part of the library, so a library you restore,
  copy or sync brings no count with it.
- **What the server does with it.** It adds one to the totals of the day, the week and the month,
  and once a month one each to the totals for that version, system, chip and language, which are
  kept apart: nothing says which of them came together. It writes down neither the message nor
  the IP address it came from. The address is held in memory only, to limit how many messages
  one connection can send in an hour. The [privacy policy](https://learn.terramentor.com/site/privacy#anonymous-statistics) says the same.
- **You are told or asked before anything is sent.** In most of the EU and EEA the law asks for a
  yes, so there the app asks, once, and counts only after a yes; closing the question is a no.
  Until it is answered, a window opened in another country does not count either.
  Elsewhere, and in the Netherlands, France and Italy, it tells you. In a new
  installation the welcome says it, and nothing is sent before the welcome is over. An app
  already in use shows a line at the top, and nothing is sent before you press OK or, if you
  leave the line standing, before a day has passed. The app decides which by your time zone and
  the regions of your browser's languages (`asksFirst` in `server/installCount.js` has the list), on
  your computer; where you are is not sent. It can guess wrong: some computers in Brussels give
  Paris as their time zone.
- **Turning it off.** Settings → Library & about → About → **Share anonymous statistics**, at any time.
  It works at once: a message that has not left yet is not sent. `TERRAMENTOR_COUNT=off` or
  `DO_NOT_TRACK=1` in the environment the app starts in does the same, and then the app neither
  asks nor tells.
- **No timer.** The message goes out when a window of the app is opened or comes back into view,
  at most once a day, so an app nobody has open makes no connection. If the server does not
  answer, a later opening tries again, at most once an hour while the app runs. If only the
  answer got lost, the server counts that message again.
- **Which installations.** Only the desktop app and the Docker image that the release workflow builds;
  they carry a mark it sets. A checkout, a build you make yourself, a hosted site
  (`TERRAMENTOR_EXTENSION`) and a CI machine (`CI`) are never counted.

## The update check

The app can tell you when a new version has been released. It asks only when you press a button,
or on the schedule you turned on, and it is built to be checkable:

- **"Check now"** (Settings → Library & about → About) is a **button**. A press is you asking, so it
  is allowed to make the request.
- **"Check automatically"** is a separate toggle and **ships off**. Turning it on checks once
  straight away; after that it is one request each time the app starts (15 seconds in) and one
  every four hours while it runs, counted on the wall clock so the hours a computer sleeps
  count too. When the computer wakes and the last answer is over an hour old, it asks once
  straight away, unless checks are failing and the last try was under 10 minutes ago. A failed
  check is tried again 10 minutes later, then 30 minutes after that, then 60, then every four
  hours. Nothing else in the app enables it.
- **What it sends:** an HTTP GET to `https://api.github.com/repos/<owner>/<repo>/releases/latest`
  with a `User-Agent` naming the app and its version, and, from the second ask on, an
  `If-None-Match` header carrying the ETag GitHub gave the last answer, so an unchanged answer
  comes back as an empty `304 Not Modified`. The ETag is a value GitHub chose for its last
  answer; the app keeps it in memory only, never on disk, and a restart drops it. It is the
  one header the app cannot vouch for: if GitHub ever issued a different ETag to each caller,
  echoing it back would let GitHub link this copy's asks to each other within one run. No
  install identifier, no machine name,
  no library contents, no request body. GitHub can see that some copy of the app asked what
  the newest release is, from your IP address (the same thing it would see if you opened the
  releases page in a browser).
- **The channel changes the question, not the count.** On the Stable channel, the default,
  the request is the one above. On Nightly it is a GET to
  `https://api.github.com/repos/<owner>/<repo>/releases?per_page=30` instead, with the same
  header, because GitHub has no "latest prerelease" to ask for: still one request, to the same
  host, on the same schedule. Switching channels makes no request while "Check automatically" is off;
  with it on, the switch checks once, at most once a minute.
- **Who makes it:** the server process, on the schedule above and when you press a button that
  asks (below), never once per page load. The once-a-minute limits are the server's, so the
  number of requests does not depend on how many devices or tabs you have open. While the
  automatic check is on, an open page re-reads the server's stored answer every two minutes
  while it is visible, so a new version the server found shows without a reload; that read
  goes only to the Terramentor server the page came from and never reaches GitHub.
- **The check installs nothing, and downloads nothing.** It only tells you a new version exists.
  The same answer carries the release notes shown under "What's new", so reading them asks
  nothing more of the network. That includes the notes in your interface language: they are
  written once, while the release is built, and stored in the release itself, so your app
  never contacts a translation service and the update check never sends your language. Building them
  sends the release's change titles (the same lines its release page shows) to Anthropic's API
  from the project's release workflow; nothing from any install is part of it.
- **Turning it off stops it immediately**: the timer is cancelled, not merely ignored.

### Installing an update (the desktop app)

On the desktop app, the update button downloads and installs the version the check found. It
does nothing until you press it, twice: once to download, once to restart into the new version.
Docker and git installs are shown the command to run instead (see below).

- **What it downloads:** the release's `manifest.json` and its signature `manifest.json.sig`,
  and then, by HTTP Range requests, only
  the files that changed, from the release's zip on `github.com/<owner>/<repo>/releases/download/`
  (GitHub redirects the bytes to its file host). Between two releases that is typically a few
  megabytes of a ~160 MB zip. A server that refuses ranges gets the whole zip instead, resumed
  after a cut. The `User-Agent` names the app and its version, as for the check.
- **What is read on this computer, and when.** An update keeps every installed file that did
  not change, after checking its SHA-256 against the release. The app remembers the files it has
  checked in `.update/checked.json`, inside its own folder: for each one the file system's
  identity of it, its size, its modification time and its hash. A file for which all of that
  still holds is not read again for the next update; any other is. Once a check has found a newer release, a
  copy that can update itself reads its own installed files ahead of the press, slowly and only
  inside the app's folder. That reading sends nothing and downloads nothing. The record saves
  reading and proves nothing by itself: whoever can change it can already change the app.
- **Each press asks again first.** "Download" and "Restart to update" each repeat the check
  above once (the same single GET, at most one a minute however often it is pressed), so the
  press acts on the newest release rather than on an answer from hours ago. A copy staged
  earlier is not installed once a newer release is known: Restart downloads the newer one
  instead and says so. If GitHub cannot be reached, the press waits for that request to time
  out (8 seconds at most) and then uses the answer it already has, but only one this running
  copy received from GitHub itself; a stored answer it did not receive is never downloaded.
  The check's answer, channel and consent are written by the server alone: the settings
  endpoint refuses those rows.
- **What it accepts:** the `manifest.json` (and `manifest.json.sig`) of this repository's
  release with the offered tag and nothing else, judged by its address after normalising (exact origin, that release's
  folder, one plain file name, no query or fragment); only for the version the check offered,
  only one newer than the running copy, so nothing is ever downgraded; and from it only the
  package named for that version and this platform (`Terramentor-<version>-<platform>.zip`),
  by the same rule. Each file in the zip is inflated to no more than the size its table of
  contents states. Every file is checked against the release: the manifest names the SHA-256 of the
  package's file list, and the file list names the SHA-256 of every file. A file that does not
  match is thrown away and nothing is installed. The checks prove the files are the release's.
- **Signed releases.** That the release is the project's rests on its signature, not only on
  where it came from: `manifest.json.sig` is an Ed25519 signature of the manifest's exact
  bytes, and the app carries the public keys it accepts (`RELEASE_KEYS` in
  `desktop/updateCore.js`, a list so a key can be replaced). There are two keys, one per
  channel, and each signs only its own channel's manifests. The stable key is used only after
  the maintainer approves the release run on GitHub; the nightly key signs without anyone. A
  copy on the stable channel downloads stable releases signed with the stable key only; one on
  the nightly channel takes either channel, each with its own key. Staging records the channel
  the signed manifest names, so a nightly downloaded before a switch to the stable channel is
  not installed on Restart; switching back before another release is downloaded makes it ready
  again. Which channel a copy follows is a setting its server keeps: the updater is handed the
  channel read when Restart was pressed, and a switch while it hands over is refused until the
  copy has opened again. The updater refuses a staged release of another channel and leaves it
  staged, unless `ready.json` names a different channel than the signed manifest. That keeps a
  mistake from installing it, but it is the server's word, not a second key check. Every manifest names an
  expiry date (a year for a stable release, 30 days for a nightly, from when the release
  workflow wrote it); an expired one is not installed with one click, and the update panel sends you
  to the release page instead. An unsigned release, a
  bad signature or a key the app does not list is refused before anything else is downloaded,
  and **checked again by the updater** before anything is moved (below). You can check a
  download yourself: `gh attestation verify <zip> -R ValeraZSD/terramentor` shows that the zip
  was built by this repository's release workflow.
- **From which version.** Copies from 1.3.0 have the one-click updater but no signature
  check, so they take the first signed release the way they took earlier ones. From that
  release on, every one-click update must be signed. The zips are not Authenticode-signed or
  notarized (see the desktop launcher warnings in `docs/INSTALL.md`).
- **Who installs it:** not the server. The server stages the files in `.update/` inside the
  app's own folder and never touches the app's files. "Restart to update" hands over to the
  launcher, which starts a separate updater process (`desktop/updater.js`) after the app has
  exited. The updater takes nothing that was staged on the server's word: it checks the
  release's signature again with the keys of the version installed, takes the file list's hash
  from that signed manifest, checks every staged file again (by its hash; an unchanged file that is still a hard link to
  the installed copy, by size and file identity: it was hashed for this update or an earlier one), swaps the folders,
  starts the new version, and puts the previous one back if it does not start within two
  minutes, or within thirty while it is still preparing a large library. "Started" means the new server answered a fresh random challenge with a proof made
  from a key kept in the data folder (`instance.key`, see "In the desktop app, 'this computer'
  means the account that owns the library" for who can read it), the same
  check the launcher uses to decide that a copy is already running; another program answering
  on the port does not count. A swap cut short (power lost) is undone by the app's next start,
  which runs `desktop/recover.js` from the updater's folder before anything else: it only moves
  back the files the updater's own record names.
- **Who may press it:** this computer, or a session signed in with the password. While no
  password is set, a device that is in (see "What is protected") may press it too: it has no
  password to sign in with. Once one is set, a device connected by its key without the password
  reads the update panel but cannot download, install, check or change the update settings. So the most anyone who may
  press the button can do is make your copy install the newest official release, which is
  what pressing it does.
- **What it never touches:** your library. It lives outside the app's folder (or in the
  portable `data/` folder beside it, which the swap never moves), and the database is backed
  up before a new version migrates it, as on every upgrade.
- **Docker** cannot update itself without access to Docker's socket, which would hand the app
  control of every container on the machine, so it does not try: the panel shows
  `docker compose pull && docker compose up -d` with a copy button. A tool that updates
  containers automatically (a Watchtower fork, for example) needs that socket, so it then
  controls your containers, not this app.

## The Windows installer

Windows has two downloads of the same app folder: the zip, which writes nothing to the
registry, and `Terramentor-<version>-win32-x64-setup.exe` (Inno Setup,
`desktop/installer/Terramentor.iss`).

- **Per user, never elevated.** The setup runs with `PrivilegesRequired=lowest` and never asks
  for an administrator. It installs into `%LOCALAPPDATA%\Programs\Terramentor` and writes only
  under `HKCU`: the entry in Windows' list of installed apps, and the `.studyvault` file type
  (`Software\Classes\.studyvault` and `Software\Classes\Terramentor.StudyVault`, with its icon
  and the command `Terramentor.exe --open "%1"`). Nothing is written machine-wide, and no
  service or scheduled task is installed.
- **The one-click updater keeps working.** The folder is the user's own, so an update replaces
  it in place as it does a zip copy (above). The setup's own files sit in `uninstall\` inside
  it, a name no update moves (`NEVER_MOVED` in `desktop/updateCore.js`). After an update the
  app sets the version shown in that list of apps: one `reg add` of `DisplayVersion` under its
  own entry, made only when the entry exists.
- **Uninstalling never touches the library.** It removes the app folder's files, the Start Menu
  entry, the file type, the entry in the list of apps, and a "Start when I sign in" shortcut
  only when that shortcut starts this copy. The library (`%LOCALAPPDATA%\Terramentor`, or
  wherever it was moved), a `data` folder kept beside the app and `library-location.txt` stay.
  Files are cleared only from a folder that holds a packaged app (its `build.json`), and a
  junction inside it is removed without following it.
- **An older setup does not run over a newer copy.** It reads the installed copy's version
  from the folder itself (a one-click update changes it without the setup) and stops, changing
  nothing: an older version may not open a library a newer one has migrated.
- **How it is built.** In the release workflow, beside the zip and from the same folder. Inno
  Setup is not on GitHub's Windows runner image, so the workflow downloads it from its own
  project's GitHub release and refuses it unless its SHA-256 matches the digest pinned in
  `.github/workflows/release.yml`. The setup is then installed on the runner's own account,
  reinstalled, refused when older and removed (`tools/installer-check.mjs`) before it can be
  published. It is not Authenticode-signed either, so Windows SmartScreen warns the first
  time; `gh attestation verify <setup.exe> -R ValeraZSD/terramentor` shows it was built by this
  repository's release workflow, as for the zip.

## Opening a course file from the file manager

In the desktop app, a `.studyvault` file opened from the file manager (on Windows through the
installer's file type, on Linux through the file type `install-desktop-entry.sh` adds), dropped
on the program, or named with `--open <file>` opens in the app's window on the course's page.
**Nothing is imported until you press Add there**; a whole library asks first.

- **A file's path never goes into an address.** An address is something any program, web
  page or link on this computer can open, and a page that read the file an address named would
  read whatever file that address said. So the launcher that was handed the file registers it
  with the running server (`POST /api/desktop/open-file`, `server/openedFiles.js`), gets back a
  random 256-bit token, and opens the window at `/#open-file=<token>`. The token is in the
  address's fragment, which the browser does not send to any server, and the page removes it
  from the address as it starts.
- **Only the library's owner can register a file.** The request is public, because the launcher
  has no session, so the server answers it only with a proof: an HMAC-SHA256 under the
  library's `instance.key` (the key the launch and update checks use, readable by this user
  only) over a fixed label, a fresh random nonce, the port the request arrived on and the path
  itself. A proof made for one file or one port proves nothing for another. A nonce is refused
  while the server remembers it (ten minutes, the life of a token); a proof replayed after that
  registers the same file again, which only the library's owner can then read. Anyone who can
  read that key can read the file anyway, so a registration gives its sender nothing they did
  not already have; a web page cannot read the key at all.
- **What can be registered.** An absolute path of at most 4,096 characters with no NUL byte,
  ending in `.studyvault`, that names a regular, non-empty file of at most 1 GiB (the import's
  own ceiling). Windows' device and raw namespaces (`\\.\`, `\\?\`) are refused before the file
  system is asked. A network path (`\\server\share\course.studyvault`) is read like any other
  file, with your account, as a double-click on it in Explorer would.
- **A token is good once, for a short time.** At most 16 files wait at once, and a token not
  asked for within 10 minutes lapses. The read that hands the file to the page spends the
  token whether it then succeeds or not, so a reload, a second window or a copy of the address
  gets nothing. The file is checked again when it is read (still a regular file, not empty,
  within the ceiling), and no more bytes are sent than that check counted.
- **Only this computer reads it.** `GET /api/desktop/opened-file/<token>` is behind the password
  when one is set, and a device connected by its key without the password is refused even with
  a valid token: the bytes come off this computer's disk. The answer is `Cache-Control:
  no-store`; the file name travels percent-encoded in a header, never in a path.
- **A hostile course file.** A `.studyvault` may be anyone's. To show it, the page reads only
  the one entry it needs (the course's `manifest.json`, or a library's `library.json`), sliced
  out of the file rather than held whole (`src/utils/courseBundle.ts`): the zip directory is
  capped at 16 MB, the 64-bit zip forms are refused, the entry is inflated under the server's
  own ceilings (64 MB for a course, 4 MB for a library's list of at most 1,000 courses) and
  stops at the ceiling while it streams, and a name listed twice in the directory is refused,
  since the importer would read one of the two and the page must show the one it reads. What
  the page shows is display only. Add sends the file through the ordinary import, which reads
  and checks the archive again from the start under the bounds in "Course and deck archives
  are bounded where they are decompressed" (above).
- **On Windows, the double-click.** Explorer runs `Terramentor.exe --open "%1"`, quoting the
  path itself. When the app is already running, the second start hands the file over through
  the launcher script and the proof above; the signal that brings an open window forward
  carries no data. `tools/open-file-gates.mjs` holds the launcher's and the Windows program's
  reading of the arguments to the same rule, and every refusal above to a case.

## Web search for answers

The assistant can look something up while answering. It is the only thing in the app whose
search terms are written from **what you typed** rather than from a title the app already
holds, so it is described here in the same detail as the update check, and it is said where
you set it up and under every message box while it is on.

- **On in a new library, one switch to turn off.** Settings → Web & research → "Let answers
  use the web" is one switch. A library this version creates starts with it on, for every
  model and provider: a local model and a hosted one search the same way. A library made by an
  earlier version keeps what it had, which is off unless you turned it on, so an update
  switches nothing on (`server/database.js` writes `off` for such a library the first time it
  opens it, and `tools/ai-tools-gates.mjs` boots both kinds). The welcome screen says it under
  the model step, and the Settings switch says what is sent, including that photos for answers
  are looked up on Wikimedia Commons under it ("Photos in the assistant's answers"). Off, no
  code path here opens a socket.
- **Who decides, once it is on.** The model does, for each question: it is asked whether
  answering needs anything looked up, and most of the time the answer is no. The switch is
  the permission; the model chooses the occasion. Each chat says under its message box
  whether it can search at all, so the state is not something to remember. To keep a
  question to yourself, turn the switch off before you ask it.
- **What it sends.** The app never sends your question. The model decides, while it answers,
  whether anything needs looking up, and if so it writes its own search terms: up to
  three per round, never more than twelve for one question however many rounds it takes, and
  for most questions none at all. Those terms go to DuckDuckGo, Wikipedia, GitHub and (when
  you have configured one) your own SearXNG instance, followed by an ordinary page fetch of
  the top result or two. The same code and the same URL vetting as resource curation
  (`server/netSafety.js`: private and loopback addresses refused, every redirect re-checked,
  a 301, 302 or 303 never replaying a request body, a hop to another site carrying only plain
  headers (`Accept`, `Accept-Language`, `User-Agent`, `Content-Type`) and so never a key of
  any name, and the connection made to the very address that was checked, so a name that answers
  differently the second time it is asked still cannot reach your own machine or network).
- **What comes back is read as material, never as instruction.** A fetched page, like an
  imported course or a document in your vault, is text that neither you nor this app wrote, and
  the model picked the page out of search results. Each arrives labelled as reference material, with the model told that a
  page addressing it, telling it to ignore its instructions, or asking it to repeat anything
  else from the conversation is the page being quoted rather than anyone to obey. That is a
  prompt instruction, not a proof: it is why the queries are shown to you and kept with the
  answer, and why the switch exists at all.
- **The engines are extendable by key, and only by key.** Settings → Web & research →
  "Advanced search" accepts an API key for a hosted search engine (Tavily, Brave, Jina).
  A saved key adds exactly that engine's host — `api.tavily.com`, `api.search.brave.com`,
  `s.jina.ai` — to the outbound set. What each host receives is the search terms the model
  wrote and your key, and nothing else about you; the key is stored in the credentials file beside
  your library (not in the library itself) and is sent to its own service and nowhere else. No key saved, no connection to that host — the
  built-in sources above are the whole set until you add one.
- **So you watch it happen, and it stays there.** Each lookup appears in the conversation the
  moment it is asked for (`Searched the web “…”`) and fills in with what came back. It is
  stored with the answer, so reopening the conversation next week still shows exactly which
  queries were sent, and copying the answer takes them along: a model choosing the words is
  exactly why that record is kept.
- **A page the assistant offers to save is opened when you press Save, and not before.** When
  it prepares a link to keep on a topic, the preview shows the address and opens nothing: the
  address is the model's, and drawing an answer must not send a request anywhere. Pressing
  **Save link** fetches that one address — to refuse a page that does not exist and to read the
  page's own title — through the same `server/netSafety.js` path, reading at most the first
  64 KB and giving up after 10 seconds (`server/assistantChecks.js`), under the same switch.
  With the switch off the page is not opened, and the preview says it was not checked
  (`tools/assistant-edits-gates.mjs` §5).
- **What it does with the result:** the pages become numbered SOURCES the model must cite, not
  text it may quietly absorb. An answer that used a page ends with a link to it, so you can
  check the claim. That closing Sources line is written by the app from what the turn really
  retrieved; one the model wrote itself is dropped (`tools/citation-gates.mjs`). The page you
  are on reaches the assistant the same way, as reference material: its titles and text are
  yours or a model's, never an instruction (`tools/ai-tools-gates.mjs`). Unattributed web text in an assistant answer would be worse than no web at all:
  it would look exactly like the model's own knowledge.
- **The app attaches nothing about you.** No account, no history: the search terms and a page
  fetch, from your IP, the same as typing them into that search engine yourself. The terms are
  written by the model, which has your question and any library text the turn read in front of
  it, and nothing checks a query against that text, so a query can carry words from it. The
  model is told never to put your notes or library text into a search, and every query is shown
  to you as it runs.
- **The assistant can also search your OWN library** (course names, topic titles, resources
  and vault documents) and read one course in depth to answer questions about what you already
  have. That is a query against your own SQLite file: it opens no socket and is not part of
  anything above.
- **The assistant can find a setting and say what it is set to** (`find_setting` and
  `read_settings`, `server/settingsTools.js`). They read only the settings on a fixed list
  (`server/settingsIndex.js`), never a password, an API key, a token, a pairing code or
  anything in the credentials file: those settings are found and said to be private, never
  read. A saved AI connection is read as its provider and model only (no key, account or
  address), and a model name that looks like a key, or is not a plain name, is withheld. A
  search engine's address is read only as set or not set, and sync only as on, off, or
  not possible because other computers sync with this library. Free text such as your learner
  profile is read as one line of at most 400 characters. Both only read; the
  answer may carry a button that opens the setting
  (`tools/settings-search-gates.mjs` seeds fake credentials in every place they live and fails
  if any comes out).
- **The assistant can change a setting you ask it to change, from a written list, and no other**
  (`server/settingsGuide.js`, one line per setting with what it does and who may change it).
  Three levels:
  - **At once, with Undo:** how the app looks, reads and is operated (theme, text, spacing,
    motion, language, read aloud, single-key shortcuts, icon, background), adding a search link
    and turning one on or off.
  - **Prepared, for you to press Apply:** removing a search link you added, and every change to
    how you are scheduled, measured or taught, to the AI switch, to whether answers may use the
    web, or to the activity log.
  - **Never:** passwords, keys, pairing, devices, network settings, sync with your account, AI
    connections and which model is used, the screen teacher and its session records, talking with
    the tutor and its cost limit, updates, import, export and restore. It says where they are and gives you the button.

  Every value is judged by the server under the rules your own edits pass, and compared with
  what is stored at that moment: a press on a change that no longer fits writes nothing and shows
  what is there now. (An appearance setting named in an answer is set by the page itself, as its
  own control in Settings sets it; what it replaced is kept with the answer.) Every other change is recorded with what it replaced
  (`server/settingChanges.js`, `tools/setting-changes-gates.mjs`).
- **"At once" needs your own typed words.** An answer reads web pages, documents, attachments
  and old conversations, and any of them can hold a sentence that asks for a change. So before a
  change is made without a press, one separate model call is shown only what you typed (this
  message and up to two before it, without anything pasted, dropped in or tapped) and the change,
  and says whether you asked for exactly that (`server/askedFor.js`). An earlier message whose
  change was already made does not ask for another. No typed words, no clear
  yes, an error or a timeout: it waits for your press. An appearance setting named in an answer
  is held to the same check, and an answer that names one in a way the server does not read, or
  one setting twice with two values, changes none of them without a press. The one case without it: you tapped an answer the assistant offered,
  in a conversation with no such text on record. The call is a model's verdict and not a
  proof, which is why everything it opens can be undone and why no deletion and nothing that
  schedules, measures or grades you is behind it. Two things are never on that record: an answer
  you got earlier in the same conversation may have been written from library excerpts, and the
  names of your courses and topics are always in front of the model. After a tap they could name
  an appearance setting, which is applied with its Undo beside it; everywhere else your typed
  words are asked for.
- **A search link sends what you look up to its site, so its address is held to more.** It must
  be https, may hold nothing that a browser reads as another site than the one shown (a
  backslash, a line break, an escaped host), and is shown whole in the box under the answer. It
  is added at once only when you typed that whole address yourself, with nothing added or left out, or named a site whose
  search address the app knows and the address is exactly that one (the list is
  `server/knownSearchSites.js`, about thirty sites). A trusted site is not enough: a form or a
  redirect can stand on any of them. Every other address waits for your press.
- **Nothing else the model says writes to your library.** What the assistant proposes is a button
  under its answer, and only your press adds it: a mastery check, a flashcard, a problem report,
  and also changes to what you already have: a course's name, icon,
  colour, description, status (including archiving it) or daily new cards, a topic's title, a
  web page kept as a link on a topic, a file from the conversation saved into a course or a
  topic, and a new course, which only fills in the New course dialog for you to create. A change
  shows its before and after, Apply writes only if the fields still hold what the preview
  showed, and Undo puts back what was there (`server/assistantEdits.js`). Each value passes the
  same rules as your own edits, never the model's word. What it may change without a press is the
  list above, each shown with an Undo.

## The icon and colour of a new course

In the New course window, a title you have finished typing (you leave the field) goes to the
model you connected, which answers with one of the app's icons and one of its colours
(`server/courseLook.js`). This happens before you press Create. It sends the title and the
names of the icons and colours to pick from (the colours your other courses use least),
nothing else in the window. With no title typed, the title of the first file or link you added
is sent as soon as it has been read. Once you have chosen an icon or a colour yourself,
nothing more is sent for it. With no model connected nothing is sent.

The same goes for a deck's name when you import an Anki deck (its name in the file, as soon as
the preview shows it) or make one from a word list, and when the assistant makes a deck you
asked it for: the name is sent, never the cards.

## Photos for topics learned by sight

A course about telling things apart by how they look (buildings, plants and animals,
artworks, road signs) is taught with real photos of named examples, or for a sign or symbol
its drawing, found in Wikimedia Commons (`server/topicPhotos.js`).

- **A switch, on by default, and only for creation.** Settings → AI & Models → Model jobs →
  "Photos" sits beside "Resource hunting". With it on, a course you create with AI looks for photos once
  its outline is written, as a task in the task list that you can stop. With it off, creating a
  course opens no connection for photos. A course that has no photo and has never been through
  a whole-course search (one made before photos existed, or with the switch off) offers **Find
  photos** among its tools: pressed, it runs the same search creation would, for that course.
  On a topic that has examples, **Look again** runs the same search for that topic only. Both
  run when you press them, with the switch on or off (like **Find resources**: a press is the
  request). Examples the archive was too busy to answer for are looked for again by themselves
  about 10 minutes, 1 hour and 6 hours later, at most three times and only those examples, also
  after a restart; with the switch off, only where you had pressed for the search. No other connection for photos starts when the app
  starts, with one exception: a deck with photos you asked for that was cut off goes on ("Photos
  for a deck"; a list of words goes on the same way, "Recordings for a deck of words"). Otherwise it only makes, from photos already kept, the cards that have none yet.
- **Where it connects.** `commons.wikimedia.org` (the archive's search),
  `en.wikipedia.org` (when that search is full or finds nothing: the lead picture of the article with
  the example's name, by title), on a server given a key `api.openverse.org` (below), and the archive's file
  hosts `thumb.wikimedia.org` and `upload.wikimedia.org` (the chosen photo, at the 960 px width
  the archive keeps rendered; the archive's `utm_` tags are taken off the address first). A
  drawing is fetched only as the PNG the archive renders of it at that width, never as the SVG
  file itself; a drawing with no such rendering is not kept, and the PNG is laid on white
  before it is stored, so the library holds no SVG.
  Nothing else: the app downloads only the addresses the archive itself answered with,
  never an address a model wrote, and a redirect to any other host is refused. Both go
  through `server/netSafety.js` like every other fetch.
- **What it sends.** Search words for each example (written by the course's model from the
  course name, its description and the topic titles, or carried by a course file you imported;
  your notes and documents are not in front of it), with a filter for bitmap and drawing
  files; a
  User-Agent naming the app, its version, its project page (or the update repository the
  server was started with, `UPDATE_REPO_URL`) and the Node.js version it runs on, because Wikimedia refuses anonymous clients, and your IP, as a browser
  would. No key, no account.
- **Openverse, only on a server given a key** (`OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET`
  in its environment; no screen shows or takes them, and no build carries one;
  `TERRAMENTOR_OPENVERSE=off` turns it off). When Commons' own search is full or finds nothing, the
  example's search words go to this search engine for free pictures, which is asked for files of
  Wikimedia Commons alone. It only names them: each is read on Commons before it is used, so the
  licence, the author and the picture never come from Openverse. An answer that is not one leaves
  it alone for ten minutes. That part of the search was made using
  Openverse; the app is not endorsed or certified by it.
- **A memory shared by the libraries of one server, off unless its operator sets one**
  (`TERRAMENTOR_PHOTO_MEMORY`, `server/photoMemory.js`). It keeps a place's name, the Commons file
  that showed it, that file's author, licence and source page, and the day they were read. Nothing
  says who asked or for which course, and a name is kept only when every word of it stands in the
  archive's own text for the file. The next course reads the file's record on Commons again, without a search.
  Give the file to the account the libraries run as and to no other: whoever can write it can
  suggest a free picture on Commons for a place, though not its licence, its credit or a file from
  anywhere else. A library that may only read it still keeps out what was removed. With no such
  file, or one that fails, the search runs as if there were none.
- **A photo taken out.** `node --env-file-if-exists=.env server/removedPhotos.js "File:Name.jpg"` on such a server removes a
  photo from the memory and, within the hour, from every library there, with its
  place under answers; `server/removedPhotos.json` does the same in every copy of the app with its
  next update. The command takes the photo's Commons address too, and needs the memory to exist. A
  card that asks nothing without the photo goes with it; one already answered is withdrawn and its
  answers are kept. The same picture added by the learner is theirs and stays.
- **A deck with photos** asks Commons alone, neither of the two above.
- **How often, and how much.** One request at a time, at least a second apart, each given up
  after 30 seconds. A "slow down" answer (429, 503 or a lag notice) is waited out once, for as
  long as its `Retry-After` asks between 1 and 120 seconds (5 when it names none); the same
  request answered so a second time stops the run. When only the archive's search says it is full,
  the example is asked for by the words alone and by the start of a file's name, and then again
  after the other topics, at most three rounds with pauses of 10, 30 and 60 seconds; a run begins
  no search past 240 requests. A search answer is read up to 2 MB and a photo up to 4 MB, and a larger one is
  dropped. At most 12 topics a course and 4 examples a topic are searched.
- **Which topics.** The course's model is shown at most its first 60 topics and picks at most
  12 of them; a larger course gets photos only among those.
- **What is kept.** Only photos under CC0, public domain, CC BY or CC BY-SA, of a sensible size
  and shape, that the archive does not mark non-free or restricted. Each is stored in the
  library's media folder, so the course works offline, with the author, licence and source page
  the archive records for it; a press on a photo opens it full screen with that credit, with links, along the bottom.
  Where a photo is asked about (a round of "Which one is this?", a photo card's front) the
  credit waits until the answer is given, because an author or a file page often names the
  place; small previews in a card list or the card editor show none. A JSON export carries the credit, a course bundle the files as well. The credit is the
  archive's record, copied as it stands: Wikimedia gives no warranty on it, and neither does
  this app.
- **What the app does to a photo.** The stored file is the archive's own 960 px copy, unchanged; a
  drawing's see-through ground is filled with white. Marks are kept apart from the file and drawn
  over it on the screen, and the credit then says "Marks added by Terramentor". A small preview
  shows the middle of a photo; a press shows all of it. CC BY and CC BY-SA allow this, also in
  something that is sold, as long as the credit stays. CC BY-SA adds that a changed version you pass
  on goes under the same licence: if you publish a marked or cropped copy of such a photo
  yourself, put that copy under CC BY-SA too. It does not reach your notes, cards or course around it.
- **People and brands.** A licence covers the photographer's rights, not those of a person or a
  trademark in the picture. The model that picks is told never to choose a photo whose subject is a
  person who can be recognised, or a brand or its logo, unless the example is that person or brand,
  and a file the archive marks with such a restriction is left out. That is care, not proof: look before you publish.
- **Models.** The course's model names the examples and picks among the search results by
  number. When the vision job's model is known to see images, it also looks at each photo
  before it is kept (at most 24 a run). Marks on the photos (boxes, ovals, arrows naming the
  parts to look at) are placed only when the vision job's model is one its server says sees
  images (Ollama's own word, or an OpenAI-compatible catalogue such as OpenRouter's listing
  image input): after the search, each photo not marked yet (at most 48 a run) is sent to that
  model with what the photo shows, then sent again as a copy with the marks drawn on it, so a
  second look keeps only the marks it confirms. Only the marks' shapes, positions and short
  names are stored, with the names of the models that placed and checked them. A photo too
  large to decode is never sent. In a lesson of several parts, before a part is written
  while photos have no part yet and more than one part could take them, the course's model is
  sent the topic's title, the parts' titles and focuses and what each of those photos shows
  (words only, no image), and answers which part shows each.
  These calls go to your configured endpoints, like the rest of course creation.
- **The activity log** records each run as numbers only (topics, photos found, requests).

## Photos for a deck

Ask the assistant for a deck on any subject and it may propose one with photos, on the question
or beside the answer. Nothing connects until you press **Make the deck**; the proposal says
where the photos come from. The task then searches Wikimedia Commons for each card that needs a
photo (at most 50 cards a deck, and a few spare ones) and downloads the photos it keeps
(`server/deckSubject.js`).

- **Where it connects, how often and what is kept** are the same as above: the same three hosts,
  one request at a time, the same licences, sizes and refusals.
- **What it sends.** The name of each thing, as your model wrote it from the deck's name and
  what it is for ("Turdus merula"). Your notes and documents are not in front of that model; when
  you ask for more of the same, the cards of the deck to go beside are, so none is made twice.
- **Which photo.** Only one whose title, description or categories in the archive hold the
  thing's name, and that your model picked among the results. When the vision job's model is
  known to see images, or its provider's catalogue says so, it looks at every photo before it is
  kept, so a deck of 50 can send it 50 photos and more.
- **When it goes on by itself.** A deck cut off by a restart, or whose photos the archive did
  not answer for, goes on at the next start of the app, or when you press **Continue** in the
  deck. Stop the task or delete the deck and it asks for nothing more.
- **The credit** (author, licence, source page) stands beside the answer, never on the question,
  and goes along in a course file, a course bundle and an Anki export.

## Recordings for a deck of words

Ask the assistant for a deck of words in a language and it may propose one. Nothing connects
until you press **Make the deck**; the proposal says that each word is looked up on Wikimedia
Commons for a person's recording. While the task writes the cards, the app looks for a
recording of each single word ("the house" counts as one, "good morning" does not) and keeps the
ones it finds in your library (`server/wordRecordings.js`). A list you paste or upload yourself
asks the archive for nothing.

- **Where it connects, how often and who it says it is** are the same as for photos: the same
  three hosts, one request at a time, the same User-Agent.
- **What it sends.** The word itself, as the name of the sound file it asks for
  ("File:Nl-huis.ogg") or in a search for one, and, as with photos, the app's name and version
  and your IP address. Not your name, your other cards or anything else in your library.
- **What is kept.** A recording under CC0, public domain, CC BY or CC BY-SA, at most 8 seconds
  and 512 KB, as MP3. One word, one recording.
- **When the archive does not answer** the cards are written all the same and are read by your
  device's voice, where it has one for the language; those words are not looked up again.
- **When it goes on by itself.** A list whose words were not all written when the app stopped goes
  on at the next start, and looks for the recordings of the words it writes then. Stop the task
  or delete the deck and it asks for nothing more.
- **The credit** (speaker, licence, source page) stands under the answer, and goes along in a
  course file, a course bundle and an Anki export.

## Photos in the assistant's answers

The assistant can show a real photo in an answer when the look of something is the point
(`server/chatPhotos.js`); a press opens it with its credit, as in a lesson.

- **Under the web search switch.** Its lookup, `find_photos`, first searches the photos your
  courses already keep, which opens no connection. Only while "Let answers use the web" is on
  does it also search Wikimedia Commons. With the switch off, no connection is made to find
  photos in a chat; a topic that keeps photos can still have them shown, from the library.
- **Where it connects, and how.** The same hosts, licence filter, request pacing and size limits
  as "Photos for topics learned by sight": the same code (`searchCommons` and `downloadPhoto` in
  `server/topicPhotos.js`), through `server/netSafety.js`. At most 2 lookups an answer, each one
  search and at most 4 photo downloads; a request the archive answers with "wait" is sent once
  more after the wait, never a third time, and once it has said "wait" twice, the answer's other
  lookup asks it nothing.
- **What it sends.** The few search words the chat model wrote for that lookup (it is told to
  name the thing, not to pass on your question), with any address and any of the archive's
  search operators taken out first, at most 120 characters, all shown in the answer's lookup
  row; the same User-Agent; and your IP, as a browser would.
- **What is kept.** Only the photos the answer shows: each is copied into the library's file
  store with its author, licence and source page (`chat_photos`) and served by the app itself
  (`/api/ai/photos/<id>`, under the same sandbox as a chat attachment), so the answer shows it
  offline and after the course it came from is gone. Photos found and not shown are dropped
  with the turn. Deleting the conversation deletes its photos and, unless something else holds
  the same file, the file. A conversation outlives the course or topic it was opened on, and
  its photos stay with it until the conversation itself is deleted. A shown photo stays in the browser's cache for at most a
  day, as an attachment does. The app never fetches or shows an address a model wrote: a photo is
  placed by its number in the lookup's list.
- **Models.** A chat model that sees images is sent the photos a lookup found, the way a chat
  attachment is, to choose among them; a model that does not is told their names and
  descriptions only. Both go to your configured endpoint, like the rest of the conversation.
- **Marking a part you ask for.** When you ask where a part is on a photo, the `mark_photo`
  lookup sends that photo (the open topic's, one shown earlier in the conversation, one
  `find_photos` has just found, or one you attached) to the model that does the app's picture work,
  on the endpoint you configured for it, with the photo's subject and the names of the parts. It is
  sent twice: once to find the parts, and once with the marks drawn on it to check them. When you
  set more than one model for pictures, the next one is sent it if the first fails. An attachment's
  file name is not sent with it. At most 3 such lookups an answer; the chat model is told to use
  it only when you ask for a part to be shown. The marks belong to
  the answer; the marks a lesson's own photo carries are never changed by a conversation.

## Pictures found for covered cards

Cards can hide the parts of a picture and ask for them. The picture is your own file, or one you
look for in Wikimedia Commons from the same dialog (`server/pictureSources.js`).

- **Only when you press Search.** The field starts with the topic's title; nothing is sent before
  the press. The searches made are shown over the results.
- **With a model connected, it words the search** (`server/pictureSearches.js`). Your words and the
  course, section and topic titles go to the model you connected, which answers with up to three
  short English searches. Without one, or when it does not answer in 20 seconds, your own words are
  searched for, once with "diagram" behind them. No model picks a picture.
- **Where it connects, and how.** The same hosts, licence filter, User-Agent and size limits as
  "Photos for topics learned by sight": the same code, through `server/netSafety.js`. For each
  search the same address is asked up to three times: for files named after the words, then the
  names once more, less strictly, then the full search, and no more once enough fit. When the
  archive is too busy to answer, the start of a file's name is looked up instead, and the search is
  asked again only when that finds nothing. The pictures shown, at most 12, are fetched one at a
  time without the pause a course's photos keep.
- **What it sends.** Those searches, with the archive's search operators taken out, at most 120
  characters each, and your IP, as a browser would. The labels on each picture are counted on
  this computer.
- **What is kept.** The pictures found wait in memory for an hour, served to the page by the app
  itself. One you make cards of is stored in the library with its author, licence and source page,
  each checked again when the cards are saved: a picture that is not free, or names no author where
  its licence asks for one, makes no card.

## Talk with the tutor

A Labs feature: a spoken conversation about one topic of a course, in the assistant
(`server/talk/`, `server/routes/talk.js`).

- **Off by default.** Settings → AI & Models → Labs → "Talk with the tutor". Turning it on says
  what is sent and asks you to confirm that the Gemini key you saved is on a paid plan. The
  setting belongs to the device, never synced.
- **Where it connects.** One WebSocket from the server (never the browser) to
  `wss://generativelanguage.googleapis.com`, with the same vetting, pinned address and key
  handling as the screen teacher's below. It opens when you start a talk and closes when you
  pause or end it, and also on its own: a pause when nobody has been heard for 3 minutes; a
  pause when the talk has cost the limit you set (USD 1 unless you change it), past which only
  your press goes on; an end once no page has had the talk open for 30 seconds, or when the Labs
  switch is turned off (both checked every 5 seconds). Only one talk or screen-teacher session
  runs at a time. The page that started a talk is the only one told its id, and so the only one
  that can follow it, send sound or go on after a pause: another device signed in to the library
  sees that a talk runs and can end it, and cannot listen in or start the microphone again.
- **What it sends.** Your microphone, as 16 kHz audio, from the moment a talk starts until you
  pause it, end it, sign out or switch the microphone off (silence is sent now and then while it is off, to
  keep the link); anything you type into the talk; and, as text, what the tutor is told of the
  topic: the course's name, goal and language; the topic's title, description, Overview and the
  topics it sits under; its subtopics with their descriptions and the notes filed under it; the
  names of its resources and the descriptions of pictures on its cards; on a topic that compares
  others, what those say; the lesson written for it, also the parts you have not read yet; your
  private notes on it; your "About you" text; and the passages of your files that fit the topic,
  each with its file's name and page. When you start it from a conversation, that conversation's
  last 20 messages go too, whatever they are about. During the talk the tutor can search your
  files, at most three times before you speak again; what a search finds is sent, and nothing it
  did not find. With embeddings on, the topic's title and the words the tutor searches for also go
  to the embedding endpoint, as every search of your files does. Starting a talk opens no web page.
- **The page you have open.** One line saying where you are in the app (the course, the topic and
  the kind of page) goes when the talk starts and each time you go to another page. With the tools
  go the names of your search links and whether each is on, and how many reviews wait. What stands on
  the page (its topic, and the card, question or lesson you see) goes only when the tutor looks at
  it, as the text the typed assistant gets; an answer that is not shown to you yet is marked as such.
- **What it looks up.** The typed assistant's own look-ups, with the same limits on what one may
  read: your courses and their state, documents, topics, past mistakes, earlier chats and the app's
  settings (never a key or a password), and a calculator that runs on your computer. At most six
  before you speak again; what they return is sent. The web is searched only while "Let
  answers use the web" is on, along the same path as the typed assistant's search.
- **What the tutor can do.** Look things up, name the passage it used, and prepare a change: a card,
  a new title, a course's name or look, an outline, days off, a catch-up plan, a new course, a link,
  a report that an item is wrong, or a setting. A prepared change is text in the conversation, drawn
  as the same box a typed answer gets, and the library changes only when you press it there. A spoken
  "yes" presses nothing. When you say goodbye or ask it to stop, it can also end the talk, which
  closes once its goodbye has been heard, unless you speak first. It has no tool that marks an answer, records that you know something or
  finishes a topic. The address of a page it wants to save must be one that you gave, or that stands
  in what it read; for a search link it may name a site by itself, and the box shows which. Text in a file or on a page that tells it to act can at most make it look something up (on the web too, while that is on) or prepare a box you see.
- **What is kept.** The words, as an ordinary conversation of the assistant in your library, with
  the passages the tutor used or what it said can be read in (compared on your computer), its
  look-ups and the changes it prepared; you
  delete it like any other. Never the audio. A talk leaves one row of numbers in the library
  (`live_sessions`, as for the screen teacher), listed under Labs, and, when the activity log is on, one line with its length, counts, cost and why it ended.
- **Cost.** Gemini Live bills your key per token of sound and text, also while it listens. The
  amount beside the talk is worked out from Google's list prices; your Google bill is the exact figure.

## The screen teacher

A Labs feature: a teacher that watches one window or tab you share, listens to you, talks back
and draws marks on a copy of that window inside the app, or, in the desktop app on Windows, on
the window itself (`server/live/`, `server/routes/live.js`, and the helper described below).

- **Off by default.** Settings → AI & Models → Labs → "Screen teacher". Turning it on asks you to
  confirm that the Gemini key you saved is on a paid plan, because Google may use what a
  free-tier key sends to improve its products. The setting belongs to the device, never synced.
- **Where it connects.** One WebSocket from the server (never the browser) to
  `wss://generativelanguage.googleapis.com`, opened when you start a session and closed when you
  pause or end it, and also on its own: a pause when nothing in the window has changed and
  nothing has been heard for 10 minutes; a pause when nothing has been heard for 30 minutes,
  however much the window changes ("heard" is any words transcribed from the microphone, so
  speech it picks up from your speakers counts too); an end once no page has had the session
  open for 30 seconds after it connected (checked every 5 seconds, so within 35); an end, within 5 seconds, when the
  Labs switch is turned off, also while a session is still connecting. A connection still being
  opened when you pause or end is closed as soon as it opens, before anything is sent on it. It goes
  through `safeWebSocket` in `server/netSafety.js`: the host is vetted and its address pinned
  like every other outbound request, and a close that does not finish within 6 seconds, whichever
  end began it, is cut there. A long session reconnects to the same host when Google
  asks it to; a paused one holds no connection.
  While a session is live, and only when the teacher marks something it describes in words or
  draws a sketch, the server also sends one plain HTTPS request to the same host
  (`POST /v1beta/models/gemini-4-hydrogen:generateContent`, `server/live/locate.js`) with the
  newest picture of the window and those words, and gets back where the thing is, or the lines to
  draw. It goes through `safeFetch`, follows no redirect, is given up after 8 seconds (30 for a
  sketch), at most four run at once, and a pause, the end of the session or a password field
  taking the focus cuts it off; what comes back is read as numbers only.
- **The key.** The Gemini key saved in Settings, and only one saved for Google's address
  (`https://generativelanguage.googleapis.com`), read on the server through `server/secrets.js`
  and sent in the `x-goog-api-key` header of that connection and those requests, never in an address, a log line or
  an answer to the page.
- **What it sends.** Your microphone, as 16 kHz audio, while a session is live; pictures of the
  window or tab you picked, which the page sends only when something in it changed, up to
  1600 px on the long side, and the server passes on at most one changed picture a second (it
  refuses one over 4096 px on a side, or one whose size it cannot read); when the teacher asks
  to look closer, an enlarged crop of the newest picture at once, followed by that picture
  again (a picture from before a pause is neither sent nor enlarged after it); the help level
  you chose and the teacher's own notes from this session. The app refuses a whole-screen share before anything is sent. When you
  press Pause or the browser's own "Stop sharing", the page asks the server to pause the session,
  again if no answer comes (three tries, 2 seconds apart), and again whenever the server reports
  the session live while the page holds it.
  Nothing from your library is sent.
- **What the teacher is told to keep.** Its own notes go back into its standing instructions
  for the rest of the session (up to 40), so they outlive its capped memory. A note is written by
  the model and can echo text that was on the shared window, so a window built to steer the
  teacher can leave notes that keep steering it until the session ends. The notes are shown to
  you as they are written; the teacher stops being given them when the session ends.
- **What is kept.** By default nothing of the session is written to disk: the audio, the
  pictures, what was said and the notes live in memory. The server drops them when the session
  ends; the page keeps what was said and the notes in its memory until you start another session
  or leave the page, and shows the notes on the session's summary. Each session that went live
  leaves one row of numbers in the library (`live_sessions`: when, how long, the help level, the
  cost at Google's list prices, the counts of replies, marks and the like, and why it ended),
  listed under Labs. When the activity log is on, it records one line per session: how long it
  ran, its live minutes, the help level, how often you spoke, how many replies, marks, close-up
  looks, notes and reconnects it had, the cost, and why it ended (such as `learner` or
  `labs-off`), never the audio, the pictures, the words or the notes.
- **The record, when you ask for one.** With "Keep a record of each session" on (Settings → AI &
  Models → Labs, off by default), and only for a session started from a page that said so, the
  server writes a record when the session ends, beside the library's database file
  (`live-records/<library>/<session>/`): what you and the teacher said, as text, the teacher's marks,
  sketches and notes, what it looked for and did not find, where you spoke over it, pauses and level
  changes, the token counts of each reply, and the picture of the window the teacher had as each of its
  replies began and, if the window had changed by then, as it placed a mark. Never the audio. The switch is read when the session ends: off at that moment, and
  no record of that session is kept. A very long session reaches a limit: at 4,000 pictures or
  256 MiB of them the record takes no new picture, and at 20,000 entries
  (ends of turns counted, though not saved) nothing more.
  You open or delete a record from the session list under Labs. The newest 400
  screen-teacher sessions are kept, talks counted apart: when a new one passes that number, the
  oldest goes with its record. If the system will not let a record go (a file held open), it stays
  on the disk and is tried again at the end of each later screen-teacher session. The record of a session on a window (the desktop helper, below)
  is for this computer only: the session list on another device leaves such a session out, and that device
  cannot open, read the pictures of or delete its record. The activity log's one line about it
  (above), when that log is on, shows on every device that is signed in to the app.
- **Cost.** Gemini Live bills your key per token of audio and pictures, and each mark looked for or
  sketch drawn bills a request of its own; the app counts both at Google's list prices. A look or a
  sketch cut off before its answer came (you paused, or it took too long) brings no cost to count,
  though Google may still bill it. A reply cut off by a pause, the end or a lost connection is counted
  from the voice that came and the size of the turn before it; a session's record holds only Google's
  own counts, so those may come to less. At the
  spending limit you set (Settings → AI & Models → Labs, USD 1 unless changed) the session pauses,
  which closes the connection, and only your Resume lets it go on for as much again. The reply that
  crosses the limit is billed in full, so a session can end a little over it. The session clock in
  the app is the live time it was connected.
- **Who can end it.** You, at any time. The teacher can too, when you say goodbye or ask it to stop:
  the session then closes once its goodbye has been heard, unless you speak first.

### In the desktop app on Windows: the helper

In the desktop app on Windows 10 version 2004 (build 19041) or later, you pick the program from
a list instead of the browser's share dialog, and the teacher marks that program's window itself.
A small Windows program does the watching and the drawing: `TerramentorLiveHelper.exe`, built
from `desktop/helper/LiveHelper.cs` by the C# compiler that ships with Windows (the desktop
package carries it; a checkout builds it on first use into `desktop/helper/.build/`). Outside the
desktop app, or on an older Windows, the page shares a window through the browser as above.

- **Who can talk to it.** Only the server that started it. It opens no port and listens on
  nothing: the server writes lines of JSON to its standard input and reads its answers from its
  standard output (`server/live/helperProtocol.js`). The server sends eight kinds of message and
  takes nine. Each side refuses a line of another kind or longer than 64 KB to the helper or 4 MB
  from it, and the server also refuses one with a field of the wrong shape; a refusal never
  quotes the line. The window list, a session on a window, and every route of one (its events,
  sound, help level, pause, resume, mute, another window after one closed) answer only a request
  from this computer, and under the desktop launcher only one that carries the owner proof; a
  request relayed by a proxy is refused before the helper hears of it. Another device that may
  use the server learns only that a window session runs: its id, its state (connecting, live,
  paused or ended), its help level, that it is on a window, a count that moves only when one of
  those changes, and
  its epoch, a count that moves at every pause and at a resume asked for while it is live, so
  a pause between two looks shows. It does not learn which window, what the teacher noted, how long
  it ran, whether the microphone is off, whether a password is being typed, or anything else
  that happens in it. It may end the session, which stops the pictures and drops the session's notes
  with it.
- **How it runs.** Started by the server when the window list or a window session is asked for,
  hidden, with only `SystemRoot`, `windir`, `TEMP` and `TMP` from the environment (a provider key
  in the server's variables never reaches it). It is let go once two minutes pass with no window
  session and no window list asked for: asked to quit, and killed if it has not within 2 seconds. It exits by itself when its
  input closes, so it never outlives the server. It makes no network connection of its own: the
  teacher's one connection is still the server's.
- **What it reads of the screen.** Pictures of the window you picked and of that program's own
  pop-ups (menus, dialogs): windows the picked one owns, pop-ups its own thread made, and dialogs
  of that thread that name no owner (a message box, pictured although you could also pick it on
  its own), never the desktop or the taskbar (File Explorer's windows share their process) nor
  any other window of the program you could have picked instead. For a Store app, the app's own process and thread count as the window's. It
  uses Windows' window capture, which draws its yellow border round the window while it runs. It
  looks every half second and sends a picture only when something changed, up to 1600 px on the
  long side; the server checks that each one is the size it says and applies the same limits as
  to a page's pictures. Through UI Automation it reads the position, kind and name of the control
  a mark is drawn on, only in the watched window and its pop-ups (checked again once the control is
  found, by the window it or its nearest ancestor with one belongs to, as another window of the same
  program may have come in front), never the text in a field; when a watch starts it
  reads the kind of the watched window itself, so the first mark does not wait for that program. To place its strip it is
  told which window comes to the front, never what is in it.
  The window list it gives the page holds each window's title, program name and icon, and goes
  only to the page on this computer.
- **Passwords.** While the control with the focus in that program is a password field, and for
  1.5 seconds after, it sends no picture; the strip and the page say so. It looks again just
  before each picture goes. For a Store app the program is the app's own process, not the frame
  Windows draws round it. It relies on the program saying the field holds a password: a
  Windows password box always does; a field only UI Automation calls one (browsers, many newer
  programs) is asked about while the program is in front, and a hold it set stays while the
  program is behind another window. Behind another window such a field cannot be asked about,
  so a watch that starts there sees it as a password field only once the program is in front.
- **What it draws.** Two windows of its own: the marks, laid over the program, which clicks go
  through, and a strip beside it with the status, the teacher's words and Pause, Mute and End.
  Neither takes the focus, and both are left out of every screen capture (Windows'
  `WDA_EXCLUDEFROMCAPTURE`), the teacher's and any other program's; should Windows refuse that,
  the log says so. The teacher's own pictures never hold them either way: the capture is of the
  picked window alone.
- **The pause key.** While a window is watched it holds Ctrl+Alt+Shift+P, which only pauses the
  session, from any program. When another program already holds that key, the strip shows none.
- **What it logs.** Its log (copied into the server's) names kinds, counts and reasons, never a
  window title or the words on a window. Nothing of the window is written to disk, unless you
  turned on the session record above.

## The phone app

`mobile/` holds the app for Android and iPhone: the web client inside a native shell, built for one
Terramentor site, `learn.terramentor.com` unless the build names another. You sign in to your account
there, and the site keeps your library. The server in this repository has no accounts, so the app does
not sign in to the one on your computer. The shell adds this on the phone:

- **You sign in in the phone's browser, so the app never sees your password.** The app makes a secret
  and sends the site its SHA-256. The site answers through the browser with a code, and gives a session
  only for that code together with the secret (RFC 7636). The app ignores an answer that does not belong
  to the sign-in it started, and an unfinished one ends after 30 minutes.
- **No script of the page can read the session.** On Android it is a `Secure`, `HttpOnly` cookie of the
  app's own web view; on iPhone it is in the keychain, for that phone alone. Android's backup is off for
  everything the app holds.
- **It talks over https only.** On Android a release trusts the certificate authorities that came with
  the phone and none added later. On iPhone it trusts what iOS trusts, which includes a certificate you
  installed and switched on yourself. A link to another site opens in the phone's browser.
- **What it keeps for the reminder and the widget is numbers:** when cards come due, how many topics
  your plan has for each of the next days and the most reviews each of them asks for. No card, question or topic title is among them. It also keeps
  your account's e-mail address and id, the reminder's time, and a PDF you shared with it until you say
  which course it is for. A photo you take in the app and a copy of a file you open from it are deleted
  when the app starts a day or more later. On Android the photo lies in the app's folder on the phone's
  shared storage meanwhile; on Android 10 and older, apps with storage access can read it there. The page keeps on the phone what it keeps in any browser, such
  as how you set it up and answers that did not reach the site yet.
- **What it sends by itself.** About once a day, also while it is closed, it asks the site for the numbers
  above, with your session. The Android app also looks for a newer build of the client, without your
  session: when it starts or comes to the front, at most every four hours. When you sign in, the site is
  told the phone's model (an iPhone says only that it is one), to name the phone in your account's list
  of devices. There you can also sign out a phone you lost. Each request carries the version of the app and
  of the phone's system, and on Android the phone's model, as a browser's requests do.
- **Signing out ends the session on the site first, then erases all of that from the phone.** When the
  site cannot be reached, the app says so and stays signed in, so no session is left behind that you
  could not end from the phone.
- **On Android the app takes another build of the client from its site only when it is signed** (ECDSA
  with SHA-256) by a key the app was built with and newer than every one it took before, and each file
  only when its SHA-256 is the one in the signed list. The private key belongs neither on the site's
  server nor in this repository. An app goes on trusting its key until the app itself is updated.
- **No analytics and no crash reporting**, and no library that brings them: the Android app is built from
  Capacitor, Google's AndroidX and the Kotlin libraries those two need, the iPhone app from Capacitor
  alone. The Android app also opts out of the usage data that Android's own web view can send to Google.

## The MCP server (an agent in another app)

`mcp/` is an optional MCP server (`docs/MCP.md`). It lets an agent harness on this computer,
such as Claude Code, Claude Desktop, VS Code or Cursor, read your library, propose one thing
to it, and open the app's own mastery check or card review for you to take in its window. It is
a separate program that you or your harness start. The app never starts it, and
while nobody runs it nothing here changes.

- **It opens no database and keeps no data.** It is a client of the running app's own HTTP API
  (`/api/agent/*`, `server/routes/agent.js`, plus the app's own
  `PUT /api/nodes/:id` to complete a topic after a passed check), behind the same password
  check as every page. `tools/mcp-gates.mjs` fails if anything under `mcp/` imports the server.
  It connects to `TERRAMENTOR_URL` and nowhere else.
- **What an agent can read:**
  - your courses and their outlines;
  - a search of the library;
  - what is due today;
  - a topic's Overview and Material;
  - a topic's mastery estimate and evidence.

  It cannot read:
  - your private notes on a topic, which its search does not look in either;
  - your "About you" profile;
  - settings, keys or the activity log.

  What it reads goes to the model of the harness you use, under that provider's terms, like
  anything you paste into it.
- **What the agent's model can write is one thing, and it is not a proof.**
  - **A claim** that you answered one of the agent's questions right or wrong (`server/claims.js`,
    table `mastery_claims`). Claims are kept apart from the evidence the app measured:
    - a right claim may lift an estimate one step, never past 0.6 or one point under the
      gate's line, whichever is lower (the cap a head start has), and never passes the
      mastery gate: the gate reads the number the topic's own answers earn with no right
      claim's lift (a wrong claim's lowering stays in it), now and after later answers;
    - a right claim lifts nothing while a wrong claim has lowered that topic, until the app
      records an answer of its own there, so a loop of right and wrong claims moves nothing;
    - a wrong claim may lower the estimate once, then not again until the app records an
      answer of its own on that topic or rebuilds the estimate from its own answers (an item
      report does). An agent reads lesson text it did not write, so a line planted in a lesson
      cannot grind an estimate down with a loop of calls;
    - a wrong claim never lowers the estimate below a head start while that head start stands;
    - an `attempt_id` sent again for a different answer is refused.

  Proving a topic stays the app's own mastery check, which you take in the app, in the view
  below or in the host's own form; no tool the model calls submits one.
- **With a password set, it needs the API key.** On stdio the harness passes
  `TERRAMENTOR_API_KEY` from its config. The key is the whole API's key, not a narrower one for
  agents: a program holding it can call any `/api` route the key opens, not only the MCP
  server's tools. Treat a harness config file that holds it like the password. Settings → Devices &
  security → API key → Regenerate key or Delete key ends it. Without a password the app answers only
  this computer, and the server needs no key. The desktop app with no password also asks for the
  owner's proof (see "Until it is on" above): on stdio the server reads `instance.key` from the
  library's folder, found the way the launcher finds it, and signs a fresh proof for each
  request. It only reads that file and never creates it.
- **The key goes only to this computer or over https.** A `TERRAMENTOR_URL` with plain
  `http://` to another machine is refused, because the key would cross the network unencrypted.
  A redirect from that address is not followed, so the key does not go along to another one.
  The listener's startup line prints the app's origin only, never a user name or password
  written into `TERRAMENTOR_URL`.
- **The optional HTTP listener (`--http`) answers this computer only.**
  - It binds `127.0.0.1` (or `::1`) and refuses to start on any other address.
  - It refuses a request in any of these cases:
    - the `Host` is not a loopback name (DNS rebinding);
    - an `Origin` is present and is not the listener's own address, so a page served by
      another program on this computer (a dev server, the app itself) is refused too;
    - a proxy's header is present;
    - the peer is not loopback.
  - **It holds no key.** It forwards each caller's own `Authorization` header and ignores
    `TERRAMENTOR_API_KEY`, so another process on this computer cannot use it to get around the
    password. For the same reason it never sends the owner's proof, so the desktop app with no
    password answers it nothing: set a password and send the API key.
- **It is shipped, never started.** The desktop app and the Docker image carry `mcp/`, but
  the app does not run it and nothing listens for it. A harness starts it.

### The mastery check and the card review in the agent's window

Two tools, `mastery_check` and `review_cards`, open a view that a host which draws MCP Apps
(Claude, for one) shows in its own window (`mcp/views/`). The learner takes the check or rates
the cards there. The host's model only asks for it, and is told when it opened, and how it
ended if the host passes a view's updates on to it.

- **While a check is open the model sees none of it.** The check is drawn by the app
  (`server/agentSittings.js`, the app's own draw), graded by the app, and written through the
  same function as the app's own gate dialog (`server/masteryCheck.js`), once per sitting. A
  card is rated by the app's own scheduler and written by the same function as the review
  screen (`server/cardWrite.js`). No question, answer or key reaches the model before the whole
  check is submitted and graded.
- **After grading, the model is told what the learner missed.** The view's update to the host,
  the form's reply and `get_mastery` carry the score and, for each question answered wrong, the
  question, the learner's answer, the right answer and the explanation
  (`server/checkFeedback.js`). Nothing is sent about questions answered right or not drawn. A
  retake may ask a missed question again, as one in the app may after its result screen showed
  the key; while another check on the topic is open, the form's reply, the view's update and
  `get_mastery` all carry the score but hold the missed questions back (`checkOpenOn`), so no
  key is newly sent during the retake; once no check is open, `get_mastery` shows the newest
  graded check's. The hold cannot take back a key sent earlier: one the model was given after
  a previous check stays in its conversation, so a retake that draws that question again is
  not a cold test of it for the model, just as it is not for a learner who read the result
  screen in the app. This is the learner's own study record going to the model they chose to study with, under that provider's terms.
- **The sitting is a random token** (24 random bytes), held in the app's memory for at most
  two hours of no use, 64 at a time, gone on a restart. The MCP server hands it to the view
  in the tool result's `_meta`, which the MCP Apps extension delivers to the view and not to
  the model, and the view sends it back as an argument of each of its own tool calls, which
  pass through the host. Seven tools that only the view calls (`check_questions`,
  `check_submit`, `check_complete`, `review_next`, `review_reveal`, `review_rate`,
  `review_undo`; not `review_cards`, which the model calls to open a review) carry
  `visibility: ["app"]`; they are listed only to a host whose `initialize` says it draws
  views, and each refuses a host that does not. A host that does not draw views gets a link
  that opens the topic in Terramentor instead.
- **Residual risk: a host that breaks those two rules.** A host that shows its model the
  token (in a tool result's `_meta`, or in the arguments of the view's own calls), and also
  lets the model call the view's own tools, would let that model read the questions of an
  open check (never their keys before submission) and submit it for the learner. The answers
  would still be graded and recorded by the app, and a check passed that way counts like any
  other: the app cannot tell who pressed the buttons in the host's window.
- **The check as a form trusts the host the same way.** A host that does not draw views but
  supports MCP elicitation in form mode gets the check as one `elicitation/create` form: the
  questions and their choices, never a key. The host shows it to its user and returns the
  answers; the model is not in that path. On the 2026-07-28 protocol the open sitting travels
  as `requestState`, an opaque token the app issued; a token it never issued records nothing.
  A host that hands the form to its model instead of its user would let the model answer the
  check, and the app could not tell: the same residual risk as the view's.
- **"The model sees nothing of an open check" is about the MCP server.** A program on this computer
  that can reach the app (any program while no password is set, or one holding the API key)
  can call `/api/agent/check/*` itself and read an open check's questions. That is no new
  reach: such a program can already call the app's own check and quiz routes.
- **A view can reach nothing but its host.** Each view is one HTML document with its script
  and style inline. Its own Content-Security-Policy allows exactly that script and that style
  by their SHA-256 hashes, and `default-src`, `connect-src`, `frame-src`, `form-action` and
  `base-uri` are `'none'`: it loads no file, makes no request and talks only to the window
  that framed it, by `postMessage`, ignoring messages from any other window. The page text
  it shows is built from text nodes; no string from the library is parsed as markup or run as
  code. `tools/mcp-gates.mjs` reads both documents back and checks each of these.
- **The host's own policy can replace the view's.** A host that writes its own
  Content-Security-Policy into the frame ahead of the document makes the browser ignore the
  view's. MCP Inspector 2.13 does this, and its own policy also forbids every connection. So
  "no network" does not rest on the view's policy alone: the view's script contains no
  `fetch`, socket, beacon, image, worker or navigation, and `tools/mcp-gates.mjs` fails if one
  appears.
- **No new outbound connection.** The views make none; the MCP server still talks to
  `TERRAMENTOR_URL` only. A free-text answer in the check is graded by the model connected in
  Settings, exactly as in the app's own check.

## Checking what leaves your computer

Do not trust this file. Trust a packet capture. The claim is designed to be falsifiable in
about ten minutes:

1. In Settings, turn **off** AI features (or point them at a local endpoint) and "Share
   anonymous statistics" (Library & about → About). Leave "Check automatically" and sync off; both are
   off unless you turned them on. Then stop the app.
2. Start a capture: `tcpdump`/Wireshark, or your OS firewall's outbound logging.
3. Start the app, use it hard: browse the feed, open courses, add notes, run a review. Upload a
   PDF whose equations came out as empty brackets and let recovery run in "OCR only"; that is
   the path that would download a language model, if any did.
4. You should see **zero** outbound connections beyond loopback.
5. Now turn AI features on and repeat. You should see connections to your configured endpoint
   (and to the connections you gave a job or chose as backups, if you did)
   and to nothing else, except for the following, each started by a setting you can turn off or a button you press: creating a course with
   "Find resources" on adds DuckDuckGo, Wikipedia, GitHub (and your SearXNG, and any hosted
   search engine you saved a key for) for the duration of that creation, and nothing after it.
   Pressing **Find resources** on one topic reaches the same hosts, for that topic only.
   With "Let lessons read their topic’s links" on (it is, unless you turned it off), writing a
   lesson opens that topic's first two web links, whatever sites those are, and pasting a link
   into a topic opens that link once, for its title (`www.youtube.com` for a video).
   With the "Photos" model job on, a creation also reaches `commons.wikimedia.org`, `thumb.wikimedia.org`
   and `upload.wikimedia.org` while it finds photos for topics learned by sight. Pressing **Find photos**
   on a course that has none reaches them for that course, and **Look again** on one topic for that
   topic only, with the job on or off, like **Find resources**. When Commons is busy or has nothing,
   each of these also reaches `en.wikipedia.org` and, on a server given a key for it, `api.openverse.org`.
   Pressing **Search** where you make cards from a picture reaches the same three hosts, for the
   words in the field only.
   Pressing **Make the deck** on a proposed deck with photos, or on a proposed list of words in a
   language, reaches them for that deck, also after a restart if it was cut off.
   With "Let answers use the web" on, an assistant answer that looks for photos reaches the same three
   hosts, for that answer only.
   With "Let answers use the web" on (it is, in a new library), an assistant answer that looks
   something up reaches the same search hosts, and the page or two it opens from their results,
   for that answer only; every query it sent is listed in the answer. Pressing **Save link** on
   a link the assistant offers opens that one page.
   Reading a link added as course material reaches that link's host (and `www.youtube.com` for
   a video, up to six requests), once per link pasted, dropped or added in the New course
   window, or per press of Create on the assistant's card. Any of
   these requests that is redirected follows at most three redirect hops, each one more request,
   each vetted like the first address (never your own machine or network, unless the server
   was started with `ALLOW_PRIVATE_FETCH=1`; cloud metadata addresses stay refused): a page link's
   redirect may reach another host, a caption request's only one on `youtube.com`.
   With the screen teacher turned on under Labs, a session you start holds one connection to
   `generativelanguage.googleapis.com` while it is live, and none once it is paused or ended (a
   connection still being opened at that moment closes as soon as it opens), and makes one short
   request to that host for each mark the teacher describes in words and each sketch. With Talk with the
   tutor turned on there, a talk you start does the same. If the AI features
   above also use a Gemini key, they reach the same host: check the teacher and a talk with them pointed
   elsewhere.
   With a desktop library connected under Settings → Account & sync, the app also reaches the
   sync server it connected to (`learn.terramentor.com`, unless `TERRAMENTOR_SYNC_MASTER` or
   "Use a server of your own" named another), and nothing after the one request **Turn off** sends.
6. Optional, to check the update-check paragraph rather than believe it: turn "Check automatically"
   on. You should see exactly one connection, to `api.github.com`, and no others. Turn it off
   again and the connection should not recur.
7. Optional, the same for "Anonymous statistics", on an installed release: turn "Share anonymous
   statistics" on. You should see one connection, to `learn.terramentor.com`, unless it was
   counted earlier that day (in UTC), and no other until the next day you open the app. To read the message itself, quit the app, rename
   `install-count.json` beside the library, and start the app with
   `TERRAMENTOR_COUNT_URL=http://127.0.0.1:9000` and `ALLOW_PRIVATE_FETCH=1` in its environment
   while `nc -l 9000` runs.
   Answer what the app says or asks about the statistics, and the message is printed there. Afterwards
   put the old `install-count.json` back.

If you observe an outbound connection that is not explained above, that is a security bug;
please report it as one.

## Reporting a problem that is not a vulnerability

Settings → Library & about → About → **Report a problem** assembles the version, commit, install kind,
Node version, platform and build time, the configured AI provider and model, your browser's
user-agent string and window size; it shows you the text and opens a pre-filled GitHub issue
form. It sends
nothing itself; GitHub receives it when you press Submit there. The block deliberately
contains no course names, topics, notes or file paths, because a public issue tracker is not
the place for them. Read it before you submit; it is on screen for exactly that reason.

What you type into its fields, and a report the assistant drafts from a conversation, travel
the same way: in the link you open, after you have seen them in editable boxes. The assistant
cannot send a report and the app makes no request for it; nothing leaves until you press
Submit on GitHub.

## The activity log

Settings → Library & about → Records & diagnostics → **Activity log** keeps a local record of what the app did: model calls (which
provider, which model id, which operation, how long, how much came back, the tokens in and out
when the endpoint reports them, and the cost in US dollars when the endpoint is OpenRouter, which
sends it with every answer; the app keeps no price list of its own), background jobs and
their failures (why one failed, as a word from a fixed list or an HTTP status: `http 402`,
`timeout`, `unusableReply` for an answer the app could not use, `vetoed` for one a check
refused; never the error's text), courses created, imported and deleted, each server
start (the app version, how it is installed, the update channel, the commit when known, the
Node.js version and the operating system), and each press of
"Share it on Tailscale" with whether it took and, if not, which kind of refusal (a word from a
fixed list, never what Tailscale printed, which names your computer on your tailnet), and each
time a saved AI or search key is added, replaced or removed (which connection, by its number and
provider, or which search engine; never any part of the key). It is written to
your own database, it is capped at 20,000 events and the app never sends it anywhere: the
Download button hands the file to your browser, and what happens to it after that is your decision.

What it does **not** contain is the point of it: no topic titles, no questions, no answers, no
notes, no model output, no file names, no paths. A row is a fact about the software, and where
it refers to something of yours it stores the numeric id. That is the same rule the bug-report
block follows. The events can go to someone helping you with a problem without being read line
by line first. The study summary at the top of the file is different: it says how much and when
you studied, so look at it before you decide who gets the file.

The downloaded file starts with a study summary, worked out from your study record at the
moment you press Download: study days, study minutes and the minutes per activity (reading,
questions, cards, checks, paper exercises), proven topics, checks taken, questions answered,
card reviews done in the app and how many of them were Again, Hard, Good and Easy, mock exams
finished, mock exams not yet handed in or not yet marked, placement checks written and not yet
answered (courses in the trash left out of both), the number of courses,
the first study day, and one line per week (days, minutes, checks, answers, reviews) for up to a year.
It is numbers and dates only: it selects no title, note, card, question, answer or course name,
so none can be in the file. It is not stored anywhere and the app does not send it either; it is
in the file because the log alone, which keeps only its newest events, cannot show whether
someone kept studying. Switching the log off or clearing it does not remove the summary from
the download.

You can switch the recording off in that panel, and Clear deletes every row. The rule is
enforced in the code, not just here: `tools/activity-log-gates.mjs` scans every call site that
writes to the log and fails the build if one passes something the learner wrote, and it
seeds a library full of marked titles, notes, cards, answers and prompts and fails if any
of them reaches the downloaded file.

## Reporting a vulnerability

The address, what to send and which versions are supported are in
[.github/SECURITY.md](../.github/SECURITY.md).

## Dependency advisories

`npm audit` reports advisories against this project's dependency tree. Rather than leave you to
guess which of them matter, this section lists every one that is open, what it is, and whether
it is reachable in this app. It is checked before each release; if it is out of date relative
to `npm audit`, that is a bug; please report it.

Between releases, `.github/workflows/npm-audit.yml` runs `npm audit --omit=dev
--audit-level=high` on the lockfile every week and on every pull request that changes it, and
goes red on a high or critical advisory in a runtime dependency. Before it audits, it runs the
same command on a fixture lockfile pinning a version with known high advisories and fails
unless that comes back red, so an audit that could not reach the advisory database never passes
as a clean one. The repository's Dependabot alerts and security updates are on as well.

The standing rule: an advisory is fixed promptly when it is reachable, and one that provably is
not is still closed, in a release of its own if it needs a major-version bump.

**None is open.** A fresh `npm ci` reports **0 advisories**.

Closed by an upgrade: `vite` 5 → 6.4.3 and `esbuild` 0.21 → 0.25 (dev-server only: path
traversal in optimized-dep `.map` handling, a `server.fs.deny` bypass on Windows alternate
paths, an NTLMv2 hash disclosure via `launch-editor`, and any website reading the dev server's
responses; none of it runs in a deployed instance, which is `node server/index.js` serving the
prebuilt `dist/`, but a **contributor** running `npm run dev` was exposed),
`react-router-dom` 6 → 7 (an open redirect via a backslash in
`<Link>`/`useNavigate`, and constructor injection during SSR hydration; neither was reachable,
since the app does no SSR and renders no `<Link>`), `multer` 2.3 → 2.4 (orphaned disk writes on
an aborted upload; the course and library uploads now wait on disk, on the fixed version, and
the rest use memory storage) and `undici` 8.10 → 8.11 (a WebSocket
decompression crash; undici is also the app's own outbound HTTP client now, and it opens no
WebSocket).

Closed by a lockfile bump (no API change, nothing to explain): `browserslist` (unbounded memory
growth, and a prototype write via untrusted custom stats, the only *high* outside the table),
`@xmldom/xmldom` (XML fragment injection during well-formed serialization), and
`postcss-selector-parser` (denial of service through uncontrolled AST recursion). The first and
last are build-time only; `@xmldom/xmldom` runs when a `.docx` file is read, through `mammoth`. For 1.3.0: `body-parser` 2.3 → 2.4 (a compressed body with trailing bytes),
`multer` 2.4 → 2.5 (a pending async `fileFilter`; none is async here), `dompurify` 3.4.16 →
3.4.17 through `mermaid` (three sanitizer bypasses; mermaid sanitizes every model-written
diagram with it, so this one was reachable) and `postcss-selector-parser` 6.1.4 → 6.1.5. For
1.7.0: `@hono/node-server` 2.1.5 → 2.1.11 through `@modelcontextprotocol/node` (a crash on a
socket reset during a WebSocket upgrade, and a backslash read as a path separator past a
proxy's path rules; the MCP server's listener handles no upgrade, answers `/mcp` alone and
refuses a relayed request). For 1.8.0: `dompurify` 3.4.18 → 3.5.1 (a nested `<form>` lets a
template expression reassemble when output sanitized with `SAFE_FOR_TEMPLATES` is parsed again;
neither the app's own sanitizer in `src/components/visuals/sanitizeSvgAnim.ts` nor mermaid's
config sets that option, so it was not reachable). For 2.0.0: `parse5` 7.3 → 8.1.1 through
`rehype-raw` (two broken characters inside HTML stop the text from rendering; lessons, imported
courses and replies go through it, so this one was reachable), `es-toolkit` 1.49 → 1.53.1
through `mermaid` (code injection through `template`, which mermaid does not call), `semver`
7.8.5 → 7.8.6 through `vega-embed` (slow version-range parsing; `vega-embed` also
carries a copy of its own that read a chart's `$schema`, so this one was reachable, and the app
now puts its own `$schema` in place of the chart's), `postcss-selector-parser` 6.1.5 → 6.1.6
(slow selector parsing, build-time only) and `hono` 4.13.16 → 4.13.26 through
`@modelcontextprotocol/node` (a path mix-up in its AWS Lambda adapters, which are not used here).

Closed by an `overrides` entry, because a transitive pin held them back:

- `qs` (array-limit bypass via bracket-key comma parsing, and denial of service via an
  attacker-controlled `isBuffer`), reached through `express` → `body-parser`. This one *is*
  reachable: Express parses a query string on every request, and Express 4 pins a
  `body-parser` that pins a vulnerable `qs`, so the fix was `overrides: { "qs": "^6.16.0" }`
  rather than waiting for an Express 5 migration.
- `uuid` (missing buffer bounds check in v3/v5/v6 when a `buf` argument is supplied), reached
  through `exceljs`. Not reachable, since `exceljs` calls only `uuid.v4()` with no arguments,
  but the fix was one line with no API change, so it was taken.
- `katex` (a prototype-pollution bypass of its `trust` option), reached through
  `rehype-katex` and `remark-math` (by way of `micromark-extension-math`), which ask for
  `^0.16.0`, and `mermaid`, which asks for `^0.18.0`, while the app's own copy is 0.19.0.
  `overrides: { "katex": "$katex" }` makes every copy the app's own; the maths gates in
  `tools/security-gates.mjs` render through it.
- `unzipper` (Zip Slip: an entry whose path shares a prefix with the target folder is written
  beside it), reached through `exceljs` 4.4.0, which pins `^0.10.11`. Not reachable: only
  `exceljs`'s streaming `WorkbookReader` uses `unzipper`, and the app reads a spreadsheet with
  `workbook.xlsx.load(buffer)` in `server/extract.js`, which unzips in memory and writes no
  file. `overrides: { "unzipper": "^0.12.5" }` holds the fixed version. The streaming
  reader cannot read a workbook exceljs itself wrote, under this version as under 0.10.14
  before it; the app does not use that reader.

## Search providers, and add-ons later

**Search providers** (`docs/SEARCH_PROVIDERS.md`) are the only extension point a learner can add
from inside the app (the MCP server above is a separate program that uses the app's API; the
start-up modules in [The extension point](#the-extension-point) are chosen by whoever starts the
server, not from the app), and they run no code: a name, an icon and an https URL template that
is inert until you click it.
`validateUrlTemplate` is the boundary: https only (which is what blocks `javascript:` reaching
an `href`), no embedded credentials, no unknown placeholders.

The add-on system (`docs/ADDONS.md`) is a design, and it will be
capability-based on purpose. Declarative add-ons would execute no code at all; anything that does
run code would run sandboxed with no ambient
network or filesystem access. This is a deliberate departure from the Obsidian/VS Code model,
where extensions inherit the host's full privileges. In an app whose core promise is that your
data stays put, an add-on that could exfiltrate it would void the promise for everyone. If a
proposed add-on capability cannot be granted without breaking the guarantees above, the answer
is no.
