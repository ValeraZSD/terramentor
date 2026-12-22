# Terramentor for Android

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
let `com.terramentor.app.dev` sign in. A debug build also trusts certificates the
phone's owner installed. Android 17 keeps apps away from addresses on the local network: give the site a
public address, or build for a host name that points at 127.0.0.1 and run `adb reverse tcp:<port> tcp:<port>`.
The app is `android/app/build/outputs/apk/debug/app-debug.apk`; it installs
beside the released one, as "Terramentor dev".

Run `prepare-client` again after every client build. Do not run `cap sync` or `cap copy`: they put
their own copy of the client into the app and rewrite the Gradle files. `capacitor.config.json` is only
there for Capacitor's command line; the app sets its options in `MainActivity`.

## Build a release

`./gradlew assembleRelease -PtmSigning=<file>`, with a properties file outside the repository that has
`storeFile`, `storePassword`, `keyAlias` and `keyPassword`. Without it the build stops before it
compiles anything. The host is `learn.terramentor.com` unless `tmHost` says otherwise.

The version is the one in `package.json`: `1.2.3` becomes version code 10203.
