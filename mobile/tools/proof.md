# Proof on a phone

What the JVM tests cannot show. 1 to 8: the web view asks `RequestRule`, and what the rule leaves to the
network keeps its cookies, bodies and streams. Run them after a change to `RequestRule`,
`ShellWebViewClient`, `ShellWebView` or Capacitor's version. 9 to 17: the camera, saving, the bars, the
reminder, the count, the task, leaving and the widget. Run the one whose code changed, and all of them before a release.

Needs a debug build, adb, a site at the build's `tmHost` that the phone reaches over https, and a view of
that site's request log. `in` below is `node mobile/tools/in-page.mjs`.

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -W -n com.terramentor.app.dev/com.terramentor.app.MainActivity
```

## 1. The app answers the page

```sh
in "({ build: document.querySelector('meta[name=build-id]').content, at: location.href, native: (await Capacitor.Plugins.Phone.info()).buildId })"
in "(await fetch('/index.html')).headers.get('content-security-policy')"
```

`build` and `native` are the `buildId` of `app-shell.json`, and the policy is its `page` policy. The site's
log has no `GET /`, no `/assets/` and no `/sw.js`. The page also opens in flight mode
(`adb shell cmd connectivity airplane-mode enable`, `disable` afterwards):

```sh
adb shell am force-stop com.terramentor.app.dev
adb shell am start -W -n com.terramentor.app.dev/com.terramentor.app.MainActivity
```

## 2. The API goes to the site, with the cookie

Sign in through the app first.

```sh
in "(await fetch('/api/projects')).status"
in "document.cookie.includes('__Host-')"
```

200 and `false`. The log shows `GET /api/projects` with the session cookie and the app's name in the
user agent; the page's script cannot read the cookie.

## 3. An upload arrives whole

```sh
in "(async () => { const form = new FormData(); form.append('files', new File([new Uint8Array(3e6).fill(65)], 'proof.txt')); const r = await fetch('/api/ai/attachments', { method: 'POST', body: form }); return [r.status, await r.json()]; })()"
```

200, and the answer's `size` is 3000000. Then attach a file by hand in the assistant: the phone's own
picker opens and the file is listed.

## 4. A stream arrives while it is written

```sh
in "(async () => { const stop = new AbortController(); const r = await fetch('/api/tasks/stream', { signal: stop.signal }); const reader = r.body.getReader(); const t = performance.now(); const first = await reader.read(); stop.abort(); return [r.status, first.done, first.value.length, Math.round(performance.now() - t)]; })()"
```

200, `false`, and a first piece within a second, though the stream itself never ends. Then ask the
assistant a question: the answer grows word by word.

## 5. Hostile paths

```sh
in "Promise.all(['/sw.js', '/assets/none.js', '/__app/shared/guess', '/%5F_app/x', '/api/none', '/projects', '/project/1/%2e%2e%2fapi'].map(async (p) => { const r = await fetch(p, { redirect: 'manual' }).catch((e) => ({ status: String(e) })); return [p, r.status, r.headers?.get('content-type')]; }))"
```

The first four are 404 and not in the site's log. `/api/none`, `/projects` and the last one are in the log:
a call never gets the client's page from the app.

```sh
in "(await navigator.serviceWorker.register('/sw.js').then(() => 'registered', (e) => String(e)))"
in "(location.href = '/api/projects', 'asked')"
in "(location.href = 'intent://x#Intent;scheme=terramentor-app;end', 'asked')"
in "location.href"
```

The worker is refused. The second opens the phone's browser and the third does nothing: the app's page is
the same one afterwards.

## 6. No frame reaches the native part

```sh
in "(async () => { const frame = document.createElement('iframe'); frame.setAttribute('sandbox', 'allow-scripts'); frame.src = '/sandbox.html'; document.body.append(frame); await new Promise((r) => { frame.onload = r; }); return true; })()"
adb forward tcp:9222 localabstract:webview_devtools_remote_$(adb shell pidof com.terramentor.app.dev)
```

In `chrome://inspect` pick the frame's context in the console: `typeof androidBridge` and
`typeof Capacitor` are both `undefined`. In the page itself, `Object.keys(Capacitor.Plugins)` holds `Phone`,
`SystemBars` and `WebView`, and no `CapacitorHttp` or `CapacitorCookies`;
`Capacitor.Plugins.WebView.setServerBasePath` is `undefined` or refused.

