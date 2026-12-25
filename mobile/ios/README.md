# Terramentor for iPhone

The web client inside a native shell, as in `mobile/android`: the app carries the built client and
answers the page's own files itself; `/api` and `/site` go to the site it was built for.

`mobile/tools/ios-project.test.mjs` checks the project on any computer. What to check by hand is under
"Check on a Mac and an iPhone" below.

- `PhoneLogic/` decides: who answers a request, what the page may send, what is due, when a reminder
  comes, whether a file is a PDF, whether a sign-in is ours. A Swift package without UIKit, with
  tests of the same decisions as the Android app's.
- `App/App/` is the app. `SiteHandler` answers the web view, `PhonePlugin` is what the page can ask for
  (`src/phoneApp.ts` is its other side), `Uploads` sends forms with files.
- `App/Widget/` is the widget (home screen and lock screen), `App/Share/` the entry in the share sheet,
  `App/Shared/` what the three have in common.
- `App/Config/` says which app a build is: `Debug.xcconfig` "Terramentor dev", `Release.xcconfig` the
  real one.

No package comes from outside but Capacitor (`mobile/node_modules/@capacitor/ios`), which the project
reads through `App/CapApp-SPM`.

## What differs from Android

- The page lives at `terramentor://<site>/`, not at `https://<site>/`: WebKit lets an app answer only a
  scheme of its own. Every request of the page therefore goes through `SiteHandler`, over `URLSession`.
- The session's cookie is in the keychain and in `URLSession`, never in the web view.
- WebKit drops the bytes of a form with a file before the app sees them, so the page hands such a form
  over in pieces: `uploadStart`, `uploadPart`, `uploadSend`, `uploadDrop` (`src/utils/formThroughApp.ts`).
  A body that is a `Blob` arrives empty for the same reason: send its `ArrayBuffer`.
- An iPhone app cannot count when a reminder rings. The next 14 are planned one by one, each with its
  words written then, and planned anew whenever the app learns something. After 14 days without the app
  they stop. After a change of the phone's language they keep the old one until the app is opened or
  refreshes itself.
- A share sheet cannot open its app. The PDF waits, and the app offers it the next time it is opened.

## Test the logic

On a Mac or on Linux with Swift 5.9 or newer:

```sh
swift test --package-path mobile/ios/PhoneLogic
```

## Build

Needs a Mac with Xcode 27 (Capacitor 9 asks for it) and Node 24.

```sh
npm ci && npm run build                  # in the repository: the client, into dist/
npm ci --ignore-scripts --prefix mobile
node mobile/tools/prepare.mjs --dist dist --out mobile/ios/App/App/Client --ios
node --test mobile/tools/ios-project.test.mjs
cd mobile/ios/App
xcodebuild build -project App.xcodeproj -scheme App -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build CODE_SIGNING_ALLOWED=NO
```

or open `App.xcodeproj` and press Run. Run `prepare.mjs` again after every client build. Do not run
`cap sync` or `cap copy`: they write their own copy of the client and their own package list.

An unsigned build has no app group and no associated domain: the widget then knows nothing of the app, and
signing in cannot come back. For those, sign it.

### Sign it

`App/Config/Local.xcconfig`, which git leaves out:

```
DEVELOPMENT_TEAM = ABCDE12345
```

With a paid Apple developer account Xcode then makes the rest by itself: three app ids
(`com.terramentor.app`, `.widget`, `.share`), the app group `group.com.terramentor.app`, and the
associated domain. The debug build has the same with `com.terramentor.app.dev`.

App Store Connect takes a build number once for each version. A second upload of the same version needs
a higher `CURRENT_PROJECT_VERSION` in this file.

Another site for the debug build goes into the same file: `TM_HOST[config=Debug] = my-site.example`.

## What the site must do for signing in

Signing in returns through an https address of the site, which needs iOS 17.4 and the site's word:

- `https://<site>/.well-known/apple-app-site-association`, as `application/json`, without a redirect:
  `{"webcredentials": {"apps": ["<team>.com.terramentor.app"]}}`
- `/connect` and `/site/app/claim` with `platform=ios`
- after the learner agrees, a redirect to `https://<site>/site/app/signed-in?code=…&state=…`, or
  `?error=denied&state=…`

Apple's servers fetch the first file for a release. For a debug build switch on Settings > Developer >
Associated Domains Development on the iPhone; it then asks the site itself.

## Change something

- **A Swift file, new or renamed**: add it in Xcode, to every target that uses it. The test names one
  that was forgotten.
- **Words, the icon, the version**: they come from the Android app's `strings.xml`, `server/iconArt.js`
  and `mobile/package.json`. Change it there and run `node mobile/tools/ios-resources.mjs`. The few words
  only an iPhone needs are in that script.

## Check on a Mac and an iPhone

1. `swift test`, then the unsigned build, as the Phone app workflow runs them.
2. The simulator, against a test site: does the first screen come up, and does a **POST** of the page
   arrive? The app sends a request on only when its `Origin` is the page's own (`OwnRequest.isPages`).
   If WebKit leaves the header out, every answer to a card is refused with 403.
3. A lesson that writes itself word by word; leaving it half way; the app in the background meanwhile.
4. An upload, small and over 100 MB; a file opened; a file saved.
5. On an iPhone, signed: sign in, cancel a sign-in, sign out in flight mode, sign in as somebody else.
6. The camera for a photo of an answer. A finger held on a picture in a lesson, then the entry that saves
   it; the same from an opened picture. A course's material: film a video from its button for files.
7. The reminder in each of its words, the widget in each of its states, light and dark, with large text,
   and in a language that is read from right to left.
8. A PDF from Files, from Mail and from a browser; something that is not a PDF.
9. That no backup holds the session, the widget's list or the page's data.

## The App Store

Apps are uploaded with a current Xcode. The privacy manifest (`App/App/PrivacyInfo.xcprivacy`) says what
leaves the phone: the account's e-mail address and id, and what the learner adds. The answers in App
Store Connect must say the same.
