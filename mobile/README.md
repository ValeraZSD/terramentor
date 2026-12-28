# Terramentor for Android

The iPhone app has its own page: [ios/README.md](ios/README.md).

The web client inside a native shell. The app carries the built client and answers the page's own
files itself; everything else (`/api`, `/site`) goes to the site it was built for, with the web view's
cookies, uploads and streams.

- `tools/prepare.mjs` puts a built client into the app and writes `app-shell.json`: the files, the
  client's screens and the headers of each document.
- `android/app/src/main/java/com/terramentor/app/` is the shell. `RequestRule` decides who answers a
  request, `PhonePlugin` is what the page can ask for (`src/phoneApp.ts` is its other side).
- `tools/proof.md` lists what to check on a phone, and after which change.

## Build a debug app

Needs Node 24, JDK 21 (`JAVA_HOME`) and the Android SDK with platform 37 and build-tools 36.0.0
(`ANDROID_HOME`).

```sh
npm ci && npm run build            # in the repository: the client, into dist/
cd mobile
npm ci --ignore-scripts
npm run prepare-client             # dist/ into the app; --dist <folder> for another build
npm test
cd android
./gradlew testDebugUnitTest assembleDebug -PtmHost=my-site.example
```

`tmHost` is the site's host name, with a port if it is not 443. The site must be served over https and
let `com.terramentor.app.dev` sign in: it answers `/connect` and the addresses under `/site/app/`, which
the server in this repository does not have. A debug build also trusts certificates the phone's owner
installed. Android 17 keeps apps away from addresses on the local network: give the site a
public address, or build for a host name that points at 127.0.0.1 and run `adb reverse tcp:<port> tcp:<port>`.
The app is `android/app/build/outputs/apk/debug/app-debug.apk`; it installs
beside the released one, as "Terramentor dev".

Run `prepare-client` again after every client build. Do not run `cap sync` or `cap copy`: they put
their own copy of the client into the app and rewrite the Gradle files. `capacitor.config.json` is only
there for Capacitor's command line; the app sets its options in `MainActivity`.

## Build a release

First make the update key, as described below under "Make the key, once". Then
`./gradlew assembleRelease -PtmSigning=<file>`, with a properties file outside the repository that has
`storeFile`, `storePassword`, `keyAlias` and `keyPassword`. Without it the build stops before it
compiles anything. The host is `learn.terramentor.com` unless `tmHost` says otherwise.

The version is the one in `package.json`: `1.2.3` becomes version code 10203.

## Newer clients for apps that are installed

The app takes newer builds of the web client from its site, so that it keeps up with the site between
two versions of the app. It takes one only with a signature of a key it was built with. The private half
of that key stays on the computer of whoever publishes; it belongs in no repository and not on the
site's server.

### Make the key, once

This command and the ones under "Publish a build" run in the repository's own folder, and `~` is your home
folder: in a shell that does not know it, write the whole path.

```sh
node mobile/tools/publish.mjs --new-key ~/terramentor-build.key --public mobile/android/app/release-build-key.pem
```

The first file is the private key: keep a copy somewhere safe. Without it, installed apps get no newer
client until people update the app itself. The second file is the public half. Commit it: a release does
not build without it.

A debug build has a key of its own, `mobile/android/app/debug-build-key.pem`, which git ignores. Make it
with the same command and another private file. Without it a debug build takes no newer client. To
publish for a debug build, name that key too: `--app-key mobile/android/app/debug-build-key.pem`.

### Publish a build

```sh
npm run build
node mobile/tools/publish.mjs --dist dist --key ~/terramentor-build.key --out ~/terramentor-app-build
```

The folder holds `build.json`, which is the signed list, and `files/`, each file under its SHA-256, with a
`.gz` beside it where that is smaller, for a server that sends those. The
site hands them out at `/site/app/build.json` and `/site/app/files/<sha256>`. Copy `files/` there first
and `build.json` last. Give the same folder the next time: a build must be newer than the one in it, and
the files of that one stay for phones that are in the middle of it. One run at a time works in the
folder: a run that was ended from outside leaves `.lock` there, which you then delete.

To go back to an older client, publish that one with `--as-new`. It must be able to read what the newer
one stored on the phone.

When a client needs something new of the app's own code, raise `oldestShell` in `mobile/package.json` to
the version of the app that has it. Older apps then keep the client they have, and tell the page that
they need an update. Build the client inside an app no earlier than the published one: an app that brings
an older one opens the published client instead.

### What the app does with it

It looks at a start and when it comes to the front, at most every four hours, and fetches the files it
does not have. More than 10 MB waits for a network without a data limit. An open page keeps its build:
the next start opens the new one, or the page loads itself again when the app comes back to the front and
nothing is lost by it. A build whose page does not say within 30 seconds on the screen that it started is
dropped for the last good one, for good. So is one that people left three times after 10 seconds or more,
and one whose page's process ended twice.
`Builds` decides which build opens, `BuildDownload` fetches, `SignedList` and `BuildList` read the list.

### Replace the key

1. Make a new key, with another file for its public half.
2. Put both public halves into `release-build-key.pem`, one under the other, and release the app.
3. Go on publishing with the old key until people have that version. An app that knows only the old key
   takes nothing signed with the new one.
4. Publish with the new key, and take the old half out in a later release.

If the old key is in wrong hands, leave out its half in step 2 and publish with the new key at once, into a
new folder: the tool does not go on from a list of a key the app no longer knows. An app without that
update still trusts the old key, so check who can write to the folder on the site.