## 7. The parts around the page

```sh
# a shared PDF from another app: use the phone's Files app, Share, "Terramentor dev": the name once, without words of its own
in "(await Capacitor.Plugins.Phone.shared())"
in "(async () => { const { file } = await Capacitor.Plugins.Phone.shared(); const one = await fetch(file.url); const two = await fetch(file.url); return [one.status, one.headers.get('content-type'), (await one.blob()).size === file.size, two.status]; })()"

# the reminder: on for two minutes from now, then the alarm and its time
adb shell dumpsys alarm | grep -A3 com.terramentor.app.REMIND
adb shell dumpsys package com.terramentor.app.dev | grep -A12 'requested permissions'

# back: from a second screen to the first, then out of the app
adb shell input keyevent KEYCODE_BACK
```

The shared file gives 200, `application/pdf`, `true`, then 404.

Share it once more, choose "New course", and end the app while that window is open
(`adb shell am force-stop com.terramentor.app.dev`). The next start asks what the PDF is for again. Close
the window instead, and it does not.

## 8. A form never takes the client's place

```sh
in "(() => { const form = document.createElement('form'); form.method = 'post'; form.action = '/site/sign-out'; document.body.append(form); form.submit(); return 'sent'; })()"
adb shell input keyevent KEYCODE_BACK
in "[location.pathname, (await Capacitor.Plugins.Phone.account()).state]"
```

The log has no `POST /site/sign-out`, Back brings the client again, and the state is still `in`.

## 9. A photo from the camera

In the assistant: attach, "Take a photo". The phone's camera opens and not its file picker, the app asks
for no permission, and the photo is listed and sent. Then sign out:

```sh
adb shell ls /sdcard/Android/data/com.terramentor.app.dev/files/Pictures    # a file before, nothing after
```

## 10. Saving

Save the first file in Downloads. For the second one choose the first in the phone's dialog and agree to
write over it.

```sh
in "(Capacitor.Plugins.Phone.saveFile({ name: 'proof.txt', type: 'text/plain', base64: btoa('A'.repeat(300000)) }), 'asked')"
in "(Capacitor.Plugins.Phone.saveFile({ name: 'proof.txt', type: 'text/plain', base64: btoa('B'.repeat(1000)) }), 'asked')"
adb shell wc -c /sdcard/Download/proof.txt
```

1000 bytes: nothing of the longer file is left behind the new one.

Now the phone closes the app behind its dialog. Run the second line while the dialog is open, then save:

```sh
in "(Capacitor.Plugins.Phone.saveFile({ name: 'later.txt', type: 'text/plain', base64: btoa('C'.repeat(1000)) }), 'asked')"
adb shell am kill com.terramentor.app.dev; adb shell pidof com.terramentor.app.dev    # no number
adb shell wc -c /sdcard/Download/later.txt
adb shell run-as com.terramentor.app.dev ls cache/save
```

1000 bytes, no message, and nothing left in `cache/save`. Do the same once more with "Don't keep
activities" on in the developer options, where only the screen goes. With that option still on, sign in
through the browser: the app comes back signed in.

## 11. The bars in both themes

```sh
adb shell cmd uimode night no
in "Capacitor.Plugins.Phone.look({ dark: true, followsPhone: false })"     # light icons on the bars
adb shell cmd uimode night yes                        # still light
in "matchMedia('(prefers-color-scheme: dark)').matches"
in "Capacitor.Plugins.Phone.look({ dark: false, followsPhone: false })"    # dark icons
adb shell cmd uimode night no                         # still dark
```

