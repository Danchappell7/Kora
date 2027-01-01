# Kanbo's iPhone and Android app

The website's own code (`../src`, built with `VITE_NATIVE=1`), packed in a small shell (Capacitor 9). Every push to the branch `app-shell` (or `app-next`, what comes after it) builds it on
GitHub's machines (`.github/workflows/app-check.yml`) and leaves pictures and reports on the `app-results-…` branches (`next-results-…` for pushes to `app-next`, the version after).

The iPhone's app is the iPad's as well: one build, `TARGETED_DEVICE_FAMILY = "1,2"` in all three programs. An iPhone stays upright, an iPad turns and
takes any size of window (`CapacitorView.swift`). `app-results-ipad` has its pictures, and in `pictures/store` the ones for the store: 13 inches, as Apple
asks for, of the made-up team in `ci/pretend-store.mjs`.

## The version

`version.xcconfig` is the one place, for both phones. For a release raise both numbers by hand; the second only ever goes up. A test build has its
run's number instead (`KANBO_BUILD`).

## What the stores would get

Beside the test builds, each run makes the ones for the stores, unsigned: `app-results-ios-release` and `app-results-android-release`.
`ci/check-release.mjs` looks at them as a store does on arrival. `android-release.txt` and `ios-release.txt` say what it found, and the sizes. It stops at pages that know no server (the demo); `KANBO_DEMO=1` lets those through, which the test builds want and an upload never does.
Android's is made smaller by R8, which can break what's called by name, so it's opened and used in the emulator as well (`android-opened.txt`). If
`android-missing-rules.txt` is there, its lines belong in `android/app/proguard-rules.pro`.

**Apple's privacy files**: each of the three iPhone programs has a `PrivacyInfo.xcprivacy`. When new Swift asks the phone for something Apple wants a
reason for, `ci/upload.test.ts` fails and says which. When something new is collected, the app's file, the form in App Store Connect and the one in
Play Console change together.

**Before the app is in any store, or on a tester's phone: DEPLOYMENT.md Step 30** (updates 0064 to 0067 and the functions, in one go). Without it there's
no reporting and no deleting of names, which both stores ask for, and the widget, sharing and Siri aren't offered, since the phone can't get its key.

## Buttons on notices

Kanbo's server sends a button only to an app that knows it. The app says so behind its version when it registers (`1.1+press`, `src/lib/phoneNotices.ts`);
`webpush.ts` reads that, and an app that doesn't say it gets the buttons there always were. A later button needs a word of its own there
(`1.2+press+snooze`): an app that's out already never learns a new one.

## On time before a meeting, on Android

Android wakes an app on the minute only with a permission for exact alarms. Kanbo declares `SCHEDULE_EXACT_ALARM`, which does nothing until the person
allows it on the phone's own page, "Alarms & reminders". "Before a meeting", in Settings › Notifications, says that the reminder may come late and has a
button to that page; once it's allowed, the sentence goes. Nobody is asked anywhere else. Without it the reminder comes by the two inexact alarms it
always had (`Meeting.java`), and the focus timer has only those.

By Google's documentation as it stood on 1 January 2027:
- Android 8 to 11 (we start at 8): no permission for this, every app may. `canScheduleExactAlarms()` and the page exist from Android 12.
- Android 12 and 13: allowed when Kanbo is installed, and people can take it back.
- From Android 14: not allowed for a new installation, nor after moving to a new phone. A phone that's updated to 14 with Kanbo on it keeps what it had.
- When it's given, Android tells the app, and `Meeting` plans again. When it's taken back, Android stops the app, throws its exact alarms away and tells
  nobody: that's why the inexact ones are always set as well.
- The pages on what changes in Android 15, 16 and 17 name nothing more about it.
- Google Play wants a declaration for the other one, `USE_EXACT_ALARM`, and keeps it for apps whose core is a clock or a calendar. For everything else its
  policy points to `SCHEDULE_EXACT_ALARM`, and names no form for it. Don't swap them.

## When the company accounts exist

None of this is switched on. Nothing here is a secret except where it says so.

**1. Apple's team, and links that open the app on an iPhone**
- `supabase/functions/_shared/appIds.ts`: `team` = the Team ID. The website's next release then serves `/.well-known/apple-app-site-association`, and
  tasks, projects, the CRM and invitations open in the app. `src/lib/appLinks.ts` is the list. (`src/lib/appLinks.test.ts` says today that there's no team: change that line with it.)
- At Apple, for the id `uk.co.kanbo.app`, tick: Associated Domains, App Groups, Sign in with Apple, Push Notifications, Time Sensitive Notifications.
  For `uk.co.kanbo.app.widgets` and `uk.co.kanbo.app.share`: App Groups. The group is `group.uk.co.kanbo.app`.
- The app already asks for the links (`com.apple.developer.associated-domains` in `ios/App/App/App.entitlements`).

**2. Notices on an iPhone.** Add to `ios/App/App/App.entitlements`, inside `<dict>`:

```xml
<key>aps-environment</key>
<string>$(KANBO_APNS)</string>
<key>com.apple.developer.usernotifications.time-sensitive</key>
<true/>
```

and to the app's own two sets of build settings in `ios/App/App.xcodeproj/project.pbxproj` (the ones with `PRODUCT_BUNDLE_IDENTIFIER = uk.co.kanbo.app;`):
`KANBO_APNS = development;` in Debug and `KANBO_APNS = production;` in Release. `KanboPlugin.swift` tells our server the same two doors (`sandbox`,
`production`), so they have to go together. The second key lets "a task is due" through a Focus; the server asks for it already (`_shared/phonepush.ts`).
Only the app gets these, not the widgets or the share window. Try it on a signed build first: with either key and no profile that allows it, a real iPhone
won't install the app.

**3. Links that open the app on an Android phone**
- `appIds.ts`: `android` = what Play Console shows under App signing as "SHA-256 certificate fingerprint" (Google's key, not the upload key).
  The website's next release then serves `/.well-known/assetlinks.json`.
- From Android 15 a task's and an invitation's link open the app too. Older phones can't tell `/?task=…` from a sign-in on its way back to the website,
  so they leave both in the browser; projects, the Inbox and the CRM open in the app on all of them.

**4. Notices on an Android phone**: `android/app/google-services.json` from Firebase. It isn't a secret, but it doesn't belong in a public repository:
the release build writes it there.