`matches` is `true`: the page is told the phone's mode, not its own. Then choose the theme in the app's
settings instead of calling `look`: the icons change with it. Close the app and start it again with the
phone in the other mode: once the phone's splash screen is gone, the colour behind the page and the icons
are the theme's; with the theme on "System" they are the phone's.

## 12. A reminder while the app is open

With reviews due, set the reminder to two minutes from now and stay in the app until that time has passed.

```sh
adb shell dumpsys notification --noredact | grep -c 'pkg=com.terramentor.app.dev'
adb shell dumpsys alarm | grep -A3 com.terramentor.app.REMIND
```

0, no sound, and the alarm is set for tomorrow. Again with the app left by the Home button: it rings.

## 13. A refresh that failed

Signed in, with the widget on the home screen:

```sh
adb shell am force-stop com.terramentor.app.dev
adb shell "run-as com.terramentor.app.dev sed -i 's/name=.attempt. value=.[0-9]*/name=\"attempt\" value=\"0/' shared_prefs/phone.xml"
adb shell cmd connectivity airplane-mode enable
adb shell am start -W -n com.terramentor.app.dev/com.terramentor.app.MainActivity
adb shell run-as com.terramentor.app.dev grep attempt shared_prefs/phone.xml
adb shell dumpsys alarm | grep -A3 com.terramentor.app.COUNT
adb shell cmd connectivity airplane-mode disable
```

`attempt` is 19 hours ago and not now, and the widget's alarm is at most an hour away. An hour later,
with the phone awake, the site's log has `GET /site/app/due.json` though nobody opened the app.

## 14. One task

An empty `taskAffinity` keeps other apps' screens out of the app's task. The app itself must still be
found in it. Open the app, go to its second screen, then come back to it in each of these ways: the
launcher's icon, the widget, the reminder, a shared PDF, a sign-in through the browser. After each one:

```sh
adb shell dumpsys activity activities | grep -E 'Hist +#|taskAffinity='
```

The app has one line, `Hist #0` with `MainActivity`, and `taskAffinity=null` under it: no second one and no
browser page above it after the sign-in. The launcher's icon shows the screen that was left, and the recent
apps list the app once.

## 15. An event while the page loads again

```sh
in "(location.reload(), 'asked')"; adb shell input keyevent KEYCODE_HOME
```

At once share a PDF from the Files app into the app. The question about it appears when the page is up. The
same with "Don't keep activities" on: share, and leave the app by the Home button before the question is
there; it is there on the way back.

## 16. Leaving

Settings, "Sign out". The app shows its start screen with "Create an account" and "I already have an account", not an empty page, and:

```sh
in "[location.pathname, (await Capacitor.Plugins.Phone.account()).state, (await indexedDB.databases()).length, localStorage.length]"
adb shell run-as com.terramentor.app.dev cat shared_prefs/phone.xml
```

The state is `out`, the prefs hold no address and no due times, the widget says "Sign in", and the log has
one `POST /site/app/sign-out`.

## 17. The widget

In every size it can take, light and dark, at 100% and 200% text (`adb shell settings put system font_scale 2.0`),
with 7, 128 and 1234 reviews due, with nothing due and signed out: every digit is there, and no text runs into
the mark or out of the box. Again in German and in Arabic. On Android 11 or older, turn the phone on its side too.

# A newer build of the client

18 to 23. Run them after a change to `Builds`, `BuildDownload`, `BuildList`, `SignedList`, to what
`MainActivity` does with pages, or to `src/utils/appBuild.ts`. They need a debug build with a debug key
(`mobile/README.md`), a site with a folder for newer clients, and two client builds: `dist-1`, which is
inside the app, and `dist-2`, built later. In a shell:

```sh
state() { adb shell run-as com.terramentor.app.dev cat shared_prefs/builds.xml; adb shell run-as com.terramentor.app.dev ls no_backup/builds; }
# closes the app, makes it forget when it last looked, and opens it: it looks five seconds later
again() { adb shell am force-stop com.terramentor.app.dev; adb shell "run-as com.terramentor.app.dev sed -i 's/name=.asked. value=.[0-9]*/name=\"asked\" value=\"0/' shared_prefs/builds.xml"; adb shell am start -W -n com.terramentor.app.dev/com.terramentor.app.MainActivity; }
# leaves the app and comes back to it: an open page hears of a newer build then, and not before
away() { adb shell input keyevent HOME; sleep 2; adb shell am start -W -n com.terramentor.app.dev/com.terramentor.app.MainActivity; }
publish() { node mobile/tools/publish.mjs --dist "$1" --key <debug private key> --out <the site's folder> $2; }
```

## 18. A newer build arrives and opens

```sh
publish dist-2
again
in "(await Capacitor.Plugins.Phone.info())"
state
```

Open a course before the five seconds are over. The site's log has one `GET /site/app/build.json` and one
`GET` for each file the app does not have, all without a cookie; the list without gzip, the files with it.
The page stays as it is. `away`: it loads itself again, still on the course, and `buildId` is the one of `dist-2`. `state` shows its number as `good` and `newest`, and no
`next`. Back leads to the screen before.

## 19. An open page keeps its build

Install the app anew with `dist-1` inside. `again`, and open a review within five seconds. Once the files
are there, `away`: the page stays and shows "Update available". Go to a screen that was not open yet, by the
assistant or a link: it opens, and

```sh
in "document.querySelector('meta[name=build-id]').content"
```

is still that of `dist-1`. Press "Reload" in the banner: now it is that of `dist-2`. The same with half a
sentence in the assistant: the page does not load again until "Reload" is pressed.

## 20. A build that does not start

```sh
cp -r dist-2 dist-3; touch dist-3/index.html
for f in dist-3/assets/index-*.js; do echo 'throw new Error("no")' > "$f"; done
publish dist-3
again
```

`away` once the files are there: the page loads again and does not come up. With the app left in front, the
build before it is on the screen after about 30 seconds, at the same place. In `state`, `good` is the number of `dist-2`, `newest` that of
`dist-3`, and there is no `next`. `again`: the list is asked for, no file is, and the page does not load
again. Then `publish dist-2 --as-new` and `again`: that one is taken, and `away` opens it.

Once more, with `publish dist-3 --as-new`, but leave the app by the Home button for a minute while the page
is empty: that time does not count. And once more, but close the app from the recent apps two seconds after
each start, five times: `dist-3` still gets its 30 seconds the sixth time.

On an emulator, end the page's process twice within the 30 seconds:

```sh
adb root; adb shell "ps -A | grep sandboxed_process"; adb shell kill -9 <its number>
```

After the second time the build before it is there.

## 21. A download that is cut

Install the app anew and publish a build that shares few files with it. `again`, and turn on flight mode as
soon as the log shows the first file. The app goes on working, and `state` has `coming`. Flight mode off,
`again`: the log has only the files that were missing, and `away` opens the build.

## 22. A network with a data limit

```sh
adb shell cmd netpolicy set metered-network <the Wi-Fi's name> true
```

With more than 10 MB missing, as in 21, only the list is fetched; with less, everything. Set it to
`undefined` afterwards, then `again`: the rest arrives.

## 23. An update of the app in between

With `dist-2` downloaded and good, install an app with a newer client inside over the old one
(`adb install -r`): it opens the client it brought. Then the other way round, an app with `dist-1` inside
over a phone with `dist-2`: it opens `dist-2`, after one look at the site if files of the older app were
part of it. The learner stays signed in both times.

Last, raise `oldestShell` in `mobile/package.json` above the installed version, publish and `again`. The
app fetches the list and nothing else, and

```sh
in "(await Capacitor.Plugins.Phone.info()).appTooOld"
```

is `true`.
