# The Android app

tsundoku is a web app; on an Android TV, phone or tablet it is held by a small
Android app of its own: one activity and a WebView, plus the pairing a remote
or a thumb can type, a list of the servers the device knows, and its own
updates. One Gradle project in `android/` builds it twice, as the TV's app and
as the phone and tablet one. This document is that app: what it is, how it is
built, signed and installed, how it finds and talks to a server, and what
differs between a TV and a phone.

The web side of a TV, the ten-foot layout the library draws and the focus
layer the remote moves, is [`TV.md`](TV.md) and [`FOCUS.md`](FOCUS.md). This
app is the container around it. The plan to make the phone and tablet app a
self-contained reader, with its own library and extensions on the phone, is
[`ANDROID-EDITION.md`](ANDROID-EDITION.md); nothing of it is built yet.

## Why an app, and not the browser

Android TV has no Chrome, so tsundoku cannot be installed from a browser
there, and a Trusted Web Activity needs Chrome too. A WebView app gets a
launcher banner, passes the remote's keys through, keeps the screen awake
(which over plain http a page cannot ask for), and can show a code the page
sets as a cookie.

On a phone or tablet the PWA ([`INSTALL.md`](INSTALL.md)) still works over a
tailnet; the app is for reading without a browser in between, and without the
browser's habits, chiefly a pinch or a double tap scaling the whole page off
its grid. Being native also buys what a page cannot do:

- **Zoom is off.** Pinch and double tap do nothing. The WebView is told so
  (`setSupportZoom(false)`), and the page says it too: in the app (the
  `TsundokuApp/` or `TsundokuTV/` token in its user agent) `src/app.html`
  pins the viewport to `minimum-scale=1, maximum-scale=1, user-scalable=no`
  before anything draws. The setting alone is not enough on every WebView
  build: the 2026.11.15 app could not be pinched on a Galaxy Z Fold6 but
  pinched every screen on a Xiaomi Pad 5 running LineageOS, whose WebView is
  LineageOS's own. A viewport whose scale is pinned holds on any Chromium.
  The pairing page the APK ships (`android/app/src/main/assets/pair`) pins
  its own in the file, with no user-agent check: it only ever opens in the
  app. The readers' zoom is untouched: it is the page's own (`--zoom`, drawn by
  the reader, doc/READER.md "Zoom"), not the WebView's. A browser keeps its
  pinch. `tests/phone-app-zoom.e2e.ts` pinches all three: the app, the
  pairing page, and a browser.
- **No rubber band at the ends.** A drag past a scroller's end does nothing,
  as in an app, instead of stretching the content and springing back as a
  web page does. Two halves: the WebView's own stretch, off natively
  (`overScrollMode = OVER_SCROLL_NEVER` in `MainActivity.configure`, both
  flavors), and the page's scrollers, which in the app say
  `overscroll-behavior: none` (`src/app.html` marks the root `data-app`, and
  `src/lib/styles/base.css` sets it there and on every element, over the
  sheets' own `contain`; the pairing page sets it in its file). A browser
  keeps its stretch and pull-to-refresh. `tests/phone-app-zoom.e2e.ts` checks
  the page half; the native half has no JVM test (the unit tests have no
  Android runtime), so it is checked on a device.
- **Screenshots are allowed.** The app does not set `FLAG_SECURE`, which
  [`PRIVACY.md`](PRIVACY.md) says a PWA can never promise anyway: Android's
  "this app doesn't allow screenshots" on every try costs more than the
  recents thumbnail it would hide.
- **The screen stays awake**, over plain http too, where the page has no wake
  lock ([`WIFI.md`](WIFI.md)).
- **Pairing with six digits**, over a friend's Wi-Fi or a tailnet, on every
  device the same way.

## One project, two flavours

`android/` is a Gradle project in Kotlin DSL, the only Android code in this
repository.

|                            |                                                     |
| -------------------------- | --------------------------------------------------- |
| Kotlin                     | 2.2.20                                              |
| AGP / Gradle               | 8.13.0 / 8.14.3                                     |
| JDK                        | 17 or newer (AGP 8.13's floor); bytecode targets 17 |
| `compileSdk` / `targetSdk` | 36                                                  |
| `minSdk`                   | 23: old TV boxes, and nothing here needs more       |

It builds two apps as product flavours of one dimension, `form`:

| Flavour  | Application id              | Release APK                  | `BuildConfig.FORM` |
| -------- | --------------------------- | ---------------------------- | ------------------ |
| `tv`     | `dev.masshiro.tsundoku.tv`  | `tsundoku-tv-<version>.apk`  | `"tv"`             |
| `mobile` | `dev.masshiro.tsundoku.app` | `tsundoku-app-<version>.apk` | `"mobile"`         |

Every line of pairing is shared, in `src/main`: the address parser, the probe,
the launch attempts, the server list, the bridge, BACK, and the pairing page
(`assets/pair/index.html`). What differs is decided in one place, `Form.kt`,
from the flavour's `BuildConfig.FORM`, one tested function per difference
(`FormTest`); an unknown value is the TV:

| Decision                | TV                                       | Phone and tablet                    |
| ----------------------- | ---------------------------------------- | ----------------------------------- |
| The page width          | pinned to 960 CSS px (`Scale.kt`)        | the page's own `width=device-width` |
| Text size               | 100%, whatever the TV says               | Android's font size, capped at 130% |
| User agent              | `TsundokuTV/<version>`                   | `TsundokuApp/<version>`             |
| Remote keys             | MENU and the media keys (`Keys.kt`)      | none: a finger and the keyboard     |
| The cutout and keyboard | nothing to pad                           | padded natively (`Insets.kt`)       |
| Raising the keyboard    | never for a page (it covers the buttons) | when a page focuses a field         |

The few things that are manifest or theme live in each flavour's folder, merged
over `src/main`'s manifest: `src/tv` has the `LEANBACK_LAUNCHER` entry,
`android.software.leanback` (`required=false`), the banner and the landscape
lock; `src/mobile` has `adjustResize`, a dark and a light theme
(`values/` and `values-notnight/`), and the services: `KeepService`, and
`EngineService` in a process of its own, `:engine`, where the extension engine
runs ([`ANDROID-EDITION.md`](ANDROID-EDITION.md), "Trust"). The TV app has neither.

The Kotlin package and the namespace are `dev.masshiro.tsundoku.tv` for both:
renaming them would move every file for no behaviour, and the application id
is what Android installs by. The bridge keeps the name `TsundokuTV` on both for
the same reason and a better one: it is the contract the web app reads
(`MoreSheet.svelte`'s SERVERS, the layout's server name), so the phone gets the
server list with no second bridge to keep in step.

One activity (`MainActivity.kt`) and a WebView. The parts worth testing are
pure Kotlin beside it: `Address`, `Attempts`, `Back`, `BridgeGuard`,
`FailedLoad`, `Forget`, `Form`, `Given`, `Insets`, `Keys`, `LeaveWindow`,
`Network`, `Probe`, `Scale`, `Servers`, `Shortcuts`, and the updater's
`ReleaseCheck`, `Versions`, `B64` and `Updater`.

The main manifest asks for `INTERNET` and `REQUEST_INSTALL_PACKAGES` (the app
installs its own updates), declares `android.hardware.touchscreen` not
required (a TV has none), sets `allowBackup="false"`, and makes the activity
`singleTask`, exported, with a plain `LAUNCHER` entry (the phone's, and on a TV
a second one beside leanback's, so a TV build still installs on a phone for a
look) and the `tsundoku://connect` link ([below](#handing-the-app-an-address)).
Its `configChanges` include `orientation`, `screenSize` and `uiMode`, so a turn
or a light/dark switch does not recreate the activity.

## Building

```sh
cd android
./gradlew assembleTvDebug assembleMobileDebug testTvDebugUnitTest testMobileDebugUnitTest
./gradlew --stop                 # always: a daemon outlives the build otherwise
```

The phone flavour needs two things from outside `android/`:

- **tsundoku-engine's checkout**, whose sources the phone app compiles
  (`doc/ANDROID-EDITION.md`, "The engine's code is shared"). It is looked for
  beside this repository; pass `-Ptsundoku.engine.dir=<path>` for another.
  Any build stops without one, a TV-only build included, saying so: the
  check runs when Gradle configures the project, which covers both flavours.
  `android-apk.sh` passes the property itself, naming `../tsundoku-engine`
  beside this checkout (or `TSUNDOKU_ENGINE_DIR`), since its worktree has no
  engine beside it (`doc/RELEASE.md`, "With the engine the bundles take").
- **The web edition's build**, `build-web/` at the repository's root, from
  `yarn run build:web`. It becomes the phone app's `assets/web/`. Without it
  the APK builds with no web edition in it.

Both are copied into `app/build/generated/` by a task per phone variant
(`syncMobileDebugEngineSources`, `syncMobileDebugWebAssets`), registered as
the variant's generated sources and assets through AGP's variant API, so an
incremental build picks up a changed or added engine file without
`--rerun-tasks`.

The SDK is found by `ANDROID_HOME` or a `local.properties`, which is
gitignored. Gradle's downloads go to `~/.gradle`; everything the build writes
stays under `android/` and is gitignored. No APK is committed.

The JVM unit tests run once per flavour ([Tests](#tests)); nothing
instrumented runs, since there is no emulator image in the build.

## Signing and releasing

A release is `ops/release/android-apk.sh`:

```sh
ops/release/android-apk.sh 2026.11.02                # both apps
ops/release/android-apk.sh 2026.11.02 --app tv       # or phone
ops/release/android-apk.sh 2026.11.02 --ref HEAD --out DIR   # a trial from any commit
```

`ops/release/tv-apk.sh <version>` is the same script with `--app tv`. It builds
the tag `release/<version>` in a clean detached worktree, never the working
tree, and refuses a version with no tag; `--ref` builds a trial from any
commit and needs its own `--out`, so a trial cannot land in a release's folder
under the names the publisher ships. The APKs go to
`$RELEASE_DIR/out/<version>/` (`RELEASE_DIR` defaults to
`/mnt/hdd2/tsundoku/release`), each one's line appended to that folder's
`SHA256SUMS` beside the bundles'. It does not run `yarn run release` and does
not change what that script does ([`RELEASE.md`](RELEASE.md), "The Android
apps"). Gradle is stopped and the worktree removed when it ends, whether it
succeeded or not.

The release keystore is a secret that must outlive any one machine, so the
repository never holds it. Four environment variables are the contract, and
one key signs both apps (the names keep the `TSUNDOKU_TV_` prefix):

```sh
TSUNDOKU_TV_KEYSTORE=/path/to/tsundoku-tv.jks
TSUNDOKU_TV_KEYSTORE_PASSWORD=…
TSUNDOKU_TV_KEY_ALIAS=tsundoku
TSUNDOKU_TV_KEY_PASSWORD=…
```

Creating it, once, and keeping it backed up elsewhere (losing it means no update
can install over the old app):

```sh
keytool -genkeypair -v \
  -keystore ~/.config/tsundoku/tsundoku-tv.jks \
  -alias tsundoku -keyalg RSA -keysize 4096 -validity 10000
# store it in a password manager, never in the repository
```

Without all four (and the file present) there is no release signing config,
and the script builds **debug-signed APKs named `-debug`**
(`tsundoku-tv-<version>-debug.apk`). An APK installs over the same app only if
it is signed with the same key, so a debug build and a release build cannot
update each other. In `build.gradle.kts` the alias and key password are read
into `tvKeyAlias` and `tvKeyPassword`, not `keyAlias` and `keyPassword`:
inside `create("release") {}` those names are the `SigningConfig`'s own (empty)
properties and would shadow them.

The version, passed as `-PversionName` (or `TSUNDOKU_TV_VERSION`, else
`1.0.0`), is the release's date version. It becomes the user agent's
`TsundokuTV/<version>` or `TsundokuApp/<version>`, and `versionCode` is that
date as `YYYYMMDDNN` (the `.N` suffix capped at 99; a name that is not a date
version is 1), so every release is newer to the installer than the one before.
`Versions.code` in the app is the same rule, and `VersionsTest` holds the two
together.

## Updates

The app updates itself from the release host (`BuildConfig.UPDATES_URL`, the
same host every installed computer checks; `TSUNDOKU_UPDATES_URL` at build
time points it at a test host), checking `latest.json`'s ed25519 signature
against tsundoku's release key, as a friend's computer does. Android 6 has no
ed25519 of its own, hence `net.i2p.crypto:eddsa`. SETTINGS shows it as THIS
APP, and the library offers it. [`UPDATES.md`](UPDATES.md), "The Android
apps", is the whole of it.

## Installing

A debug APK by `adb` over the network (Android TV's developer options enable
network debugging):

```sh
adb connect <tv-address>:5555
adb install -r app/build/outputs/apk/tv/debug/app-tv-debug.apk
```

or as a file: copy the APK to a USB stick, plug it into the TV, and open it in
the TV's own file manager (most TVs ask once to allow installing from that
app). Android TV also accepts `adb push` to `/sdcard/Download/` and a package
installer app. On a phone, `adb install -r tsundoku-app-<version>.apk`, or open
the file on the phone (Android asks once to allow installing from that app).
The phone app installs beside the PWA and any other browser wrapper and touches
neither.

The TV's launcher shows **tsundoku** with the wordmark banner (320×180, drawn
from `android/banner/tv-banner.svg`); the icon is the app's own 積 on graphite.

## The screens

The pairing and server screens are split between the app's own page
(`assets/pair/index.html`) and the computer's routes. These are the screens, and
what each is called in this doc:

| Screen name                                             | What it shows                                                 | Whose                                   |
| ------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------- |
| The first screen                                        | Welcome: what the app does and the three steps, START →       | the app's page (`#welcome`)             |
| THIS PHONE's GET STARTED                                | LOCAL empty: two steps, WHAT READS HERE, PAIR →               | the web app (`LocalStart.svelte`)       |
| The first screen from PAIR →                            | `#welcome` saying this phone's library stays, BACK to it      | the app's page (`#welcome`)             |
| The address screen                                      | The computer's address                                        | the app's page (`#address`)             |
| The code screen                                         | The six digits                                                | the computer's `/pair/tv`               |
| The not-answering screen                                | Nothing answers: what was tried, the likely reasons, retrying | the app's page (`#lost`)                |
| The paired page                                         | Paired, OPEN THE LIBRARY →                                    | the computer's `/pair/tv`               |
| The bar's server cell                                   | The library bar's `ON LIVING ROOM` cell                       | the web app (`src/routes/+page.svelte`) |
| SERVERS                                                 | The list of servers                                           | the web app (`MoreSheet.svelte`)        |
| A server's options                                      | What can be done with one server                              | the web app (`MoreSheet.svelte`)        |
| FORGET                                                  | Forgetting a server                                           | the web app (`MoreSheet.svelte`)        |
| RENAME                                                  | Renaming a server                                             | the app's page, `#rename=<origin>`      |
| MORE's SERVERS row                                      | MORE with its SERVERS row                                     | the web app (`MoreSheet.svelte`)        |
| ADD A SERVER                                            | The address screen, step `ADD A SERVER · 1 OF 2`              | the app's page, `#add`                  |
| The added screen                                        | A server added, in place of the computer's paired page        | the app's page, `#added=<origin>`       |
| The not-answering screen with the other servers offered | Nothing answers, with the other servers offered               | the app's page, `#lost=<origin>`        |
| THIS PHONE in SERVERS                                   | LOCAL, the phone's own library, as SERVERS' first row         | the web app (`MoreSheet.svelte`)        |
| THIS PHONE's options                                    | WHERE, ITS NAME, ITS OWN, SPACE; OPEN →, RENAME, FREE SPACE → | the web app (`MoreSheet.svelte`)        |
| READ ON THIS PHONE                                      | The not-answering screen offering LOCAL above MOST LIKELY     | the app's page, `#lost=<origin>`        |
| The PHONE row                                           | A series' KEEP ON PHONE: NEXT 10, ALL N, SELECT, the progress | the web app (`SeriesPanel.svelte`)      |
| SETTINGS › 09 — THIS PHONE                              | KEPT, LIMIT, DATA, REMOVE ALL                                 | the web app (`settings/+page.svelte`)   |
| ON THIS PHONE                                           | Everything kept, largest first, with the meter                | the web app (`/settings/phone`)         |

SERVERS, its options and FORGET are panels over the library, so they are the
web app's, reading the bridge at runtime, in the 420 px panel every TV sheet
is. RENAME and the add are whole screens, before or beside pairing, so they are
the app's own page, as the first screen, the address screen and the
not-answering screen are. The two halves talk only through
`window.TsundokuTV`.

The app's own page is served by `WebViewAssetLoader` at
`https://appassets.androidplatform.net/pair/index.html` on both flavours, never
as a `file://` page ([below](#the-apps-own-page)). It moves between screens by
its URL fragment, the entry points below: `#connect=`, `#ask=`, `#bad=`,
`#long=`, `#lost=`, `#add`, `#added=`, `#rename=`.

## On launch

- **An address given at launch** ([below](#handing-the-app-an-address)) is
  dealt with first, whether it came with a cold start or with a second
  `am start` on an app already open. One in the list is checked and opened;
  one that is not waits on the address screen for CONNECT
  ([below](#an-address-from-outside-is-asked-about)) and is never stored before
  that.
- **The last used server that answers** opens its library directly. The device
  keeps a list ([Servers](#servers)) and launch opens the one whose library was
  open last; there is no default to mark. The answer is the web app manifest:
  `/manifest.webmanifest`'s name must be tsundoku's, so a router, a NAS or
  another web server does not pass.
- **The last used server that does not answer** shows the not-answering screen
  for it, what it tried and the three likely reasons, keeps probing every 5 s,
  and offers the other servers beside the reasons (not answering, with other
  servers). It never silently opens another.
- **No server at all, remembered or given,** shows the first screen on the
  TV. On a phone or tablet it opens LOCAL instead (below).
- **On a phone or tablet, LOCAL** ([below](#this-phones-own-library)) counts
  as a library like any other: when it was the one open last, launch opens it
  at once, with no probe, since it is in the app and always answers. A LOCAL
  never opened loses launch to any computer in the list. **A new install**,
  with no computer and LOCAL never opened, opens LOCAL too
  (`Servers.launch`, c1196): THIS PHONE's empty library, whose GET STARTED
  is a repository, then an extension, and a computer to pair
  ([`ONBOARDING.md`](ONBOARDING.md), "This phone's own library"). The first
  screen is then reached from its PAIR → ([below](#this-phones-own-library)).
  A computer that does not answer is never
  replaced by LOCAL on its own; its not-answering screen offers LOCAL, and only
  a tap opens it.

### Handing the app an address

Typing a tailnet name on a remote is worse than the six digits that follow it,
so the app also takes the computer's address from outside: a launch extra, or a
link carrying the same address. Both reach the app whether it is closed or
already open (`singleTask` sends the second launch to `onNewIntent`).

```sh
adb connect <tv-address>:5555          # once, if it is not connected
adb shell am start -n dev.masshiro.tsundoku.tv/.MainActivity \
  --es url https://zen.tailnet.ts.net:8443
```

A launcher, or another app that only has a URL, can use the link instead:

```sh
adb shell am start -a android.intent.action.VIEW \
  -d 'tsundoku://connect?url=https%3A%2F%2Fzen.tailnet.ts.net%3A8443'
```

`url` is the whole address, percent-encoded in the link. If both the extra and
the link are there, the extra wins: it is what the command above sends. Either
way, an address the device does not already have shows the question
[below](#an-address-from-outside-is-asked-about), and somebody at the device
presses CONNECT.

On a friend's install the same command takes that computer's own address, which
is also what a failing LAN probe leaves to type: `--es url
http://192.168.1.23:42143` (their `PORT` if they changed it). The whole address
is the one thing the address screen would otherwise ask for on a remote.

Only `http` and `https` with a host are accepted (`Address.intentOrigin`): a
tailnet name, a domain or an address, on a port from 1 to 65535 (a port of 0, or
one above 65535, is refused rather than rewritten to the default one). Only the
origin is kept: a path, a query and a fragment are dropped, and an address
carrying a username or password is refused. A bare `host:port` is not enough
here, although it is on the address screen: nothing was typed, and the command
can always give the scheme. `Given.kt` decides what the page does with what
arrived:

| What arrives                                        | Entry point | What the page does                                              |
| --------------------------------------------------- | ----------- | --------------------------------------------------------------- |
| An address not in the list, by the link or by extra | `#ask=`     | The address screen with the field filled; nothing until CONNECT |
| An address already in the list                      | `#connect=` | Checks it, opens its library; stores nothing                    |
| One `Address.intentOrigin` refuses                  | `#bad=`     | The address screen's refused band                               |
| Not in the list and over 80 characters              | `#long=`    | The same band, saying it is the length                          |
| No address (the plain launcher entry)               | none        | Launch as usual                                                 |

- **Refused** lands on the address screen with its band: the field empty, the
  mark on NEXT, and the band saying
  `THAT ADDRESS WAS REFUSED · NOTHING WAS SAVED`. Its hint,
  `http(s)://HOST · NO LOGIN · PORT 1–65535`, names every rule
  `Address.intentOrigin` refuses by and no other: the scheme, a host, no
  userinfo (LOGIN is a username, a password or both, before an `@`), and a port
  in range when one is given. A string that is not an address at all fails the
  first two. The row does not wrap, and on a TV its monospace is 0.6 em a glyph
  (Roboto Mono and Droid Sans Mono alike), so the hint is short enough to sit
  beside the band's first line there; a longer wording,
  `http:// OR https:// WITH A HOST, NO USERNAME, PORT 1–65535`, fits a desktop's
  narrower font and cuts the first line off on a TV. A new address over 80
  characters breaks none of those rules, so its band says what it did break
  instead: `OVER 80 CHARACTERS IS TOO LONG TO READ`.
- **New** is asked about first. Once CONNECT is pressed and it answers, it is
  added to the device's servers (it does not replace the one in use) and opens
  the pairing at that address: the six digits on a tailnet instance or on a
  friend's.
- **Answered** and already in the list opens that server's library: its pairing
  is already in the WebView's cookie jar.
- **Not answered** shows the not-answering screen for that address and keeps
  trying. A previously remembered address is left alone, but the not-answering
  screen does not give up the given one by itself, and the launcher's icon does
  not bring the library back: the activity is `singleTask`, so tapping the icon
  while the app is open hands a plain MAIN intent to `onNewIntent`, which
  carries no address and changes nothing, and the device stays on the
  not-answering screen retrying the mistyped address. **BACK** is the way back:
  the page takes no BACK of its own there, so `Back.kt` goes to the nearest
  earlier screen past the app's own pages, which is the library when the app was
  open on it, and otherwise asks for the second press that leaves the app
  ([BACK](#back)). The next launch, with no address given, probes the last used
  server and opens its library.

The check is the address screen's own: the web app manifest, through
`PairingBridge`. Both `#connect=` and CONNECT on `#ask=` reach the one success
branch that stores, and neither adds a second probe.

#### Only the current attempt is answered

A given address supersedes a probe already in flight, and that probe's answer is
dropped, success included, so a launch cannot be overtaken by the address it
replaced. A question supersedes an attempt the same way. A refusal stops the
not-answering screen's retry before showing the band, so the band is not
replaced five seconds later by the old address's failure, and a probe still in
flight when the refusal arrives cannot replace it either: only a _failure_ is
dropped, so a late success still remembers and opens the pairing. A new attempt
clears the band first, because it is a new question, whether typed on the
address screen or handed in at launch. The band's flag is cleared at all three
ways into that screen (`probe`, `show`, `connect`), so a visible band always
means the refusal is still the attempt in hand; hiding the screen alone does not
hide the flag.

The activity keeps the same rule for the one probe it makes itself, the
remembered address's on a cold start. That probe can take up to six seconds
(`Probe.kt`'s 3 s connect and 3 s read, longer when a `.ts.net` name stalls with
Tailscale down), and a second launch handed an address inside that window
reaches `onNewIntent` and loads the address screen at once. `Attempts.kt`
numbers the two paths: the probe takes an attempt before it starts, `takeGiven`
takes the next, and the probe's answer is acted on only if its attempt is still
the latest. So the address screen for the given address is replaced neither by
the library at the remembered address nor by the not-answering screen naming an
address nobody handed in.

### An address from outside is asked about

An address that arrives by a `tsundoku://connect` link or the `url` extra and
is not in the list is shown and asked about before it is remembered; one typed
in the app is not; the link stays `BROWSABLE`. An origin in the list passes the
bridge's guard ([below](#the-bridge-and-its-guard)) for every read and write,
so storing one is a grant of trust, and a tapped link must not be able to make
it.

**Why the list decides and the intent does not.** Nothing about an intent says
who sent it. The activity is exported, so any app can name it and any browser
can fire the link, and Android reports no sender for a plain `startActivity`.
A shortcut's `setPackage` is one any caller can set too, so it proves nothing.
And the `url` extra cannot be exempt as "the documented command": a browser's
`intent://connect#Intent;scheme=tsundoku;S.url=https://evil;end` delivers
exactly that extra to the same filter. What does differ is whether anything
would be stored: an address in the list stores nothing when it opens, and
every live shortcut's address is in the list, because a shortcut is only made
from it. The cost is that the documented `am start` for a new computer needs
one press of CONNECT at the TV. The six digits that follow already need
somebody there.

**The question** is the address screen and its band, with no new layout. The
band says
`THIS ADDRESS CAME FROM A LINK · NOTHING IS SAVED UNTIL YOU PRESS CONNECT`, the
field holds the address, the hint writes it out again whole on two lines (the
address alone on the first, `BACK LEAVES WITHOUT SAVING IT` on the second, the
same 19 px gap above the buttons at the 960 frame as under the address screen's
ordinary hint), because a field clips a long host and the end of a host is what
says whose it is. NEXT reads `CONNECT →`. 80 characters is the address screen's
own limit for a whole address, and over it a new address is refused rather than
shown cut, with the length's band.

- **CONNECT is the typed path.** It probes the field, and an answer is stored
  once in the same success branch a typed address uses. What is in the field
  is what gets connected to: it can be corrected first, and the hint's first
  line follows the field as it changes, by the remote's number keys (which type
  into the field wherever the mark is, as on the address screen) or by typing
  in it, so what CONNECT asks about is what the line shows. One function draws
  that line from the field (`drawAsked`), and `ask()`, the number keys and the
  field's `input` all call it; the band above is unchanged. An emptied field
  leaves the first line empty and the second where it was.
- **The mark starts on the second button, not on CONNECT.** A link is opened by
  a press, so the next stray OK must not be the answer. That button is the way
  out: the address screen as START leaves it, the field empty.
- **BACK** returns to the library of the server in use, and with no server it is
  the app's to take: the first press only toasts and this page stays, so the
  question goes back to what it was before CONNECT, with CHECKING gone, CONNECT
  live and the mark on it. Neither saves anything, a CONNECT already pressed
  included: opening the library is a `loadUrl`, so this document runs on until
  that navigation commits, and an answer landing in that time is dropped. It
  neither stores the address nor puts the not-answering screen over the
  library's load. A typed address checking on the address screen is dropped
  by BACK the same way ([BACK](#back)).
- **A question does not outlive its entry point.** `settle()` takes `#ask=` off the
  history entry the moment it is read, as it does `#connect=`, so a history step
  into that entry shows the first screen rather than the question again. Were it
  replayed anyway, the worst it does is show the question: nothing is stored
  without the press.
- **It supersedes what was in hand.** A typed probe still out, or a CONNECT
  already pressed for an address that has since left the screen, has its late
  answer dropped. So does leaving the question while CHECKING, by the way out
  or by BACK. The same link twice asks twice; a link with another address
  replaces the question.
- **`#connect=` cannot store either.** Should it ever carry an address not in
  the list, the page asks instead, so that holds on the page by itself and does
  not rest on the activity and the page agreeing about the list.
- **Nor can `#lost=`.** `MainActivity.onReceivedError` writes it for any
  main-frame load that failed, without asking the list, so a page the WebView
  shows can name an origin by opening a closed port of its own, and an external
  link (`target=_blank` opens in the same WebView) whose host is down does the
  same by accident. The not-answering screen's retry stores what answers, so
  only a server in the list reaches the not-answering screen; any other origin
  gets this question, with no probe and no `remember` until CONNECT, and its
  band still says the address came from a link, because the address screen has
  no other wording to give it. A server remembered just before its `/pair/tv`
  failed is already in the list (`remember` is synchronous and runs before the
  navigation), so that path still reaches the not-answering screen.
- **The 80 characters hold in the page, for every way to the question.**
  `#lost=` comes from `onReceivedError` and never meets `Given.door`, and a
  question fills the field past its `maxLength`, so `ask()` itself refuses an
  address over `MAX_ASKED` (the same value as `Given.MAX_ASKED`; `GivenTest`
  holds the two together) with the length's own band. `#ask=`, `#lost=` and a
  `#connect=` for an address not in the list all come through `ask()`. A server
  in the list does not: nothing is asked about it, so one over 80 characters
  still reaches the not-answering screen and opens. A refusal does not take back
  a CONNECT already pressed: as with any refusal, only a late failure is
  dropped, and a late answer still pairs the address CONNECT was pressed for.

The list records nothing about how an entry got there, so an origin stored by a
link before this rule existed cannot be told apart. MORE › SERVERS › FORGET is
the remedy for one nobody recognises.

### Origins

An address is compared by its **origin**, not its text. The address screen's
field keeps what was typed (a path, a query, userinfo, a differently cased host)
while `PairingBridge` answers with `Address.originOf`'s origin. Both sides of
the comparison go through `new URL(…).origin` (the page's `atOrigin`), so a
typed `https://zen.tailnet.ts.net:8443/library` and the bridge's
`https://zen.tailnet.ts.net:8443` are the same attempt and its success or
failure lands; comparing the raw strings would drop the answer and leave the
address screen on CHECKING with NEXT disabled.

What the app **stores** is `Address.originOf`'s origin, lower case in its scheme
and its host, as `intentOrigin`, Chromium's URL and the page's `location.origin`
all are. A host stored as typed (`http://Zen.local:42143`) would break
everything that compares: `BridgeGuard` would refuse the server's own pages
(they load at `http://zen.local:42143`), FORGET, RENAME, the probe and `named`
would do nothing from them, and `Servers.find` would miss it, so it would never
become the server in use. A scheme typed in capitals (`HTTP://…`, or `Http://…`
from a TV keyboard that capitalises the first letter) is read as a scheme twice
over, not given a second `http://`: the address screen's `origin()` tests it
without case (`/^https?:\/\//i`, the test `connect()` uses) before the probe and
`remember` see it, and `originOf` reads it without case after. A case-sensitive
test would turn `HTTP://Zen.local:42143` into `http://HTTP://Zen.local:42143`, a
host named `HTTP`, and the address screen would say NOTHING ANSWERS. The address
screen's CHECKING line and the not-answering screen's title strip the scheme
from what they print with the same case-blind regex, so a capitalised scheme
reads as its host on both.

Every place the APK compares an origin goes through `originOf` or agrees with
it: `BridgeGuard.allows` (the top-level URL through `originOf`; its scheme test
reads the scheme without case too, so `HTTP://…` is the same page as
`http://…`), `BridgeGuard.allowsMessage` (`ASSET_ORIGIN`, or `originOf` of a
known origin), `Servers.find`, `others`, `add`, `forget`, `move` and every
update (each cleans its argument through `originOf`), `FailedLoad` (fed by
`MainActivity.originOf(Uri)`, which lower-cases too, though Chromium's URL
already is), `PairingBridge.remember`, `probe` and `forgetOne`, and the
cookie's (`Forget.pairedCookie` reads only the scheme, lower-cased, and the
port; `CookieManager` matches hosts without case).
`BridgeGuard.refusesNavigation` and `refusesAssetRequest` read the asset host
without case too, and `carriesAssetToken` reads the launch's query token.

## Pairing

### On the computer: SETTINGS › 08 — DEVICES

The six digits pair a TV, a phone or a tablet, so they are the app's: **FOR THE
APP · SIX DIGITS**, **ONE DEVICE, ONCE**. A new code lives for 10 minutes,
pairs one device once, and **five wrong tries burn it**; NEW CODE (NEW CODES on
a friend's panel) makes another.

- **A friend's panel** (the WI-FI switch on; the digits only render with it on)
  opens on **THIS COMPUTER'S ADDRESS**, written as the app types it (the app
  takes its last number, a browser all of it). Under it, side by side: **FOR
  THE APP**, the digits first and larger (48 px, in two threes), and **FOR A
  BROWSER · THE PHONE'S CAMERA**, the QR (182 px) for a phone without the app,
  saying that typing the address in a browser opens the sign-in page instead.
  Each has its countdown, and NEW CODES makes both. On a phone's SETTINGS the
  two stack. The panel's other states (starting, Windows asking, no address,
  the address changed, used, expired, burned) are drawn in the same places
  (`src/routes/settings/+page.svelte`; [`WIFI.md`](WIFI.md)).
- **A tailnet instance** has no WI-FI row at all: the same six digits are the
  section's first row, **THE APP**, without the QR, and it writes out **THE
  WHOLE ADDRESS** the app types, the request's own origin, since a tailnet
  install has no last-number shortcut.

### The pairing screens

1. **The first screen**: what the app does, and the three steps. The first names
   the computer's SETTINGS › 08 — DEVICES and WI-FI ON for a friend's install,
   and says a Tailscale install has no switch to press: both truths, so neither
   install is sent to a section with no digits. The step's copy is kept short
   enough that the steps grid ends above START at 960×540 (a longer wording ran
   it to 413.75 against START's 400; `tv-app-pair.e2e.ts` checks the two boxes).
   START →.
2. **The address screen**: the address, written for the device: its own
   network's first three numbers and tsundoku's port (42143 unless the friend
   changed `PORT`), so only the last number is typed. On a TV the mark starts on
   NEXT, never on the field: a focused text field is what asks the WebView for
   the TV's number pad, and the pad opens over the bottom half of the screen,
   covering TYPE THE WHOLE ADDRESS (the one button a Tailscale user needs) with
   nothing on screen saying BACK would close it. The pad opens only when the
   mark is moved onto the field, which is the request to type. The number keys
   type into the field wherever the mark is, so a remote that has them never
   needs the pad; a remote without them reaches TYPE THE WHOLE ADDRESS in one
   press down, and the field is one press up. TYPE THE WHOLE ADDRESS takes
   `host:port` or a full `http://…` for Tailscale or another port; its hint says
   where the digits are, the computer's SETTINGS. NEXT probes it. An address
   handed in at launch that is in the list is probed the same way and skips this
   screen; one that is not stops here, filled in, until CONNECT is pressed. A
   pasted address with a path or a query pairs at its origin: the origin is what
   is probed, remembered and opened, never the whole string.
3. **The code screen**: the computer's own `/pair/tv`: six cells in two threes,
   the number keys type and ← erases, and PAIR → presses itself when the sixth
   arrives. A wrong code says how many tries are left. With a band, the band
   sits at 84 and is 56 high, so the section label moves from 108 to 164 and the
   cells to 204, the rhythm the not-answering screen keeps below its own band,
   and the buttons still end inside the frame (`tv-pair.e2e.ts` checks every
   band state's box ends above the label and the cells). An expired code is
   replaced on arrival: `/pair/tv` makes a fresh code when the only one has
   merely expired, and a burned one still needs the computer
   (`TvPairing.renewForTv`; [`WIFI.md`](WIFI.md), "A TV's code, typed with a
   remote").
4. **The not-answering screen**: nothing answered: what it tried, when, and that
   it keeps trying; then the likely reasons, the third worked out from the
   device's own address (on a phone, whether it is on mobile data). The second
   reason names both a friend's WI-FI switch and a tailnet install with no
   digits, so neither reads false. TRY AGAIN, or CHANGE THE ADDRESS. The reasons
   are at least 60 px high, not exactly: at 500 px wide the second wraps on a
   TV's font, and all three still end above TRY AGAIN.
5. **The paired page**: paired. OPEN THE LIBRARY → is the computer's `/`. On a
   first pairing it says nothing of other servers: with one server nothing
   changes.

The code screen and the paired page are the computer's route, so the code is
posted same-origin and the paired cookie is set exactly as `/pair/<code>` sets
it for a phone's browser (no CORS, no second way to be signed in). On a tailnet
instance the cookie signs the WebView in as a browser would: `hooks.server.ts`
accepts it in token mode on the instance's public host, so the device opens the
library instead of `/login` ([`SIGN-IN.md`](SIGN-IN.md)).

The computer lists the device as a DEVICES row because the app appends
`TsundokuTV/<version>` or `TsundokuApp/<version>` to the WebView's own user
agent ([In DEVICES](#in-devices)).

The bridge (`PairingBridge.kt`) is what the web page cannot do: the device's own
IPv4 (for the address screen's prefix and the not-answering screen's third
reason), a probe of a candidate, and `SharedPreferences` for the servers that
answered. It is registered for the whole WebView, so the paired web app reaches
it too (MORE › SERVERS), and every call that writes, probes or reads the list
asks first whether the page is the app's own or a known server's
([below](#the-bridge-and-its-guard)); the probe only fetches
`/manifest.webmanifest` at the address it is given.

### On a phone or tablet

The same pages, the same six digits, the same `/pair/tv` and the same cookie.
The pages say the phone or the tablet where they say the TV, and reflow:

- **Under 600 px, the phone's column**: content from the top, the one action
  that moves you on pinned at the bottom, which is the keyboard's top edge when
  it is open. TSUNDOKU alone in the header, and a short step (`PAIR · 1 OF 2`).
- **From 600 px, the TV's arrangement in flow**, at the tablet's 24 px margin:
  the three steps across, buttons side by side under what they act on, 36 px
  under the header in landscape and 48 in portrait.

Which app is asking is told, not measured: a TV is pinned at 960 CSS px and a
tablet is wider, so the width alone cannot say.

- **The app's own pages** (the first screen, the address screen, the
  not-answering screen with or without the other servers, RENAME, ADD A SERVER
  and the added screen) read the user agent before they paint (`TsundokuApp/`
  is a phone or a tablet, anything else the TV; the bridge's `form()` answers
  too late on the message transport) and set `data-form` and `data-device` on
  `<html>`. Every phone and tablet rule is
  under `html[data-form='mobile']`, so the TV's 960×540 frame is untouched.
- **The computer's `/pair/tv`** (the code screen, the paired page) reads the
  user agent (`appDevice`, `src/lib/settings/catalog.ts`): `TsundokuApp` is a
  phone or a tablet, as `pairedLabel` tells them apart, and anything else is the
  TV it was drawn for. `.mobile` carries the same two layouts.

The words come from the screen's short side, so a phone turned on its side is
still "this phone", laid out at the tablet's width.

What the phone does that the TV does not:

- **The address screen takes focus on arrival**, so the number keyboard opens at
  once; a phone's keyboard pushes the page up rather than covering the buttons.
  On a phone `http://` is dropped from the written prefix, so the field fits 360
  px at 130% text.
- **The keyboard comes up by itself.** Android's WebView raises no keyboard for
  focus a script gives on arrival, so a page that focuses a field asks the
  bridge's `keyboard()`, which focuses the WebView and calls `showSoftInput`
  (`Form.raisesKeyboard`; never on a TV). On the code screen the app does it
  itself once `/pair/tv` has hydrated (`CODE_FOCUS_JS`, which waits for
  SvelteKit's announcer), so the digits can be typed on any server, including
  one whose code screen was drawn for a TV alone: a 960 px frame squeezed into a
  phone, with a 1 px field no tap reaches.
- **The code screen's PAIR → stays dim until the sixth digit**, which presses
  it; the TV's is pressable with a short code and says SIX DIGITS. On a phone
  the field lies over the six cells, so a tap on any of them is a tap on it. NOT
  THAT CODE adds `· FIVE WRONG TRIES BURN IT` on a phone or tablet only.
- **The not-answering screen says when the phone is on mobile data**: the
  bridge's `network()` answers `home`, `data` or `none` (`Network.kt`), and
  reason 3 names the two ways out. It answers only the app's own page and a
  known server's, as the list and the address do: any other page reads an empty
  string.
- **A tablet's hardware keyboard** types digits wherever focus is, as a
  remote's number keys do, and Enter with nothing focused presses the screen's
  first button.
- **Light or dark** follows the phone's own setting before pairing (the
  flavour's day and night themes are what the WebView's `prefers-color-scheme`
  reads); once paired, the web app's theme rules.

The app's own pages ship no font, on either flavour, and use the device's system
faces; `/pair/tv` is the web app's and has Plex. Boxes are border-box, so a 44
px number cell is 44 with its rule. The code screen's cells are 47 px wide at
360: six equal cells in what is left of 360 after the 16 px margins, the six 6
px gaps and the 10 px between the threes (328 − 46 = 282, over six); they are
never under 44. The server screens (RENAME, ADD A SERVER, ADDED, and the
not-answering screen's other servers) take the column's rules as they are, the
other servers stacked under the reasons.

### The home address on a phone

A phone has a cellular interface, and its IPv4 is often a carrier's 10.x:
private, so a plain private-address test would offer it as the address screen's
prefix and send the phone looking for the computer on the carrier's network.
`Network.homeV4` skips cellular and tunnel interfaces by name (`rmnet`, `ccmni`,
`pdp`, `clat`, `wwan`, `tun`, `wg` and the rest) before the private-address
test, Wi-Fi first. A TV has nothing but `wlan` and `eth`, so it is unaffected.

### In DEVICES

`isTvApp` (`src/lib/settings/catalog.ts`) reads `TsundokuTV/` in the user
agent, and both the pairing and the settings sync (`/api/devices/sync`) use it
for the row: a TV is kept as `tv` in `devices.kind` (migration 59), not as an
Android desktop. The app is a flag beside the device's kind, never a kind of
its own: a phone in the app is still a phone, as its screen says. `deviceLabel`
writes the app and its version where a browser's name would be
(`Android phone · app 2026.11.05`, `Android TV · app …`), and the row's label
cell reads it back as `PHONE · APP`, `TABLET · APP` or `TV · APP`
(`deviceWord`, `isAppLabel`). No migration is needed: the label is the server's
own words. A TV row written by an older APK says `Android TV · Chrome` and `TV`
until the TV next checks in.

## Servers

The device keeps a list of the servers it has paired with, and switches
between them as Jellyfin's TV app does.

- **One server: nothing changes.** Launch, pairing and the not-answering screen
  are as with no list. The one addition is a **SERVERS** row at the end of MORE,
  drawn only where the app's bridge exists, so a computer and a browser never
  see it. It reads `1 · ADD ANOTHER`, or with two or more
  `3 · LIVING ROOM IN USE`. MORE's own rows stay the house's (64 px, 15 px
  mono), not a 56 px panel action: SERVERS is one more row in the sheet every
  device shares.
- **Launch opens the last used.** A server becomes the one in use when its
  library has loaded (`MainActivity.onPageFinished`, any page of it that is not
  sign-in, set-up or pairing). If it does not answer, the not-answering screen
  for it with the others offered; never another.
- **Names.** A server is named by itself: its hostname, upper case, as
  `/pair/tv` says it. The app reads it from the paired page's `data-paired-name`
  attribute once it has loaded, falling back to its first line
  (`✓ PAIRED WITH ZEN · …`) for a server older than that attribute
  (`Forget.pairedNameFrom`), and the library's layout also says it to the bridge
  on every load (`data.computer`, sent only to the app's user agent), so a
  device paired before the list existed is named too. The cost of reading it
  from the paired page: the added screen replaces it once it has drawn, so the
  paired page shows for a moment first. **RENAME** keeps the device's own name
  for it, on the device only; emptied, the server's name comes back; never named
  at all, the row shows its address.

### This phone's own library

The phone and tablet app has one library that is not a computer's: **LOCAL**,
the web edition's build ([`ANDROID-EDITION.md`](ANDROID-EDITION.md)) served
from the APK at `https://local.tsundoku.invalid` (`LocalSite.ORIGIN`), with its
own database in the app's storage. On screen it is **THIS PHONE** or
**THIS TABLET** (Portuguese ESTE CELULAR, ESTE TABLET), read from the screen's
short side (600 px or more is a tablet, so a phone on its side stays a phone),
until the device renames it. Built in c1195 ("Android edition L1: THIS PHONE
in SERVERS"); the TV flavour has none.

- **It is asked for.** `servers()` answers the computers only, as before;
  `servers('local')` answers LOCAL first, then the computers. The web app
  always asks with `local` (`src/lib/app/servers.ts`), and the app's own page
  too, so an older computer's pages, which ask without it, never meet an entry
  they cannot open or probe. An APK from before LOCAL refuses the extra
  argument (the JavaScript interface matches methods by their argument count
  and throws), so on that transport the client asks again without it.
- **Its entry** carries `local: true`, `series`, `bytes` and `free` beside
  the usual fields. `series` and `bytes` are what LOCAL last said it holds
  (`holds`, below), `-1` until it has said; `free` is the device's free space
  (`StatFs` on the app's files folder), read as the list is asked for. `shown`
  is the device's rename only: the page names an unrenamed LOCAL itself, in
  the page's language.
- **Its own store.** LOCAL is kept under its own prefs key, `local`
  (`tvName`, `opened`, `series` and `bytes`, tab-separated), never in
  `servers`, so an older APK installed over this one reads a list without it
  and opens exactly as it did. `add` and `move` refuse its origin; `opened`
  and `rename` take it as any entry.
- **What it holds.** The web edition's layout tells the app the size of its
  ALL shelf whenever it loads, with the storage the origin uses
  (`navigator.storage.estimate().usage`): `holds(origin, series, bytes)`
  (`src/lib/app/local-holds.ts`). It is guarded like every write, and the
  app keeps it only when the origin it names is LOCAL's.
- **In SERVERS** it is the first row, always. It is never probed: no
  CHECKING, no ANSWERS, just ✓ and IN USE while it is the library open. Its
  meta is `14 SERIES · 3.4 GB`, `NOTHING HERE YET` when empty, or
  `NOT OPENED YET` before it has said anything. A tap opens it, like any row.
  On a touch screen the panel's foot reads `TAP OPENS · HOLD FOR ITS OPTIONS`
  in place of the remote's keys.
- **MORE's row** counts it: alone, `1 · ADD A COMPUTER`; with computers,
  `2 · THIS PHONE IN USE` or `3 · ZEN IN USE`. The TV keeps `ADD ANOTHER`.
- **Its options** (a long press): WHERE (`ON THIS PHONE`), ITS NAME
  (`NOT RENAMED` or the rename), ITS OWN (what it holds), SPACE, and a line
  with the device's free space (`41 GB FREE ON THE PHONE`). The actions are
  OPEN →, RENAME (the app's own page, `#rename=<LOCAL>`, which says
  `01 — THIS PHONE'S OWN LIBRARY · ITS NAME`; emptied, it is THIS PHONE again)
  and FREE SPACE →, which opens ON THIS PHONE: what the app keeps of every
  computer's series, and where it is removed ([KEEP ON PHONE](#keep-on-phone)).
  There is no FORGET, and a line
  says why (`NO FORGET: THIS PHONE’S OWN LIBRARY IS ALWAYS HERE`), so its
  absence does not read as a missing button.
- **FORGET of the computer in use** goes to LOCAL, which always answers,
  before trying the other computers.
- **The not-answering screen** offers it between the band and MOST LIKELY:
  `READ ON THIS PHONE`, its name and what it holds (`14 SERIES`, or
  `NOTHING HERE YET · GET STARTED THERE`). With LOCAL there, the band no
  longer says nothing answers: it reads `○ ZEN DOESN'T ANSWER`. TRY AGAIN
  stays the main action, and the app never opens LOCAL by itself.
- **A new install opens it** (`Servers.launch`): its empty library is
  THIS PHONE's GET STARTED ([`ONBOARDING.md`](ONBOARDING.md), "This phone's
  own library"), whose PAIR → calls the bridge's `welcome`, the app's own
  first screen. With LOCAL in the list, `#welcome` says so: its title is
  `Read a computer’s library too`, its prose ends `This phone’s own library
stays as it is.`, and a line under START → reads `BACK · THIS PHONE’S
LIBRARY, NOTHING CHANGED`. BACK there opens LOCAL (the bridge's `open`,
  whichever library was in use), and BACK on the address screen START →
  opened goes to `#welcome` again. An APK list with no LOCAL (the TV) keeps
  `#welcome` as it was.
- **How the app serves it** (`LocalHost.kt`, mobile flavour only; the TV's
  `localLibrary()` is null): it answers every request to LOCAL's origin from
  the APK's `web/` assets, the service worker's included; it registers a
  `tsundokuNative` listener for that origin alone, main frame only, through
  which the page reaches the native engine and `NativeFetch`; and once a page
  has loaded it compares the page's build with the one the APK carries and,
  when they differ, unregisters the service worker and loads again once, so an
  app update never starts on the last version's pages. Its log tag is
  `TsundokuLocal`. The spike's separate launcher entry, `LocalActivity`, is
  gone: LOCAL opens in the one `MainActivity`, from SERVERS.

### What a novel plugin may reach

THIS PHONE runs LNReader plugins in a worker of the WebView with no way onto the
network but to ask ([`NOVELS.md`](NOVELS.md), "The browser host"), and what they
ask for goes through the app's own HTTP client (`NativeFetch`). That client
refuses no address for the app's other requests, since a repository or an OPDS
server the reader typed may be on their own network. A plugin chose its address,
so the page marks each of its requests with a header, `X-Tsundoku-Public`, which
the app drops before sending, and a marked request goes to the internet or
nowhere (`PublicAddress.kt`):

- **Before each hop**, its scheme, and its host when that is an address or a
  name that can only be local. Redirects are followed by hand, six at most, so
  every hop is checked before it is sent.
- **At the connection**, every address the name resolved to: OkHttp connects to
  the very list that was checked (its `Dns`), so a name can't answer one thing
  to the check and another to the connection. One private address among public
  ones refuses the name.
- **OkHttp never asks its `Dns` about a host it takes for an address, and that is
  any host of digits and dots**: `127.1` and `2130706433` are loopback to it. One
  that isn't four numbers is refused unread. Measured with OkHttp 5.3.2
  (`PublicAddressTest`).
- **The ranges** are `src/lib/server/public-ip.ts`'s, the rule the self-hosted
  server and the fetcher share. `InetAddress`'s own questions miss several,
  carrier-grade NAT (a tailnet) among them.
- **Its own client**: the plugins' cookies are theirs, and none of what the
  app's other requests were given. No proxy, since a proxy would be the one
  resolving the name. 30 s a request, and 32 MB an answer.

A chapter's pictures and a novel's cover are fetched by the server code
(`publicFetch`), not the plugin, and reach the client unmarked: their address is
checked in the page, a redirect's is not.

### On the remote

- **SERVERS** lists the one in use first (✓, IN USE in the accent), then the
  rest by when each was last opened, then `+ ADD A SERVER`. The mark lands on
  the first one not in use; with one server, on + ADD A SERVER. Each row is
  probed as the panel opens (CHECKING, then ● ANSWERS or ○ NO ANSWER), the
  answers landing as they come. OK opens that library at once (its pairing is
  its own cookie); on the one in use, OK closes the panel. The rows are ruled
  and the actions are 17 px mono.
- **MENU, or OK held,** on a row opens its options: ADDRESS, ITS NAME (NOT SAID
  YET until the server has said it), OPENED (TODAY, YESTERDAY, N DAYS AGO,
  NEVER), NOW, then OPEN →, RENAME and FORGET.
- **FORGET** is its own panel. The mark lands on KEEP IT; FORGET is ↓ then OK;
  for the first 0.6 s FORGET is disabled and KEEP IT ignores OK, so the tail of
  an OK held to open the options presses nothing. Forgetting the one in use
  opens the next that answers, else the next by when it was opened, whose
  not-answering screen offers the rest; forgetting the last returns to the first
  screen. FORGET disarms the moment it is pressed, so a second press (a double
  tap, a second OK) before the next server's page commits does nothing; and an
  answer that is not a list (the bridge's refusal, `""`) changes nothing and
  calls neither `open` nor `welcome`: only a real empty list is "the last one".
- **BACK** climbs: FORGET to the options (on FORGET), the options to the list
  (on that row), the list to MORE (on SERVERS), MORE closed. Opened from the
  bar's cell, the list has no MORE under it: BACK closes the panel and the mark
  is back on the cell, as focus goes back to what opened it.

### The bar's server cell

With two or more servers, the library's top bar says whose library this is:
`ON LIVING ROOM` after the wordmark. `ON` is in the second ink
(`tv_servers_on`: `ON`, `EM` in Portuguese), the name is the one the rows show
(`shown`: the device's RENAME, else the server's own, else its host), upper
case, in a cell at most 200 px wide with the design's 22 px of padding, so the
name has 124 px and a longer one ends in an ellipsis, with a hairline either
side.

- **When it is drawn.** `+page.svelte` reads the bridge's `servers` when the
  library mounts, again a tick later (the layout's own mount, which runs after
  the page's, has just told the app the server's name, so a server not named
  yet shows its name rather than its host), and again whenever MORE closes. No
  bridge, an APK with no `servers`, an answer that is not JSON, not a list, or a
  list with anything in it that is not a server (`origin` and `shown` strings,
  `inUse` a boolean), one server, or two of which none is in use: no cell, and
  the bar is as without it.
- **Which one is in use: the page's own server.** The bridge's `inUse` is the
  server with the newest OPENED, and the app writes OPENED only once a page has
  finished loading, so the library that mounts straight after a switch (SERVERS'
  OK, the not-answering screen's others, the added screen's OPEN →) reads a list
  whose `inUse` is still the server just left. The page knows better: `inUseOf`
  (`src/routes/servers-in-use.ts`) takes the entry whose origin is
  `location.origin` (the form the app stores, since the layout names it by
  `location.origin`), and falls back to the bridge's flag only when no entry is
  this page's. The cell, SERVERS' ✓ and IN USE, its arrival, OK on the one in
  use and FORGET all read it.
- **On a phone, the name alone.** Under 600 px the cell drops `ON`, is 14 px
  a side like MORE, and clips the name at 112 px: `THIS PHONE` or `ZEN`. From
  600 px (a tablet) it is `ON NAME` as on the TV; LOCAL unrenamed reads
  `ON THIS TABLET` (`NESTE TABLET` in Portuguese, hence its own pair of
  strings). With LOCAL, a phone paired with one computer has two libraries, so
  the cell shows in both.
- **Under 420 px, SELECT moves into MORE.** The narrow bar is the wordmark
  (123 px), the search cell (`/`), SELECT (80) and MORE (61); with the cell
  as well it needs 376 px before the search cell, more than a 360 or 412 px
  phone has. So while the cell is drawn, the bar hides SELECT and MORE's
  first row is SELECT (MoreSheet's `onselect`), which closes the sheet and
  starts selecting. Without the cell, or from 420 px, SELECT stays in the
  bar and the row is not drawn. The owner's choice, 2026-12-07, over a
  narrower cell or taking search out of the bar.
- **↑ reaches it.** From the library's start, ↑ lands on the cell. The wordmark
  is a link in this bar and stands over the shelf, so while the cell is drawn
  the wordmark carries `data-focus-skip`: it is not an arrow stop, and Tab and
  the pointer still reach it as the link home. With one server it is a stop as
  usual.
- **OK** opens MORE straight on SERVERS (`MoreSheet`'s `initial`), probing
  every row, the mark on the first one not in use, and the cell drawn pressed
  while the panel is up. BACK closes the panel onto the cell.
- **The list is read, not watched.** The bridge has no event, so a RENAME or
  FORGET made in the app shows in the cell the next time the library loads
  (RENAME is the app's own screen, so returning from it is such a load), or
  when MORE closes. FORGET from inside the panel that leaves one server takes
  the cell away as the panel closes, and the mark goes to MORE, the way that
  still leads to SERVERS.
- **The read awaits.** `readTvServers` asks through the page client
  (`src/lib/app/bridge.ts`, [the bridge](#the-bridge-and-its-guard)), which
  answers later on the message transport and null with no bridge or no answer
  in 10 s; `refreshTvServers` drops an answer to an older question, and the
  three call sites (the mount, the tick and `closeMore()`'s hand-back) wait for
  it. MORE › SERVERS draws the list MoreSheet read last at once, so the mark
  lands where it did, reads it again behind it, and drops an answer whose
  opening or view has gone; its FORGET awaits the answer before `open` or
  `welcome`.

### Adding and moving

- **ADD A SERVER** is the address screen for the new computer's address: the
  meta line names who is already here, and BACK returns to the library in use,
  nothing changed, a NEXT already checking included, whose late answer stores
  nothing ([BACK](#back)). An address already in the list is not paired again:
  the band says `ALREADY IN SERVERS AS STUDIO · OPENING` and its library opens
  a moment later (1.2 s), unless BACK comes first: BACK then returns to the
  library in use and the other never opens, so nothing changed holds here too.
  A new one that answers is added and its pairing opens; after its six digits
  the app shows the added screen in place of the computer's paired page, with
  OPEN → focused and RENAME.
- **The not-answering screen's CHANGE THE ADDRESS** on a server in the list
  opens the address screen for that entry
  (`01 — LIVING ROOM'S NEW ADDRESS`): the new address that answers takes the
  entry's place, keeping the device's name for it, then pairs. It takes the
  place when it answers, not once paired: the old address's cookie is no use to
  the new one either way, and the answer is the one thing the page sees before
  it leaves for `/pair/tv`. BACK there is the app's, and drops a new address
  still checking, so its late answer moves nothing, and an address in the list
  still waiting to open, so that server never opens ([BACK](#back)). A server
  back after not answering opens its library, not its pairing again.

### The store

`Servers.kt` is the list: one line per origin in the `pairing` prefs
(`servers`), with the server's name, the device's name, when its library last
opened and when it was added. Pure apart from its key-value store, so
`ServersTest` pins it.

- **Migration from one address.** A device with an `address` and no `servers`
  (an APK from before the list) is read as a list of one, opened now, so it
  opens exactly as before and is never asked to pair again: its cookie is the
  WebView's, and nothing touches it. `address` is kept in step with the last
  used on every write, so an older APK installed over this one still opens the
  same library.
- **One cookie name per server.** The jar keeps cookies per **host**, not per
  origin (port and scheme are not part of a cookie's scope), so each server
  names its paired cookie for its own port and scheme (`tsundoku_paired_42143`,
  `tsundoku_paired_s443`; `pairedCookie` in `src/lib/server/pairing.ts`), and
  two servers on one computer keep their own pairing. A jar holding the older
  shared name, `tsundoku_paired`, signs in by it on the first request to the
  server that set it, which moves it to that server's own name (`readPaired`);
  a server it is not paired with leaves it alone.
- **Every stored line is read through `Address.originOf`** (`Servers.decode`),
  so an entry written before a normalisation comes back normalised: one with
  its scheme's own port (`:443`, `:80`) or one typed with capitals. Two lines
  that then name one origin are one server, folded on read: the one opened last
  wins (then the one added last), as the list is ordered, and a server's name
  or the device's name that the winner lacks is taken from its twin, the way
  `move` carries the device's name across only onto an entry with none. The
  next write saves the folded list.
- **`remember()` adds**, never replaces, and never makes a server the one in
  use: an add left at the code screen does not take launch from the library the
  device was in.
- **FORGET** removes the entry and expires the cookies the WebView's jar sends
  that origin (`Forget.expiring`: each name written back with `Max-Age=0` at
  `/`, `Secure` on https), then flushes the jar, so adding it back pairs with
  six digits. The jar hands back every server's cookies on that host, so FORGET
  expires this origin's paired name, the old shared `tsundoku_paired`, and
  every cookie that is not a pairing, and never another origin's
  `tsundoku_paired_*` (`Forget.pairedCookie` names it as the server does; both
  read `android/app/src/test/resources/paired-cookies.tsv`). The computer still
  lists the device in SETTINGS › 08 — DEVICES until it is signed out there: the
  device may be off the network when it forgets.
- **Opening a server that fails** must not make it the one launch opens.
  `FailedLoad` marks a failed main-frame load, and that load's own finish
  consumes the mark, whatever came between, so it does not depend on the order
  WebView reports a failure in; the app's next `open` of that server ends a mark
  whose finish never came, so a server that comes back and opens is counted.
  `FailedLoad.finish` is `onPageFinished`'s decision: a failed `/pair/tv`
  consumes its mark, a loaded one is read for the paired page's name, and an
  unknown server is never a visit.

### The bridge and its guard

`PairingBridge.kt` is what every page the WebView loads reaches as
`window.TsundokuTV`. Its KDoc has every method in a table, and
`PairingBridge.Call` is that table in code: beside pairing's calls it has
`servers()` (JSON, the one in use first; `servers('local')` with LOCAL
first, [above](#this-phones-own-library)), `open`, `rename`, `named`,
`forgetServer` (whose second argument, `local`, asks for the list it answers
with LOCAL in it), `holds`, `move`, `addServer`, `renameServer` and
`welcome`; `form`,
which says the flavour, and the phone's `keyboard`, `network`, `surface` and
`edge`; the updater's `appUpdate`, `appCheck`, `appDownload` and
`appInstall` ([`UPDATES.md`](UPDATES.md)); and KEEP ON PHONE's `keep`,
`unkeep`, `keepState`, `keepList`, `keepControl`, `keepSettings`, `keepSet`
and `keepSweep` ([below](#keep-on-phone), [`OFFLINE.md`](OFFLINE.md), "Kept on
the phone"). Probes run four at a
time so a panel's rows answer as they land. Every page the WebView loads has
the bridge, which is how MORE reaches it; the list lives in the app, never in a
page. `PairingBridge.answer` is the one place a call is carried out, with the
trust decided by the way the call came in.

**The transport: one message listener.** On a WebView that reports
`WebViewFeature.WEB_MESSAGE_LISTENER`, `MainActivity.listen` registers one
listener with `WebViewCompat.addWebMessageListener`, named `TsundokuTV`, for
every origin (`setOf("*")`), before the first `loadUrl` (androidx: the object
is injected "for every navigation after this call", and "available
immediately when the page begins to load"). The rules are `"*"` and not the
list's origins because origin rules are fixed when a listener is added while
the list changes at runtime (pairing, FORGET, `move`): a server paired after
launch would get no bridge, and one forgotten would keep it until a restart.
So every frame gets the object, and **each message** is decided by
`BridgeMessages` from what the WebView says of its sender, the frame's
`sourceOrigin` (an origin: scheme, host and port, never a URL) and
`isMainFrame`:

- **A sub-frame is refused every method**, the open ones included, and
  answered nothing. A third-party frame inside a known server's page reaches
  nothing, whatever origin it claims; that is what a JavaScript interface could
  never tell apart.
- **A main frame** follows the table. A guarded call is trusted only when
  `BridgeGuard.allowsMessage` trusts the frame's origin: exactly
  `https://appassets.androidplatform.net` (the app's own page,
  [below](#the-apps-own-page)), LOCAL's origin on a phone or tablet, or the
  origin of a server in the list, through
  `Address.originOf` (another port, or the http/https twin, is not it).
  Refused, it does nothing and answers what a device that knows nothing would
  (`[]` for `servers`, `""` for the reads, `appUpdate` and `forgetServer`,
  nothing for a write).

A message is the JSON string `{"id": n, "method": "servers", "args": []}`; one
with an id is answered `{"id": n, "value": "…"}` (a string, or null) through
the sending frame's `JavaScriptReplyProxy`, and one without an id (a write, a
probe, a screen to open) is answered nothing. What the app says later goes to
the frame it concerns, through that frame's proxy, never by
`evaluateJavascript` into whatever page is on top: a probe's answer,
`{"kind": "probe", "origin", "ok"}`, to the frame that asked, and the
updater's changes, `{"kind": "update", "state"}`, to the frame that last read
`appUpdate`. `onPostMessage` runs on the UI thread; nothing the dispatch calls
blocks there (`Servers` commits its prefs synchronously, probes and the
updater run on their own executors).

**On the page**, `src/lib/app/bridge.ts` is the one client: every caller in
`src/` goes through its `call` (a promise of a string or null), `send` (no
answer) and `onPush`. Replies are matched by id, so two calls answered out of
order each land on their own caller, and one whose id nobody waits for is
dropped. A call nobody answers (a refusal to a frame, a navigation, a hung
bridge) is null after 10 s (`CALL_TIMEOUT_MS`): reads answer in milliseconds,
and a probe's answer is a push, so its 6 s is never waited for there. The
client speaks the old JavaScript interface too, answered at once and wrapped in
a promise, with `window.tsundokuProbe` and `window.tsundokuAppUpdate` installed
while it listens: a friend's TV can run an APK from before the transport
against a computer serving these pages, and the update band drawn from
`appUpdate` is what updates that APK. With no bridge (a browser) every call is
null at once. The app's own page ships in the APK and cannot import it, so it
carries a copy; `tests/app-bridge-stub.ts` drives both, which keeps them one
protocol.

**The fallback: the JavaScript interface.** A WebView without the feature (an
Android 6 box whose WebView was never updated; `minSdk` is 23) gets
`addJavascriptInterface(bridge, "TsundokuTV")` as before, and logs it
(`adb logcat -s TsundokuBridge`). There the guard reads the WebView's
top-level URL on the UI thread (waiting at most 2 s) and trusts the app's own
page (`https://appassets.androidplatform.net/pair/index.html`) or a page of a
server in the list, by its exact origin. A frame inside a known server's page
passes it ([Limits](#limits)). Probe answers and the updater's state are
evaluated into the top page only while that guard trusts it.

**Guarded on both** (the owner's decision on c549, 2026-11-05, option (a):
what the device knows is its user's): every write (`remember`, `forget`,
`forgetServer`, `move`, `rename`, `named`, `holds`), the probe, the screens that write
(`addServer`, `renameServer`), the reads (`servers`, `remembered`,
`tvAddress`, `prefix`, `network`), every `keep*` call, and the updater, `appUpdate` and
`appCheck` included: `appUpdate` refused answers `""`, which the page reads as
no updater, and `appCheck` refused does nothing, which also keeps an unknown
page from making the app ask the release host again and again
(`Updater.check` refuses only while a check is in flight). `forgetServer`
refused answers `""`, not `[]`, which MoreSheet would read as "the last one is
gone" and send the device to the first screen with every server still stored;
MoreSheet reads anything that is not a list as a refusal and changes nothing.

**Open to a main frame:** `form` and `defaultPort` (the user agent already
says which app this is, and the port is a constant), `surface`, `keyboard` and
`edge` (a colour, a keyboard, padding: nothing written), and `open` and
`welcome`: FORGET of the server in use calls one of them from the page of the
server it has just forgotten, which is no longer known, and neither goes
anywhere but a known server or the first screen.

### KEEP ON PHONE

The phone and tablet app keeps a computer's chapters as files
([`OFFLINE.md`](OFFLINE.md), "Kept on the phone", has the rules and the
screens). In the app:

- **The keeper.** `Keeper` (src/main) is what the bridge asks; the TV's
  `keeperOf` answers null, so on the TV every `keep*` call answers as
  refused. The phone's is `PhoneKeeper` (src/mobile): the queue
  (`KeepQueue`, pure and JVM-tested) saved as `filesDir/kept/keep.json`, the
  files under `filesDir/kept/<origin>/<series>/<item>/`, and the copying by
  OkHttp (`KeepCopier`, which asks the computer for `/api/keep/series/<id>`
  and `/api/keep/hidden`).
- **The calls.** `keep` (origin, series, ids as JSON or `all`) and
  `keepSweep` (origin or `""` for every computer, then `deep` or `""`) wait on
  the network, so they answer later: on the message transport the answer is
  sent with the message's id when it comes (`PairingBridge`'s `LATER`), and
  the page waits up to 30 s for them (`callWithin`); on the JavaScript
  interface the call waits on the page's thread, at most 20 s. `unkeep`
  (origin, series, ids, `read` or `all`; `"" "" all` is everything kept from a computer),
  `keepState` (one computer's series and the meter), `keepList` (every
  computer's, for ON THIS PHONE) and `keepSettings` read or write the queue at
  once; `keepControl` (pause, resume, retry, data, stop) and `keepSet` (limit,
  data) answer nothing.
- **The service.** `KeepService`, a foreground service of type `dataSync`,
  started from the app in front, stopped when the queue empties or Android 15's
  six hours run out (`onTimeout`). Two notification channels: `keep` (the
  ongoing one, PAUSE and OPEN) and `keep-done` (how it ended). Receivers:
  `KeepActions` (the notification's PAUSE and TRY AGAIN) and `KeepBoot` (after
  a restart, a notice that something waits; it never starts the service,
  which Android 15 forbids from `BOOT_COMPLETED`). `MainActivity.onResume`
  wakes the queue.
- **Permissions** (the mobile manifest only): `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_DATA_SYNC`, `POST_NOTIFICATIONS` (asked at a KEEP on
  Android 13 and later), `RECEIVE_BOOT_COMPLETED` and `ACCESS_NETWORK_STATE`
  (Wi-Fi or mobile data, for DATA).
- **The log tag** is `TsundokuKeep`: `adb logcat -s TsundokuKeep`.

### A download on THIS PHONE

THIS PHONE's own chapters go through the same keeper
([`OFFLINE.md`](OFFLINE.md), "Downloaded on this phone", has the rules and who
owns which fact). In the app:

- **The calls** are LOCAL's alone: on `tsundokuNative` (`LocalHost`), which
  LOCAL's origin and main frame have and no computer's page does. Each is answered
  off the main thread, `ERR …` when it can't be:

  | Call            | Takes                                                                            | Answers                                                                                                                                       |
  | --------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
  | `queue`         | `{order: [ids], add: [{id, path, head, body, info, bytes}]}`; `1` to ask Android | the queue as it stands: each item's state, tries and pages; `paused`, `waiting`, the meter; `unknown`, the ids it was never told how to fetch |
  | `queue-control` | `pause`, `resume`, `retry` or `ready`; ids                                       | the same                                                                                                                                      |
  | `files`         |                                                                                  | every whole chapter, `[{path, size, at}]`                                                                                                     |
  | `file-read`     | path, start, end                                                                 | those bytes, base64                                                                                                                           |
  | `file-remove`   | path                                                                             | `1` once there is no such file                                                                                                                |

- **Who does what.** `PhoneKeeper` keeps the queue and the files; `LocalCopier`
  fetches one chapter; `LocalFiles` is the one door to the folder, and refuses a
  path that isn't three plain names inside it; `LocalEngine` is the one way to
  the engine's process, for LOCAL's page and for a chapter fetched with no
  activity: it holds the connection for as long as the app's process lives, and the
  next call after that process ended makes another.
  `LocalHost`'s threads and its calls to the engine end with the activity
  (`OpenCalls`); the copy is on the keeper's own.
  In the engine's process (`EngineHere`), the engine is started by the first call
  on a thread of its own, never a caller's, so a caller that is interrupted stops
  waiting (`ERR nobody waits for this call`) and the start goes on for the rest. A
  start that failed (it answered an error, or threw: a full disk) is forgotten,
  and that call answers `ERR the engine did not start`, which LOCAL's page reads as
  an engine that is down; the next call starts it again (`StartOnce`). One that
  started is kept for the process's life. A call whose caller hung up (LOCAL's page
  closed, or the app's process ended) is interrupted (`HungUpWatch`, which asks
  every call being served every 250 ms), so it ends at its next step instead of
  running on for nobody: a wait or a sleep at once, a read of a site blocked on
  its socket only at OkHttp's two-minute limit. A chapter downloaded with no
  activity passes no `OpenCalls`, so its call is hung up only by the app's process
  ending. Before Android 9, where the engine is in the app's process, the page's
  call runs on `LocalHost`'s own thread, and the activity's end
  (`work.shutdownNow()`) interrupts it: the same rule, in one process. None of this
  has been compiled or run yet, its JVM tests included (they wait on the
  workstation's Gradle run), nor seen on a device or an emulator.
- **The engine's process ending midway** fails the chapter being copied as any
  failure of its source does: one try, and the next asks for the pages again. With
  the app closed, `KeepService` keeps both processes: Android ranks the engine's by
  the app's, which is bound to it.
- **Pages at a site's own address** go through `NativeFetch` marked as somebody
  else's choice: to the internet or nowhere ([What a plugin may
  reach](#what-a-novel-plugin-may-reach)).
- **On the disk before it is named.** Every finished file is synced to the disk
  before it is renamed into place, and its folder after: a chapter's `.cbz.part`
  once its ZIP is finished (`LocalCopier`), each file of a computer's item and its
  `item.json` last (`KeepCopier`), and the queue's `keep.json.tmp` (`PhoneKeeper`),
  so a power cut never leaves an empty file under a whole one's name. A `.cbz` of 0
  bytes is not listed as a chapter, and the next start deletes it (`LocalFiles`).
  Before this, a power cut on an emulator left two chapters at 0 bytes, listed as
  downloaded. The syncs and their JVM tests are written and not yet compiled or
  run (they wait on the workstation's Gradle run), and not seen on a device.
- **The permission for notifications** is asked at a first download too
  (`askToNotify`).
- **THIS PHONE's row in SERVERS** counts the files: the page says what its own
  storage holds, and the app adds them.

### Choosing a file

A page's file input gets the phone's own sheet: `onShowFileChooser`
(`MainActivity.chrome`) hands the press to `LocalLibrary.chooseFile` with what the input
asks for (`Picking`), and the phone answers through `FileChooser.kt`, on the activity's
result registry. The TV has no LocalLibrary, so its inputs do nothing, as before.

- **A paired computer's page gets it too.** It is the person who chooses the file, as in
  any browser, and OPEN A FILE there had the same dead button.
- **One file, several, or a folder, by the input's mode.** `MODE_OPEN` is one file
  (`OpenDocument`: OPEN A FILE); `MODE_OPEN_MULTIPLE`, an input with `multiple`, is several
  (`OpenMultipleDocuments`: on a phone both OPEN A FOLDER and OPEN FILES press
  `OpenFolder.svelte`'s `data-open-files`, since `wayHere` says `files` for a coarse
  pointer); and AOSP's hidden `MODE_OPEN_FOLDER` (2) is a folder (`OpenDocumentTree`).
  **Unchecked**: whether Chromium's WebView sends 2 for a `webkitdirectory` input; the app
  logs each input's mode (`a file input asks for mode n`), and any other mode is refused as
  before.
- **Of any type.** A provider has no type for `.tsundoku` or `.cbz`, and the page tells the
  files apart by what is inside, so the input's `accept` is not passed on (`*/*`).
- **Only Uris cross.** Nothing is copied into the app nor into memory: the WebView hands the
  page a `File` per Uri, which the page reads in slices (`web/mount.js`), as it does one.
- **A folder is walked, bounded** (`FolderWalk`, off the main thread, answered on it): its
  provider is asked each folder's children (`buildChildDocumentsUriUsingTree`, id, type and
  name), folders recursed into, each file handed back as `buildDocumentUriUsingTree(tree, id)`.
  At most 8 folders down and 5,000 files, and a name starting with `.` is passed by
  (`.thumbnails` alone can hold thousands); a folder its provider won't list is passed by
  and the rest walked. Any of that is logged (`a folder read in part: …`).
- **A folder's files have no relative path** (unchecked, by reading: a `File` the WebView
  makes from a Uri carries none). `openPickedFolder` (`src/lib/web/folder.ts`) names such a
  folder by a fixed name, `Folder` (`TREE_NAME`), and its files sit flat at its top
  (`relOf`, `web/mount.js`), so its series group as loose files do, and two files of one
  name in two subfolders collide ([`WEB-FOLDER.md`](WEB-FOLDER.md), "The mount"). Only a
  tablet with a mouse presses that input; a phone's OPEN A FOLDER picks files.
- **The input's callback is always answered**, with nothing when the sheet was closed (an
  empty list from the several sheet included), when a folder held no files, when no app
  opens one, and when a second press comes while one is up: a WebView's input is dead
  until it is. One input waits at a time, whichever of the three sheets it opened: the
  second press takes the sheet that is already there, of whichever kind.
- **A result nobody waits for is passed by**: Android can end the app behind its own sheet,
  and the page that asked went with it.

`FileChooserTest.kt` holds those rules, the three sheets' answers, the modes and the walk
over a stand-in provider (written in wave 65 and not compiled or run: no Gradle on the box
it was written on); the sheets are a person's to check ("A file of the reader's own", and
"Several files and a folder", below).

### Saving a file

SAVE THIS LIBRARY on THIS PHONE ([`LIBRARY-FILE.md`](LIBRARY-FILE.md), "Each
edition's way out") goes through `LibrarySave.kt`, because the app's WebView has
no download listener: a blob's link does nothing there, without a word. So does
every other file a page saves (`saveBlob`: SAVE A REPORT, HIGHLIGHTS' `.MD`, SAVE
CLIP's MP4, any `download` link), on THIS PHONE and on a paired computer's page. A `download` link
whose fetch fails stays on the page, the failure logged and said in the layout's band
(COULD NOT FETCH THE FILE), where a tab would open the address as a page: the WebView
would leave the page for the bare answer and save nothing ([`WEB-EDITION.md`](WEB-EDITION.md),
"Saving a file"). Six calls,
answered on one thread of their own in the order they come, by one saver, one
save at a time. **Who may call them**: LOCAL's page, on `tsundokuNative`
(its listener's origin rule is LOCAL's alone), and a paired computer's page, on
`tsundokuSave`, the door below; nobody else:

| Call         | Takes                             | Answers                                                                                           |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `save-about` |                                   | `{model, free}`: `Build.MODEL`, and the bytes free where the cache is                             |
| `save-begin` |                                   | `OK`, then the save's id on a line of its own                                                     |
| `save-piece` | id, its number from 0, the base64 | `OK`, `FULL`, `ERR …`                                                                             |
| `save-done`  | id, how many pieces there were    | `OK`, `ERR …`                                                                                     |
| `save-sheet` | id, the name                      | `SAVED`, a line with `downloads` or nothing, the name it got; `CLOSED`; `FULL`; `NOBODY`; `ERR …` |
| `save-drop`  | id                                | `OK`                                                                                              |

- The pieces make one file under the cache's `library-save/`. One missing, repeated
  or of another save ends it. The file goes after every ending, and whatever a
  killed app left goes when the activity starts.
- **`ACTION_CREATE_DOCUMENT`, not a share**: a share doesn't say whether anything
  was kept. It is registered from `LocalHost`, through the activity's
  `activityResultRegistry`, and nothing begins while the sheet is open.
- **The document may be a file that was there already.** A tap on one in the sheet,
  confirmed, hands back the earlier file, which may be somebody's only copy. So it is
  opened with `wt`: plain `w` doesn't truncate, and a shorter file over a longer one
  would keep the old one's end, which no tsundoku opens. A provider that refuses `wt`
  is a failure; it is not asked again without the `t`.
- **`SAVED` is said once the sizes agree**: the open file's own length (`fstat`)
  against the cache's. When that is missing (a provider that hands out a pipe) or
  says another size, the provider is asked once the file is closed, for up to three
  seconds (ten asks), and its word stands where it gives one: some providers' open
  files lag behind what was written, and a good copy was being called a failure
  and deleted. Another size from both is a failure; so is another size from `fstat`
  that the provider doesn't contradict. A size nobody gives, as a cloud's may be, is
  believed. **Left as it is**: a provider that still says the old size after the
  three seconds has its good copy deleted.
- **A copy that fails takes its document away again**, once it was opened: what was
  there is cut by then. When the provider won't, `FULL` and `ERR` have a line
  `left`, and the page says part of the file may be there. One that could not be
  opened is as it was, and stays unless it is empty.
- **An earlier file lost on the way is said.** The provider is asked the document's
  size before it is opened; when it says more than 0, a copy that then fails adds a
  line `gone` (after `left`, where both are said), and the screen's heading says THE
  EARLIER FILE IS GONE in place of NOTHING CHANGED, with THE LIBRARY IS AS IT WAS
  beside what is left of the file. A provider that gives no size is not accused. An
  older app sends no `gone`, and the page reads it as before. The page reads `left`
  and `gone` as lines in any order, on `FULL` and `ERR` only: `SAVED`'s lines are a
  place and a name, and a name may be either word.
- **If Android ended the app behind its own sheet**, nothing is saved, and at the
  return the document is taken away only when its size is known to be 0. With bytes
  in it, or no size given, it may be the earlier file the person chose, and stays.
- `downloads` is said for Android's own Downloads provider only. Another place may
  be a cloud's, and is not named.

#### The door for a computer's page

`tsundokuSave` is a second web message listener (`LocalHost.openSaveDoor`,
mobile only), added after LOCAL's and only where the WebView has
`WEB_MESSAGE_LISTENER`: without it there is no door, and the log's line for a
WebView with no listeners says so. Its origin rule is every origin (`"*"`),
because the paired computers change while the app runs and a rule is fixed when
the listener is added (the pairing bridge's reason, `BridgeMessages`). So the
guard is per message, `SaveDoor.lets` (pure, `SaveDoorTest.kt`):

- a **main frame** only: a sub-frame is answered nothing, as on LOCAL's listener;
- its origin **exactly** one of the paired computers' (`Servers.all()`, read at
  each message, never kept), compared as `Address.originOf` makes them: scheme,
  host and port, so a server's http twin or another port is another origin, and
  one forgotten is refused from its next message;
- **never LOCAL's origin**, which keeps `tsundokuNative`;
- one of **the six calls** above.

Anything else from a main frame is answered with the empty answer, which the page
reads as a failure (`phoneOut`) instead of waiting on it, and logged
(`a save call refused from <host>`). **What a known server's page can do with
it**, the rule a reviewer checks: write into the app's cache, one save at a time
(`SavePieces` refuses a second while the sheet is open, `ERR busy`); open
Android's own "save to" sheet, where only the person decides where anything goes
and nothing is written until they do; and read `Build.MODEL` and the bytes free
where the cache is (`save-about`). It reads nothing of the phone's files, and
nothing it writes outlives the save.

Once the door is in, the app adds `TsundokuSave/1` to its user agent, after its
own `TsundokuApp/<version>` (`SaveDoor.AGENT_WORD`), so a server offers SAVE to
this app and not to one without the door (`saverOf`'s `door`). `appVersion`
still reads the version, since it stops at the space. On the page the door's
client is `out.ts` (`saveDoorHere`: LOCAL's own calls first, else the door), the
same numbered `\u0001` protocol as `web/app-bridge.js`, as the self-hosted build
has no `web/boot.js`. Neither a pairing bridge nor a download listener carries
it: the bridge is the TV's too, which has no saver, times every call out at 10 s
while the sheet waits on a person, and speaks JSON, where a piece is a megabyte
of base64; and a listener would need a URL to fetch, where SAVE THIS LIBRARY's
file is a streamed `POST` and every other save ends in a `blob:` URL only the
page can read. None of this was compiled or run in wave 65 (no Gradle on the box
it was written on); `SaveDoorTest.kt` waits on the workstation, and the device
steps are under "Saving the library" (15 on).

### A site's browser check

Some sites answer a stranger with a Cloudflare check. A computer's engine passes
it through FlareSolverr; THIS PHONE opens it in a WebView of its own, as Mihon
does ([`BROWSE.md`](BROWSE.md), "A site's check", has what the screens say).

- **What is a check**: a 403 or 503 whose `Server` is Cloudflare's, the desktop
  engine's rule. `CloudflareInterceptor` (the app's own, under `src/mobile`, in
  place of the engine's, which passes every request through) sees it, has it
  passed, and sends the request once more. A check after that is the site's
  answer.
- **Two halves.** The engine, its requests and their cookies are in the engine's
  process; the activity and the page are in the app's. Who waits for whom
  (`Checks`, in `SourceChecks`) is the engine's half, and ends with the cookies it
  speaks for. `CheckDesk` is the app's: it opens the page, and says how it ended and
  what cookies the site left. The engine keeps those before anybody who waited is
  told, and a download hears that a person was missed before its call is answered.
- **First out of sight.** The page is put under the app's own, which covers it,
  for 12 s: most checks pass by themselves. With the app put away it is nowhere at
  all, at a phone's size.
- **Then a person is asked**: the page comes over the app, with nothing of the
  app's round it. It goes by itself once the site lets it in, BACK gives up, and
  after five minutes it goes anyway. Turning the phone or putting the app away
  leaves it there; the activity ending ends it, and so does the engine's process
  ending, or a person would pass it for nobody.
- **One a host.** The other requests that meet the check wait for it and use what
  it earned (`Checks`). A call has two minutes, a check included; when it runs out
  its source says so, the page stays, and the next try finds the site open. For
  10 s after somebody gave up, the rest of the same page's requests are told no
  without a page of their own, and so is a TRY AGAIN pressed that soon.
- **A download never opens the page over another app.** Its source's chapters wait,
  with no try spent, until the app is in front (`KeepQueue.needsCheck`); then one
  of them asks. Given up with BACK, they wait for the next time the app is opened,
  or for RESUME. DOWNLOADS shows them as QUEUED: it has no words for this wait.
- **The name.** A clearance holds only for the User-Agent that earned it. The
  server names a desktop browser with each call to the engine, and the app takes
  that out (`LocalEngine.withoutUserAgent`), so a source with no name of its own
  goes out by the WebView's. The check's page is opened under the name the refused
  request had, and the retry goes out under it.
- **The cookies** go to the engine's client for the host that set them
  (`SiteCheck.cookies`): a domain is believed only when the host is under it and it
  is no public suffix. A WebView that gives names and values alone has them kept
  for the one host. `NativeFetch`, which fetches for the server and for novel
  plugins, gets none. The engine's cookies are in memory, so a check is passed
  again once the engine's process has ended. No cookie of tsundoku's own goes with
  them (`Passage.passed`).
- **Pictures** of a host that let the WebView in go through the source's own
  client (`NetworkHelper.hasSolvedClearance`, the app's own too), or they would be
  asked for without the clearance.

**What that page may not have.** It is a stranger's, run inside the app
(`checkWebView`, the one place such a WebView is made):

- No bridge: neither `TsundokuTV` nor `tsundokuNative` is added to it
  (`CheckWebViewTest`), and the made-up check page finds neither.
- No files, content addresses, new windows, permissions, downloads or dialogs, and
  no third-party cookies.
- **Not the pairing cookies.** Where the WebView has profiles (`MULTI_PROFILE`), the
  page is in one of its own, with its own cookies and service workers. An older
  WebView has one cookie jar for the whole app, the computers' sign-ins included,
  and there `CheckRules` keeps the page away from them. They apply in both.
- **`CheckRules`**: not a computer the app is paired with, by host; not this phone,
  its network or a tailnet, by address or by what a name resolves to
  (`PublicAddress`); not LOCAL or the app's own page. Asked of every navigation,
  redirect and page start, and of every request the page or a frame of it makes.
- **LOCAL can't be framed by it**: its pages say `X-Frame-Options: SAMEORIGIN`,
  from the APK (`LocalSite`) and from its own server (`web/worker.js`).
- **No service worker of its own** in a shared profile: its requests are asked of
  nobody. `LocalHost` refuses a script to register from any host but LOCAL and the
  paired computers.

What it can still do, as any page in any browser can: have a picture of its own
redirected to an address on the reader's network, since a WebView does not ask
the app about a sub-request's redirects, and open a WebSocket there. It can't read
the first's answer, and in a shared profile neither carries the pairing cookie,
which is `SameSite=Lax`.

**A WebView an extension makes itself is the system's class**, made by the
extension, and the app can put no rule on it. It is in the engine's process, whose
WebView has a folder and a cookie jar of its own, so the computers' sign-ins are
not in it, and `CookieManager` there has none either. Two things that does not
change, said in full in [`ANDROID-EDITION.md`](ANDROID-EDITION.md), "Trust":

- An extension's code can still open the app's files, the file with the WebView's
  cookies among them.
- On Android 8 and 8.1 the engine runs in the app's process, and an extension's
  WebView shares the app's cookie jar.

The log tag is `TsundokuCheck`, in both processes: each check, how it ended, which cookies were taken
and for which host, what the page was refused; never a cookie's value.

### The app's own page

The pairing page is served by `WebViewAssetLoader` at
`https://appassets.androidplatform.net/pair/index.html`, an https origin
(`BridgeGuard.ASSET_ORIGIN`) that the message listener's per-message rule
trusts, where a `file://` page's `sourceOrigin` is the opaque `"null"`
(androidx: "when the frame is file: or content: origin, the value of
sourceOrigin is a string "null""). `allowFileAccess` is off, since nothing
loads a `file://` page. `BridgeGuard.ASSET`, `Back.kt` and the client's
failed-load and visit checks recognise the page by that https URL and nothing
else.

The page speaks to the bridge through a copy of the page client
([above](#the-bridge-and-its-guard)), both shapes, since the fallback WebView
loads it too. Its head script reads the form from the **user agent**
(`TsundokuApp/` on a phone or tablet, else the TV; `Form.kt`'s table), never
from the bridge, whose answer arrives after the first paint on the transport.
`DEFAULT_PORT` is the constant 42143. Every value the screens draw from (the
list, the device's address, its prefix and its network) is read and awaited
before the first screen draws, and again on each hash change (a second launch
on the open page), so no screen paints an empty prefix or the first screen
before a `#lost=`; `#welcome` is hidden in the markup until then, and the page
marks `<html data-routed>` once a screen is up. `remember`, `move` and
`rename` are awaited before the page leaves for `/pair/tv` or redraws ADDED.

Because the page is an ordinary https URL, a server's page could try to load it
with a fragment that acts (`#connect=…`). The client closes every way in:

- **Interception.** `MainActivity`'s WebView client intercepts that whole host
  in `shouldInterceptRequest` (API 21 and up) and answers a path the loader does
  not hold with 404, so a real network answer at the host is never trusted. It
  serves the host only to the **main frame's GET of the URL the app itself
  loaded**: that URL carries a random `?t=…` token made once per activity
  (`MainActivity.loadAsset`; `BridgeGuard.refusesAssetRequest` and
  `carriesAssetToken`), and a page can write the asset URL but cannot know the
  token. A POST (which `shouldOverrideUrlLoading` never sees: "This method is
  not called for POST requests"), a 302 on a WebView whose APK does not report
  redirects (androidx's `SHOULD_OVERRIDE_WITH_REDIRECTS` is a WebView-APK
  feature, not an API level), a meta refresh, a form submit that keeps its
  action's fragment (`ASSET#connect=…`), or a link on an Android 6 box all
  arrive without the token and are a 404, with no script run. A sub-frame's
  request for the host is a 404 too. A reload reloads the document's own URL,
  token included, so the first screen still reloads.
- **Navigation.** The client also refuses the navigations into that host it is
  shown, in **both** `shouldOverrideUrlLoading` overloads: the
  `WebResourceRequest` one, added in API 24, and the deprecated `String` one,
  which is the only one API 23 calls (`minSdk = 23`).
  `BridgeGuard.refusesNavigation` is the rule both ask. The app's own `loadUrl`
  never reaches `shouldOverrideUrlLoading`, and the page's own hash changes are
  same-document, so the screens' navigation is unaffected.
- **A URL `java.net.URI` cannot parse.** `java.net.URI` throws on a `|` or `{`
  in the query or a `|` in the fragment, and a URL with no host would pass every
  guard and be sent to the network. `BridgeGuard.hostOf` reads the authority as
  a browser does and never throws, so
  `ASSET?x=|` is the asset host and refused. That a WebView hands such a URL to
  `shouldInterceptRequest` and `shouldOverrideUrlLoading` with the `|`
  unescaped is read from the URL standard (its query and fragment
  percent-encode sets do not hold `|`) and from Node's `URL`, which keeps it.
  It trims the ends as the standard does, of every C0 control and space
  (U+0000 to U+0020), so `\u0001` before `ASSET` is still the asset host and
  refused (Kotlin's `trim()` alone left U+0001 in place, the scheme was no
  scheme, and the guard let it through); and it still trims what `trim()` did
  (a no-break space, U+3000), which the standard keeps, because the guard fails
  closed and such a URL was refused before. A WebView hands Chromium's
  canonical spec, which has no such character at either end, so neither is
  reachable from a page today; both are on the side that refuses.
- **A history step** is the one way in that carries the token: any page the
  WebView shows can call `history.go(-n)` into an entry the app itself loaded,
  and no navigation callback is documented to see it, so the entry is served
  with its own token and whatever fragment it still has. `routeHash` runs on
  every load, so an old `#connect=X` would probe X again and, if X answered and
  was not in the list, store it and pair; an old `#lost=X` would reopen the
  not-answering screen, whose retry would do the same once X answered. So the
  page takes those entry points once: the moment `routeHash` acts on `#connect=`,
  `#lost=`, `#ask=` or `#long=`, it drops the fragment from its own entry with
  `history.replaceState`, keeping the path and the `?t=` query (the token,
  without which the page is a 404). The entry loaded again is the first screen,
  as any load with no fragment is. `#ask=` and `#long=` are dropped too so that
  a second launch can draw their band again. `#added=`, `#rename=`, `#bad=` and
  `#add` are left as they are: each draws a screen and writes nothing until
  somebody acts. `Back.kt`'s `goBackOrForward` never lands on an asset entry
  (`Back.passedOver`), so BACK is unaffected; and a second launch with the same
  address (a hash change on the same document) changes the fragment from none to
  `#connect=X` and is taken again, where setting the same fragment would fire no
  `hashchange`.
  The code screen's `← THE ADDRESS` (`src/routes/pair/tv/+page.svelte`) is
  `history.back()`, a load of this entry, so after a given address
  (`#connect=`) or the not-answering screen (`#lost=`), as after any entry
  with no fragment, it lands on the first screen, not the screen it left;
  only ADD A SERVER's `#add` comes back to the address screen. That holds
  while the WebView's back-forward cache stays off, as it is (the app never
  calls `setBackForwardCacheEnabled`): restored from that cache, the page
  would come back as it was left, a retry still running, so turning it on
  needs `stopRetry` on `pagehide` or the page checked again on `pageshow`.

### Launcher shortcuts

One dynamic launcher shortcut per server, up to four (or the launcher's own
maximum, if lower), the last used first (`Shortcuts.kt`). Each fires the link,
`tsundoku://connect?url=<the origin, encoded>`, so a shortcut takes the path the
`am start` above takes: its address is in the list, so the server's library if
it answers, the not-answering screen for it if not, and no question. A shortcut
left pinned on a launcher after its server was forgotten is not in the list, so
it asks, as any other address from outside does. They are rebuilt whenever the
list changes and at every launch, and labelled as the row is, cut to 25
characters.

Dynamic rather than a static `res/xml/shortcuts.xml`: a static shortcut is fixed
when the APK is built and cannot carry the address the device paired with,
which is the only thing it is for. `ShortcutManagerCompat` is androidx.core,
already a dependency. Whether an Android TV home screen shows app shortcuts at
all is the launcher's choice.

## The remote's keys

The page's focus layer ([`FOCUS.md`](FOCUS.md), [`TV.md`](TV.md)) reads DOM
keys, so the app's job is to deliver them. `Keys.kt` is the whole mapping, and
`KeysTest` pins it; only the TV flavour takes MENU and the media keys
(`Form.takesRemoteKeys`).

| Key           | Where it goes                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-pad, OK     | The WebView itself: arrows and Enter, the page's own keys.                                                                                                                                     |
| BACK          | The app ([BACK](#back)).                                                                                                                                                                       |
| MENU          | Taken before the WebView: a synthetic `ContextMenu` keydown and keyup at `document.activeElement ?? document.body`, bubbling.                                                                  |
| ▶❚❚ ⏩ ⏪ ⏭ ⏮ | The same, as `MediaPlayPause`, `MediaFastForward`, `MediaRewind`, `MediaTrackNext`, `MediaTrackPrevious`, `MediaPlay`, `MediaPause`. The WebView would take them as media transport otherwise. |
| Number keys   | Type into the address on the address screen wherever the mark is, and into the six digits' field on the code screen. ← erases.                                                                 |
| MIC           | The TV's own voice search sits outside the app; nothing here forwards it.                                                                                                                      |

A remote without number keys uses the TV's on-screen keyboard: the address
screen opens it when the mark moves onto the field, never on arrival, and BACK
closes it. On a TV the app never calls `showSoftInput`.

## BACK

BACK goes through `OnBackPressedDispatcher`, never the deprecated override (not
an option at `targetSdk` 36). `window.tsundokuBack()` is asked (a sheet, a
climb); `true` means the page took it. Then `Back.kt`: the library is home, and
elsewhere `Back.steps` goes back to
the nearest earlier screen worth returning to, past sign-in, pairing, set-up
and the app's own first screens. A plain `canGoBack()`/`goBack()` would never
leave: the history can hold the sign-in page, and going back to it sends a
signed-in visitor to the library again, so BACK on the library would go round
in a circle; and the library's shelf tabs each leave a history entry, so BACK
would walk back through every shelf opened.

**On the pair page's address screen, BACK first drops an attempt still out**: a
NEXT or CONNECT already pressed whose answer has not come, or an address in the
list whose `ALREADY IN SERVERS AS … · OPENING` band is still up, its 1.2 s not
yet over. Whatever BACK then does there (the toast with no server, the library
from ADD A SERVER or the question, the history step from CHANGE THE ADDRESS,
the first screen again from THIS PHONE's PAIR →), no late answer stores the
address, moves an entry, leaves for its pairing or brings up the not-answering
screen, and the server in the list never opens. Where the page stays, the
address screen is back as it was before the press: CHECKING or that band gone,
NEXT live, what was typed still in the field, and the mark on NEXT if pressing
it had dropped the mark (one the user moved stays put). It is dropped first
because no BACK there ends the page at once: with no server the first BACK only
toasts, so the page stays up, and anywhere else the library's `loadUrl` or the
history step leaves it running until that navigation commits, which a slow
answer can beat. The next press is a new attempt, so an answer dropped a moment
before it cannot swallow that press's own: the page's 2 s window for a repeated
answer (`seen`) is cleared for the address at every press, not at the drop,
which the dropped answer would only fill again when it lands. The band's wait
also ends at a new press of NEXT, at TYPE THE WHOLE ADDRESS (which empties the
field it was about) and at a second launch; and NEXT on an address in the list
drops an attempt still out as BACK does, since that press is the new one.

### The second press before leaving

On the library, or with no earlier screen (including a step
`canGoBackOrForward` refuses), BACK takes two presses to leave, on the TV and on
a phone or tablet alike. Both ways out go through `LeaveWindow`, which has one
rule: the press that would leave says so (the toast `PRESS BACK AGAIN TO LEAVE`,
or `APERTE VOLTAR DE NOVO PARA SAIR` when the device's language is Brazilian
Portuguese), and a second BACK within **2 s**, Android's short toast, leaves.

- **A press delivered twice is one press.** A second BACK within **400 ms** of
  the first is not a press at all, and neither is one whose key repeated while
  held. An IR remote repeats its frame about every 108 ms, so a doubled delivery
  sits under about 220 ms, and a person who has just read the toast is far
  slower than 400. A deliberate quick double tap just costs a third press; that
  is the cheaper mistake. `LeaveWindowTest` pins both numbers.
- **The window is ended by** another key (`dispatchKeyEvent`, which sees every
  key before the WebView), a page change (`doUpdateVisitedHistory`, which
  SvelteKit's client navigation reaches and `onPageFinished` never sees; a page
  writing back its own URL is not a change), the page taking BACK (a sheet
  closed), and a BACK that took a history step. Whichever ends it takes the
  toast down too.
- **A held BACK must not leave.** Android delivers one back event for a held
  key, on key up, so the only place to see the repeat is `dispatchKeyEvent`'s
  `repeatCount`. On Android 16, at `targetSdk` 36, that path closes by default,
  which is why the manifest sets `android:enableOnBackInvokedCallback="false"`:
  BACK keeps arriving as a key there too, and the app has no predictive-back
  animation to lose, its callback being always registered. A phone's gesture
  has no key at all, so it is never held.
- **The answer is asynchronous.** `evaluateJavascript` runs after the press;
  the time is taken at the press, an end that came in after it still counts
  against it, and an answer that lands once the activity is finishing or
  destroyed does nothing. A press the page took never opens the window.
- **`Log.i` under the tag `TsundokuBack`** writes one line for every BACK that
  reaches the way out, saying what it decided and why:
  `leave: TOAST steps=1 canGoBack=false current=<host>/help shown=<host>/help index=2 size=3 held=false`.
  `current` is the history's idea of the page and `shown` the WebView's.
  Neither carries a query, a fragment, userinfo or a `/pair/<code>` path
  (`Back.forLog`): a pair token and a `#connect=` must not reach the log.

The second press exists because BACK from MORE › HELP's list has been seen to
leave the app on a TV, although by `Back.steps` `/help` is one step from the
library. The cause is not known; the toast and the log are the guard and the
way to find it ([Device checks](#device-checks)).

## The WebView's settings

- **`FLAG_KEEP_SCREEN_ON`** while the activity is resumed, cleared on pause.
  Over plain http the page has no wake lock ([`WIFI.md`](WIFI.md)).
- **Cookies persist**: `CookieManager.flush()` on pause, so the paired cookie
  survives the app being killed.
- **The scale (TV)**: the TV layout is drawn on a 960 CSS-px frame, so
  `useWideViewPort=false` and `WebView.setInitialScale` pin the page to 960
  whatever the panel reports. The percent is in **physical pixels**, not dp
  (Chromium hands Blink `percent / dipScale / 100`,
  `android_webview/browser/aw_settings.cc`), so it is the panel's pixel width
  over 960: 133% on 1280×720, 200% on 1920×1080, 400% on 4K, at any density.
  `Scale.kt` is the pure part; `ScaleTest` pins it. A phone keeps the page's own
  `width=device-width`.
- **Text size (phone)**: `textZoom` follows Android's font size, up to 130%
  (`Form.textZoom`). A bigger font is the reader's own choice; the cap is there
  because the web app's 60 px bars and clamped tile titles are fixed and clip
  past it. A smaller font is honoured as it is; an unknown scale is 100. The
  app's pairing screens are drawn to grow (every height is a min-height), and
  the web app's own screens at 130% are checked by `tests/text-zoom.e2e.ts`
  ([`SERIES.md`](SERIES.md), "At a larger text size"). On a TV it is 100%,
  whatever the TV says.
- **Video**: `mediaPlaybackRequiresUserGesture = false` starts playback
  without an OK press, and a page's ask for a fullscreen element is handed
  straight back rather than the WebView swapping itself for a black picture
  ("A fullscreen picture", below).
- **Cleartext**: `network_security_config.xml` allows plain http (a home
  address has no certificate) and still checks the system's anchors for an
  https tailnet name.
- **Fullscreen and immersive**: the system UI is hidden, and the theme has no
  action bar, so the page is the screen.
- **Zoom off** on both flavours: `setSupportZoom(false)`, and the page's
  viewport pinned to scale 1 ("Zoom is off", above).

## On a phone: the camera band and the keyboard

The app targets SDK 36, so on Android 15 and later it is drawn edge to edge
whatever it asks, and its system bars are hidden besides. Two things follow,
and neither is the page's to fix:

- **The page would start under the camera.** The web app does not read
  `env(safe-area-inset-top)` for its own layout: an installed PWA has Chrome
  keep it out of the cutout. A WebView reports the insets only on newer versions
  anyway.
- **The keyboard would cover the button pinned to its top edge.** Edge to edge,
  `adjustResize` stops shrinking the window for the keyboard (it still does on
  Android 14 and older).

So the activity pads the WebView itself, by what `Insets.padding` returns from
`WindowInsetsCompat`: the cutout on whichever side it is (the top in portrait,
a side when the phone turns), the keyboard at the bottom while it is open, and
the home gesture's strip while it is closed (`mandatorySystemGestures`, 16 px
above the gesture bar in the layout). This padding is the app's, not drawn
inside the page: the app knows the real cutout, the page does not. The padding
takes **the page's own colour**, so the band reads as the page's edge, dark or
light:

- the activity reads it when any page finishes loading (`SURFACE_JS`), the
  computed background drawn through a 1×1 canvas, since the light theme's paper
  computes as `oklch()`;
- the web app's layout says it again on every theme change
  (`src/lib/app/surface.ts`, watching `data-theme`), and the app's own pairing
  page on a light or dark switch;
- `PairingBridge.surface` takes only a solid `rgb()` or hex
  (`Insets.parseColor`); anything else leaves the band as it was.

Before any page has drawn, the band is the theme's: graphite, or the paper
`#f5f4ef` the web app's `theme-color` says when the phone is set to light.

### Drawn under the camera: the reader

A page can ask to run under the camera: the bridge's `edge(true)` drops the
cutout and gesture padding until the page says `edge(false)`, and every new
document starts padded again. Whether padded or not, the page is told the
band's and the gesture strip's sizes as `--app-inset-top`, `-right`, `-bottom`
and `-left` (CSS px, `Insets.css`), since a WebView reports
`env(safe-area-inset-*)` only on newer versions. `SHORT_EDGES` lets the app into
the cutout on Android 14 and older too, where a fullscreen window is otherwise
kept out of it.

The reader's manga and manhwa pages use it:

- **The pages run under the camera**, edge to edge, while the bars are down.
- **The top bar stays where it is**, below the band, its background extended up
  through the band (`padding-top: var(--app-inset-top)`), so the page never
  shows above it while the bars are up.
- **The bottom bar hugs the display's edge**, with no inset.

The image reader asks with `drawUnderCamera()` (`src/lib/app/surface.ts`) on
mount and gives the band back on leaving;
`src/routes/read/[entry]/Chrome.svelte`'s top bar is
`64px + var(--app-inset-top)` tall with the band as its top padding. In a
browser the variable is unset and both bars are 64 px and flush.

### A fullscreen picture

The page never asks this app for a fullscreen element. The readers' FULL
SCREEN is offered only where a browser's frame is around the page
(`fullscreenOffered`, `src/lib/reader/fullscreen.svelte.ts`): this app's
system UI is hidden and the page fills the window, so there is no frame to
take away, and the cell is not drawn here.

The player's FULL is drawn here, because in portrait it has something to take
away besides a frame: the controls and UP NEXT under the picture. In the app it
is the page's own (`appFull` in `VideoPlayer.svelte`): the player lays itself
out as it does turned, the picture filling the window, and BACK takes it down
before it leaves the player ([`ANIME.md`](ANIME.md), "Portrait"). From
2026.11.22 to 2026.11.23 FULL was not drawn in the app at all, which left no
way to watch upright with the picture alone.

Anything that asks anyway is handed straight back
(`MainActivity.chrome`: `callback.onCustomViewHidden()`), rather than the
WebView hiding itself and showing the element as a bare picture: with nothing
to resize, that picture is a black screen. Until 2026.11.21 the app took the
ask and turned the phone to landscape for it, which laid every portrait drama
on its side; it then followed the phone's sensor instead, and FULL showed
nothing but a black flash. Either way the window is the screen already, so
there is nothing a fullscreen element can add.

In a browser the element keeps the phone's own orientation: FULL never turns it
(`screen.orientation.lock` is not called, and a WebView would refuse it anyway
with `NotSupportedError`). Turned, a film is landscape
([`ANIME.md`](ANIME.md), "Portrait").

## Limits

- **On a WebView without the message listener, a frame inside a known
  server's page still reaches the bridge.** The app falls back to the
  JavaScript interface there ([above](#the-bridge-and-its-guard)), whose guard
  reads the top-level URL, and a JavaScript interface does not say which frame
  called. tsundoku draws no third-party frames. The fallback was chosen over
  refusing to run: without a bridge such a device could not pair at all. Which
  WebView versions report `WEB_MESSAGE_LISTENER` is not in androidx's
  documentation (the API is "Added in 1.3.0" of the library); the device check
  below logs which path a TV took.
- **A new APK on an older server's pages draws them as a plain browser.**
  Those pages test `typeof TsundokuTV.servers === 'function'`, which is false
  on the injected message object, so a computer running a tsundoku from before
  the page client shows no server cell, no MORE › SERVERS rows and no update
  band for the app until it updates (`tests/app-bridge.spec.ts` runs those
  pages' own tests against the message shape). The other way round works: an
  APK from before the transport against new pages is spoken to by the client's
  old shape. A friend's install updates itself (**Screens from an older
  server**, below).
- **The updater's changes go to the frame that last read them.** A page that
  read `appUpdate` while trusted keeps that subscription until another page
  reads it; androidx does not say what a reply through a
  `JavaScriptReplyProxy` does once its frame has navigated, and the device
  check below looks. External links open inside the WebView, where the guard
  refuses them every write and every read; opening them outside it would
  change behaviour on a TV.
- **The not-answering screen probes the other servers once**, when it opens; its
  own retry every 5 s is for the server in use only. A retry that fails again
  only counts (TRIED N TIMES): the rows, their answers and the remote's mark
  stay where they are.
- **FORGET expires the old shared `tsundoku_paired` too.** On a device whose
  jar still holds that name for another server on the same computer (one not
  opened since the per-server names), forgetting one server costs the other a
  second pairing. Forgetting must forget, so the old name goes. Two servers on
  one computer each holding their own name keep their pairing through FORGET on
  the other.
- **Screens from an older server.** SERVERS, the bar's cell and the code
  screen's phone layout are the web app's, so a computer running an older
  tsundoku shows its own versions: no SERVERS row (its other servers are reached
  through the not-answering screen when it is off, or by a launcher shortcut),
  and a code screen drawn for a TV alone, on which the app still raises the
  keyboard. A friend's install updates itself ([`UPDATES.md`](UPDATES.md)).
- **An origin stored from a link before links were asked about** cannot be told
  from one typed; FORGET removes it.
- **Esc on a tablet's keyboard** does not go back: a page cannot press
  Android's BACK, and nothing asks the bridge to.
- **Offline reading in the app is KEEP ON PHONE's**, not the service
  worker's: over a friend's plain-http Wi-Fi the WebView keeps the browser's
  rules, so the cache still needs https, but kept chapters are the app's own
  files ([KEEP ON PHONE](#keep-on-phone)). K1 copies, shows and removes them;
  reading them offline is K2.
- **The copy stops after six hours in a day in the background, and a restart
  does not resume it** until the app is opened: Android 15's rules for
  `dataSync` services ([`OFFLINE.md`](OFFLINE.md), "Kept on the phone").
- **No instrumented tests.** The WebView half is JVM-tested where it is pure
  and browser-tested with a stand-in bridge; the rest is checked on a device
  ([below](#device-checks)).

## Device checks

The build has no emulator image, so what only a WebView or a device can show
is checked by hand. Each item says what is pinned elsewhere and what to look
for. Most need a debug build and `chrome://inspect` attached to the app; the
BACK checks need real D-pad presses, never console clicks (Chromium can mark an
entry a page added without a user gesture as skippable, so only real presses
count).

What has been seen on a device: on an Android 11 TV, focusing the address
screen's field opens the number pad over the buttons and BACK closes it; on a
phone, the app installs and pairs, the page sits below the camera band, and zoom
is off. Everything else below is built and tested off the device only.

### BACK

1. MORE › HELP › a real topic, each opened with OK. BACK: the topic closes and
   the HELP list shows. BACK: the library, with **no** toast and no log line.
   Note `history.length` and `location.href` in the console at each stop. Run
   `adb logcat -s TsundokuBack` in a terminal.
2. BACK on the library: the toast, and the app stays. The log reads
   `leave: TOAST steps=null canGoBack=false current=<host>/ shown=<host>/ index=N size=M held=false`.
3. BACK again inside 2 s: out. `leave: LEAVE`.
4. Open the app, BACK, wait more than 2 s, BACK: a second toast and no exit.
5. BACK, then any other key (an arrow, OK) inside 2 s, then BACK: the toast goes
   at the other key, and the BACK is a new toast, not an exit. BACK, then open
   something with OK and come back to the library: the same.
6. Three presses of BACK, all within 400 ms of the first: one toast and no exit.
   A press from 401 ms to 2 s after the first leaves. Hold BACK down for two
   seconds, then again: no exit.
7. The device's language set to Portuguese (Brasil):
   `APERTE VOLTAR DE NOVO PARA SAIR`. On a phone: the same toast and the same
   two presses from its library, with the gesture and with a tablet keyboard's
   BACK.
8. With no server: open a link, press CONNECT on an address that answers
   slowly, BACK once: the toast, CHECKING gone, the mark back on CONNECT, and
   CONNECT works again.
9. With no server: START, type the last number of an address that answers
   slowly, NEXT, BACK once: the toast, CHECKING gone, NEXT live with the mark
   on it, and the page stays on the address screen when the answer comes.
   Once the device is paired another way, MORE › SERVERS never lists that
   address. Untried on a device.
10. With two servers paired: MORE › SERVERS › ADD A SERVER, type the last
    number of the one not in use, NEXT, and BACK within a second, while the
    band reads `ALREADY IN SERVERS AS … · OPENING`: the library in use opens,
    and the other server never does. Untried on a device.

If step 1 goes wrong, the log says which suspect it is.
**`canGoBackOrForward` refusing a skippable entry:** the toast comes up on HELP
or the topic, and the log says `steps=1 canGoBack=false current=<host>/help`.
**A stale `copyBackForwardList().currentItem`:** the toast on a screen that is
not the library, and the log says `steps=null` and `current=<host>/` while
`shown=<host>/help`. **One remote press delivered as two:** HELP's BACK lands on
the library and the toast shows with no further press, or two log lines in the
same instant with `NOTHING` on the second. A held BACK on Android 16 is
untried.

### The TV's WebView

- **HLS on a low-end device.** The player is hls.js; whether a cheap TV's
  WebView decodes what a browser does is untried.
- **The 960-px pin on real panels.** The arithmetic is unit-tested and the unit
  read from Chromium's source; whether a particular TV's WebView honours
  `setInitialScale` with the page's `width=device-width` viewport meta present
  is not. Check `document.documentElement.clientWidth` reads 960.
- **The on-screen number keyboard** on a second TV model, beyond the Android 11
  set it was seen on.
- **`onShowCustomView` over a real `<video>`**, the screen-awake flag, the
  immersive system UI, and the leanback banner's cropping on the home row.
- **Installation by USB** from a TV's own file manager, and **a signed build**
  from a real keystore.

### Addresses and links

- **A server typed with capitals.** On the address screen, TYPE THE WHOLE
  ADDRESS as `http://<Host>:42143` with a capital in the host, pair, then MORE ›
  SERVERS: the row is there and IN USE, RENAME saves, and after closing and
  relaunching the app it opens that library, not the first screen. Then the same
  with the scheme in capitals, `HTTP://<Host>:42143` (and `Http://…` if the
  keyboard capitalises the first letter by itself): the address screen checks
  and pairs it, not NOTHING ANSWERS (`tv-app-pair.e2e.ts` pins the probe's
  address in a browser; a TV keyboard is not). An entry stored with capitals by
  an older APK reads back lower case on the first launch.
- **A link from outside the app**, with a computer running tsundoku that the
  device does not have in MORE › SERVERS:
  1. From a browser on the device, open a page with a link to
     `tsundoku://connect?url=<that computer's origin, percent-encoded>` and
     press it. The app comes forward on the address screen, the field holding the address, the
     band reading `THIS ADDRESS CAME FROM A LINK · NOTHING IS SAVED UNTIL YOU
PRESS CONNECT`, the button reading `CONNECT →`, and the mark on
     `USE THE LAST NUMBER`.
  2. Without answering, press BACK, then open MORE › SERVERS: no new entry.
  3. Press the link again, go up one to `CONNECT →` and press OK. The
     computer's pairing screen opens, and once paired the entry is in MORE ›
     SERVERS.
  4. Forget that entry, and press the link again with the app already open on a
     library: the same question comes up over it, not a pairing.
  5. Press the same link for a computer the device **does** have: its library
     opens with no question.
  6. Long-press tsundoku's icon (on a phone, where a launcher shows app
     shortcuts) and open a server's shortcut: its library, with no question.
  7. Where the browser takes `intent:` links (Chrome on a phone), open
     `intent://connect#Intent;scheme=tsundoku;package=<the app's package>;S.url=https%3A%2F%2Fexample.com;end`.
     It asks about `https://example.com`: the extra is asked about too.
  8. `#lost=`, which only a WebView can reach. On a library, with the inspector
     attached, run `location = 'http://<that computer's LAN address>:9'`, a port
     nothing listens on. The app's page comes up with the question naming that
     origin; for more than five seconds the console shows no probe; MORE ›
     SERVERS gains nothing; BACK returns to the library. Then do the same and
     press CONNECT: only now is it probed. Finally stop tsundoku on a computer
     that is in the list and reload its library: the not-answering screen for
     it, retrying, and once tsundoku is back its library opens with no second
     entry.
  9. The 80-character refusal. A link to an `https://` origin of 81 characters
     the device does not have (a long made-up host): the address screen, the
     field empty, the band reading
     `THAT ADDRESS WAS REFUSED · NOTHING WAS SAVED` with
     `OVER 80 CHARACTERS IS TOO LONG TO READ` beside it, both whole in the TV's
     own font. The same through step 8's `location =` for an 81-character host
     (`#lost=`): the same band, and for more than five seconds no probe. Then an
     address of exactly 80 characters: the question, its whole address above the
     buttons and none of it under them, in two lines of hint, with the same gap
     above CONNECT → and USE THE LAST NUMBER as under the address screen's
     ordinary hint.
- **A launch intent on a TV**: the documented `am start … --es url` for an
  address in the list opens it, and one not in the list asks.

### Servers

With two tsundokus to hand (one over Tailscale and any other):

1. Install the APK over an older one already paired with one address. It opens
   the same library with no digits asked, and MORE's last row reads
   `SERVERS → 1 · ADD ANOTHER`.
2. MORE › SERVERS: the mark is on + ADD A SERVER. OK, type the second computer's
   address, NEXT, then its six digits. The added screen ("ZEN is one of this
   TV's servers") replaces the computer's paired page within a second, with OPEN
   ZEN → marked.
3. RENAME there: Android's keyboard rises under the field, its ✓ saves the name
   and comes back to the added screen, and BACK (twice: the first closes the
   keyboard) cancels.
4. In the library, MORE › SERVERS: two rows, the mark on the one not in use; the
   remote's MENU key and OK held both open its options; BACK climbs options →
   list → MORE. Close MORE: the bar reads `ON <NAME>` after the wordmark, with
   the one in use. One ↑ from the first CONTINUE card puts the mark on it; OK
   opens SERVERS at once, the mark on the other server; BACK closes it with the
   mark on the cell. Then OK on that other server, and look at the cell
   straight after its library opens: it names the server just opened, not the
   one just left, and OK on it opens SERVERS with IN USE on that one.
5. FORGET on the one not in use: press OK straight after MENU opens the options
   and again at once: nothing is forgotten. Then ↓ OK forgets it; add it back,
   and it asks for six digits again. Whether `CookieManager.setCookie` replaces
   an `HttpOnly` cookie with an expired one cannot be tested without a WebView.
6. Turn the server in use off and relaunch: the not-answering screen for it, the
   other offered at the right with ● ANSWERS; ↑ from TRY AGAIN reaches it. Leave
   the mark there for 15 s: it stays on that row, and the row keeps ANSWERS,
   while TRIED N TIMES counts up. OK opens it.
7. Turn one computer off, open it from MORE › SERVERS (the not-answering screen
   appears), then quit the app and launch it again: it opens the server that was
   in use before, not the not-answering screen for the one that is off.
8. With A in use: stop B, open B from MORE › SERVERS (the not-answering screen
   appears), start B and press TRY AGAIN. B's library opens, MORE › SERVERS on
   B's page marks B IN USE, and quitting and launching again opens B, even when
   WebView sent no finish for B's failed load.
9. On a phone, the SERVERS row in MORE's sheet, drawn for a TV.

**Two servers on one computer** (two ports). The server half is e2e-tested in a
browser's jar (`tests/tv-pair-origins.e2e.ts`); the WebView's jar is the claim.

1. A device holding the old shared cookie name, with the app and the server
   updated: launch. It opens the library with no digits asked, and the
   inspector's Application › Cookies shows `tsundoku_paired_<port>` and no
   `tsundoku_paired`.
2. Pair the second server. Both open their libraries from SERVERS with no
   digits asked, and the inspector shows both `tsundoku_paired_<port>` names.
3. FORGET the second: the first still opens with no digits asked; adding the
   second back asks for six.

**Launcher shortcuts.** Long-press tsundoku's icon on the TV's home screen (and
on a phone): one shortcut per server, named as its row is, each opening that
server's library. A launcher that shows none is the launcher's choice.

**The server's name from the paired page.** `MainActivity` reads `main.paired`'s
`data-paired-name` from the computer's `/pair/tv`, and `.lab`'s text for an
older server; `tests/tv-pair-origins.e2e.ts` runs the script on the real paired
page, and that `evaluateJavascript` hands it back on a device is the claim. If
neither is there, the added screen does not appear (the computer's paired page
stays) and the name arrives from the library instead.

### THIS PHONE

On a phone and on a tablet, with the mobile APK built from this source:

1. A phone paired with one computer: MORE's last row reads
   `SERVERS → 2 · ZEN IN USE`, and the bar shows `ZEN` beside the wordmark
   (on a 360 or 412 px phone, SELECT is then MORE's first row).
2. SERVERS: THIS PHONE first with `NOT OPENED YET`, no CHECKING on it. Tap
   it: its library opens, and the bar now reads `THIS PHONE`.
3. Hold THIS PHONE: its options, FREE SPACE → (it opens ON THIS PHONE), no
   FORGET.
   RENAME, type a name, save: SERVERS and the bar show it. Empty it again:
   THIS PHONE is back.
4. Kill the app and start it: it opens THIS PHONE straight away, no
   not-answering screen.
5. Open the computer, stop its tsundoku, kill and start the app: the
   not-answering screen reads `○ ZEN DOESN'T ANSWER` with READ ON THIS PHONE
   above MOST LIKELY; it does not open THIS PHONE by itself, and a tap does.
6. Install a newer APK over it and open THIS PHONE: the first load drops the
   old build once (`adb logcat -s TsundokuLocal`: "stale build"), and the
   library is still there.
7. A fresh install (`adb uninstall dev.masshiro.tsundoku.app.spike` first,
   or Clear storage): the app opens THIS PHONE, not the first screen:
   `01 — GET STARTED`, `0 OF 2`, `A library on this phone.`, 01 open with
   ADD A REPOSITORY →, 02 greyed, WHAT READS HERE, then `02 — A COMPUTER’S
LIBRARY` with PAIR →. No SERVERS cell in the bar.
8. ADD A REPOSITORY →: EXTENSIONS › REPOSITORIES with the band `01 OF 02`.
   Add Keiyoushi (`https://github.com/keiyoushi/extensions/raw/repo/index.pb`):
   the band says `✓ 01 DONE`; BACK TO GET STARTED → shows 02 open. AVAILABLE
   EXTENSIONS →, install one (MangaDex), BROWSE → on 02's done row, open a
   series and read a chapter, with no computer paired.
9. PAIR → on an empty THIS PHONE: the app's first screen reads `Read a
computer’s library too`, ends `This phone’s own library stays as it is.`,
   and `BACK · THIS PHONE’S LIBRARY, NOTHING CHANGED` is under START →.
   START →, then BACK: the first screen again; BACK: THIS PHONE, still
   empty. Pair a computer from START →: its library opens, and SERVERS has
   both.

### A novel on THIS PHONE

Nothing here has been seen on a device or an emulator: the same build is tested
in Chromium with the app stood in for, and the client's rules in the JVM tests.
With `adb logcat -s TsundokuLocal chromium` beside it:

1. THIS PHONE › BROWSE › EXTENSIONS › REPOSITORIES: add LNReader's
   (`https://raw.githubusercontent.com/LNReader/lnreader-plugins/plugins/v3.0.0/.dist/plugins.min.json`).
   AVAILABLE › NOVELS, INSTALL one: `INSTALLED ✓` means the box's page loaded
   from the APK. `The page novel sources run in did not open` means it didn't.
2. Open the source, a novel and a chapter: the text is there, with its
   pictures. + ADD, kill the app, open it: the series is there and reads.
3. A plugin whose requests aim home: serve, from a computer on the same Wi-Fi
   over https, an index of one plugin whose `popularNovels` calls
   `fetchApi('http://<the computer's address>:<port>/')` and returns `[]`.
   Its page says `refused: … is not on the internet`, and the computer's server
   logs no request. The same with a public name that redirects there.
4. A plugin whose `popularNovels` is `for (;;) {}`: its page says
   `The plugin did not answer in time` after two minutes. Meanwhile the app
   scrolls, and another novel source answers.
5. Put the app in the background for a minute while a source is being asked,
   and come back: the list is there, or a TRY AGAIN that works.

### An episode on THIS PHONE

Nothing here has been seen on a device or an emulator: the same build is tested
in Chromium with the app and its engine stood in for (`web/tests/anime.e2e.ts`),
and the bridge in `tests/web/app-bridge.spec.ts`. No anime extension has been run
in the app's engine. With `adb logcat -s TsundokuLocal chromium` beside it:

1. THIS PHONE › BROWSE › EXTENSIONS › REPOSITORIES: add an Aniyomi repository,
   install a source whose servers are HLS, and open a show and an episode: the
   picture and the sound play, and the sheet lists its servers and qualities.
2. Drag the bar to the middle and back near the start: each plays on from there
   within a few seconds, and the app answers a tap meanwhile.
3. The same with a server that is a plain MP4 (the sheet's other servers, or
   another source). Play it ten minutes with `adb shell dumpsys meminfo
dev.masshiro.tsundoku.app` read at the start and at the end: the total stays
   within a hundred megabytes or so, never near the episode's size.
4. Subtitles on: a line is drawn at its time, in the sheet's look.
5. Note the second, kill the app from the recent apps, open it and the episode
   again: it goes on from there, or from at most 15 s before.
6. Lock the screen while it plays, and unlock it a minute later: it plays on, or
   ▶ plays it. If the app was ended meanwhile, the player finds the video again.
7. FULL: the picture fills the screen, BACK leaves it, and the episode plays on.
8. Turn the network off mid-episode: what is buffered plays, then the player says
   what stopped; back on, TRY AGAIN goes on from the same second.

### A download on THIS PHONE

**Seen on an emulator** (2026-12-12: Android 14, WebView 113, a software GPU), with
the made-up extension and site of `android/app/src/device/` (its README says how
to build and serve them): 1 to 6 below, and again with the engine in a process of
its own (2026-12-14), with 11 to 13. **Nobody has seen any of it on a phone**,
with a real source, on Android 15 or over mobile data: that is what 7 to 10 are
for. `adb logcat -s TsundokuKeep TsundokuLocal` beside it.

1. THIS PHONE › BROWSE › EXTENSIONS: add a repository, INSTALL a source, open it
   and a series, + ADD, then DETAILS › DOWNLOAD › FIRST 10. Android asks about
   notifications at the first one; the rows say QUEUED, then DOWNLOADING, then turn
   plain.
2. `adb shell run-as dev.masshiro.tsundoku.app.spike find files/kept/local -type f`
   (the debug build): a `.cbz` a chapter under `<Source> (EN)/<Series>/`, and no
   `.part` once the queue is done.
3. Queue several, and kill the app from a shell midway
   (`run-as … kill -9 <pid>`). Open it: what had landed is attached, under its own
   series, and the rest goes on by itself.
4. Flight mode on, and the app killed and opened again on a downloaded chapter:
   every page draws. One that isn't downloaded says ONLINE ONLY.
5. SELECT, a downloaded chapter, REMOVE FILE: the row says ONLINE again and the
   file is gone from 2's list.
6. Fill the phone to under 2 GB free: DOWNLOADS says `NO ROOM LEFT · N WAIT` with no
   try counted. Free some and come back to the app: it goes on.
   With a chapter of unknown size first and a small one of a known series behind it,
   CANCEL on the first, or TO THE TOP on the second, starts the small one at once.
7. Close the app (swipe it away) right after FIRST 10 on a real source: the
   notification stays, counts up and names no title. PAUSE on it, then open the
   app: DOWNLOADS says PAUSED, and RESUME there starts it again.
8. On mobile data, with MOBILE DATA at NO (a paired computer's SETTINGS › 09):
   DOWNLOADS says `WAITING FOR WI-FI`. Turn Wi-Fi on: it goes on by itself.
9. A source behind a login or with a setting (a data saver): change the setting
   while its chapters wait, and the ones that land after it have it.
10. MORE › SERVERS: THIS PHONE's size counts the chapters. ON THIS PHONE's meter
    does too, and lists none of them; its REMOVE ALL leaves them.
11. Queue several and swipe the app away. `adb shell dumpsys activity processes`
    shows both processes as foreground services' (`FGS`), the app's and
    `…:engine`, and the chapters land.
12. With the app still closed, `run-as … kill -9` the `:engine` process midway: the
    chapter being copied fails once and the next starts in a new engine (the log
    says `ended`, then `is there`). The failed one lands 30 s later.
13. Read a chapter online and kill `:engine`: the pages already drawn stay, and the
    next ones come, from a new engine.

### A site's check on THIS PHONE

**Seen on an emulator** (2026-12-12: Android 14, WebView 113, which has no
profiles, so the rules alone kept the page in), with the made-up site of
`android/app/src/device/`: 1 to 7 below, and again with the engine in a process of
its own (2026-12-14), with 14 to 16. **Nobody has seen a real site's check
passed this way, on a phone or anywhere, nor a WebView with profiles**: 8 to 13
are for that. `adb logcat -s TsundokuCheck` beside it; `curl
'http://127.0.0.1:8791/mode?is=…'` says what the made-up check asks for, and
forgets every clearance.

1. `alone`: open Made Up Check. Its list comes after a second or two with nothing
   shown, and the log says `passed`. The site's own log says what the page saw:
   `bridge=` and `cookies=` empty, `window=null`, `worker=refused`, and never
   `REACHED FROM THE CHECK PAGE`.
2. `tap`: open it again. After 12 s the check's page is over the app. Turn the
   device, press HOME and come back: it is still there. Press its button: the list
   comes, and the page is gone.
3. `tap`, then BACK on the page: the source says DID NOT ANSWER with TRY AGAIN, which
   after ten seconds asks again. BACK does the same after HOME and back.
4. `leave`: the page tries to go to this machine's address. It stays where it is.
5. Read a chapter of Made Up Check online: its pictures draw, and the site's log says
   `cleared` beside each.
6. Queue three chapters of it, `tap`, and press HOME at once. Nothing opens over the
   launcher, and the log says `nobody`. Open the app: the page comes; press its
   button, and the chapters land.
7. Open Made Up WebView: its list is there, read by a script in a WebView the
   extension made.
8. A real source whose site has a check, on a phone: its list comes, with or without
   the page shown. Note which, and how long.
9. The log's `cf_clearance for …` line for that site names the site's own domain,
   and another source's requests go on as before.
10. With `Don't keep activities` on in the developer options: a check's page up, HOME,
    and the app opened again. It opens as it should, and the source asks afresh.
11. A check that asks to press and hold, or to choose pictures: it can be done in
    the page, and the keyboard comes up if it has a field.
12. A WebView with profiles (any phone's, updated): the log has no `this WebView has
no profiles`, and 1 to 7 still hold.
13. With a computer paired: pass a check, then open the computer. It is still
    signed in.
14. `tap`, and kill the `:engine` process with the check's page up: the page goes at
    once, the app's own is under it and answers a tap, and the source says NOT
    ANSWERING · THE EXTENSION ENGINE ON THIS DEVICE. The same when it is killed in
    the first 12 s. ← and the source again asks afresh, in a new engine. The screen
    has no TRY AGAIN.
15. `tap`, and kill the app's process with the page up: the engine's stays. Open the
    app and the source: the page comes, and its button lets the source in.
16. Swipe the app away while a source's pages are on their way, and open it again:
    it answers as before, and the log says `a call nobody waits for any more`.

### The app's cookies and an extension

**Seen on an emulator** (2026-12-14: Android 14, WebView 113): 1 to 4. Nobody has
seen it on a phone, or on Android 8, where 2 finds the cookie ("A site's browser
check" says why). The debug build, with the made-up extension installed:

1. Put a pairing cookie in the app's jar, for the made-up site's host (a cookie has
   no port): `adb forward tcp:9222 localabstract:webview_devtools_remote_<the app's
pid>`, and on LOCAL's page `Network.setCookie` with the name
   `tsundoku_paired_8791`, the address `http://127.0.0.1:8791/`, `httpOnly`, and an
   expiry.
2. Open Made Up Jar. `WebView sent: nothing` and `CookieManager has: nothing`, and
   the site's log says the same. `Suffixes: example.co.uk` says that OkHttp's list
   can be read in the engine's process.
3. `Network.getCookies` again: the cookie is still there. Without this 2 says
   nothing.
4. The same after `run-as … kill -9` of the `:engine` process, and after one of the
   app's.
5. `File app_webview: opened, a computer's sign-in in it` is what a process of its
   own does not close ([`ANDROID-EDITION.md`](ANDROID-EDITION.md), "Trust").

### THIS PHONE on Android 8 (API 26 or 27)

**Not walked.** Nobody has run THIS PHONE on Android 8 or 8.1: only an Android 14
image was ever installed for these checks. There the engine runs in the app's
process (`engineApart`), so none of the `:engine` checks above apply, and an
extension's WebView shares the app's cookie jar (2 of "The app's cookies and an
extension" finds the cookie). What the JVM holds: the version rule
(`EngineProcessTest`). That neither `LocalEngine.warm` nor `LocalEngine.handle`
throws on this path (a failed start or an interrupted wait is an `ERR` answer) has
JVM tests written in `EngineHolderTest` and `EngineProcessTest`, not yet compiled or
run (they wait on the workstation's Gradle run). Before the fix either could end
the app; the fix is in the code, not compiled, and not seen.

An emulator with a `google_apis_playstore` image of API 26 or 27, the debug build,
the made-up extension and site of `android/app/src/device/` (its README), and
`adb logcat -s TsundokuLocal TsundokuKeep TsundokuCheck AndroidRuntime` beside it.

**What the edition needs of the WebView**, read from the code and the docs:
`WebViewFeature.WEB_MESSAGE_LISTENER` (without it the page has no engine and no
fetcher, [`ANDROID-EDITION.md`](ANDROID-EDITION.md), "The bridge") and
`SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST` (without it LOCAL cannot start:
`LocalHost.attach` logs and stops); OPFS with `createSyncAccessHandle` (the server's
worker refuses to start without it, `web/worker.js`, and names it `SYNCHRONOUS
FILE ACCESS`); and `CompressionStream` with `deflate-raw` for SAVE THIS LIBRARY
(Chromium 103, "Saving the library" above). The first Chromium version with each
of the other three is not written anywhere in this repository: unchecked. WebView
113 ran all of it on the Android 14 image.

1. **The WebView first.** Before anything else, note the image's WebView version
   (`adb shell dumpsys webviewupdate`, the current package's version). Open the
   app: THIS PHONE opens, the log has neither `no service worker interception on
this WebView: LOCAL cannot start` nor `no web message listener on this WebView:
LOCAL has no engine and no fetcher`, and the page names nothing missing. If any
   of them shows, update Android System WebView from the Play Store and try again;
   note which version first ran it. If the image's WebView cannot be updated far
   enough, stop here and write down the version this edition needs.
2. `adb shell ps -A | grep tsundoku`: one process, the app's. No `…:engine`.
3. **Browse.** THIS PHONE › BROWSE › EXTENSIONS: add the made-up repository,
   INSTALL it, and open Made Up: its list comes. The log says `engine
{"ok":true,…}` once.
4. **Read.** Open a series of Made Up and a chapter online: every page draws.
5. **A download with the app closed.** + ADD, then DETAILS › DOWNLOAD › FIRST 10,
   and swipe the app away at once. The notification stays and counts up, and the
   chapters land: `adb shell run-as dev.masshiro.tsundoku.app.spike find
files/kept/local -type f` lists a `.cbz` each, none of 0 bytes, and no `.part`
   once the queue is done. `adb shell dumpsys activity processes` shows the one
   process as a foreground service's (`FGS`).
6. **A site's check.** `curl 'http://127.0.0.1:8791/mode?is=alone'`, open Made Up
   Check: its list comes, and the log says `passed`. Then `tap`: after 12 s the
   check's page is over the app, and its button lets the source in (1 and 2 of "A
   site's check on THIS PHONE").
7. **The page closed while the engine starts.** `adb shell am force-stop` the app,
   open it on THIS PHONE and press BACK, or swipe it away, within the first second,
   before the log says `engine`. The app does not end with an error
   (`adb logcat -b crash` has nothing of the app's), and the log says `engine
{"ok":true,…}` once, a little later. Open it again: BROWSE answers, and the log
   has no second `engine` line.
8. **A start that fails.** Force-stop the app, and put a file where the engine's
   folder is: `run-as … mv files/engine files/engine.away`, then `run-as … touch
files/engine`. Open THIS PHONE and a source: the log says `the engine did not
start: …`, the source says it is not answering (`NOT ANSWERING · THE EXTENSION
ENGINE ON THIS DEVICE`), and the app stays. Each press of ← and the source again
   logs another failed start, quickly, and no more. Now, without closing the app,
   `run-as … rm files/engine` and `run-as … mv files/engine.away files/engine`,
   and press ← and the source again: the log says `engine {"ok":true,…}`, and the
   list comes. Whether a file in the folder's place does fail the start is itself
   unchecked: if the log says `engine {"ok":true…` at the first open, note it, and
   try `run-as … chmod 000 files/engine` instead.
9. **A call nobody waits for.** Open Made Up Check with `tap`, and swipe the app
   away in the first 12 s. Open it again: it answers as before, and the app did not
   end with an error.

### A file of the reader's own

Nobody has seen Android's sheet for a page's file input: the JVM's tests stop before it.
On THIS PHONE, SETTINGS › 05 › OPEN A FILE › CHOOSE A FILE →, then CHOOSE THE FILE:

1. Choose a `.tsundoku` saved on a computer. It is not greyed out, it uploads, and its
   preview says what it holds. Open it; note the seconds and how warm the phone gets.
2. Press CHOOSE THE FILE and close the sheet with back. Press again: the sheet opens again.
3. Choose one from Google Drive, not downloaded yet.
4. Choose one of about 300 MB, with clips. Note whether the app is killed for memory, at the
   upload or while it opens.
5. With `Don't keep activities` on: open the sheet, choose a file. The app starts again, the
   file is passed by, and CHOOSE THE FILE works.
6. UNDO THIS OPEN: the library is empty again.
7. Mihon's `.tachibk`, the same way.
8. On a paired computer's page: the same input opens the same sheet.
9. Swipe the app away while a file opens, then open it: THE LAST OPEN DIDN'T FINISH, once,
   and the library as it was.
10. OPEN A FOLDER → opens the sheet for several files ("Several files and a folder",
    below, is that walk).

### Several files and a folder

**Not walked** (wave 65, c1310): nobody has seen these sheets answer a page. On THIS
PHONE, with `adb logcat -s TsundokuLocal` open, and a folder on the phone holding two
series as CBZs (one in a folder of its own, one a level deeper) and an EPUB:

1. SETTINGS › 05 › OPEN A FOLDER →: the log says `a file input asks for mode 1`, and
   Android's sheet lets several files be chosen. Choose the CBZs and the EPUB: they are
   copied in, and the library shows both series and the book. This is the card's "Done
   when".
2. OPEN FILES with three files: all three come in, and the log says mode 1 again.
3. Open either sheet and close it with back: nothing comes in, and the next press opens
   the sheet again.
4. With `Don't keep activities` on: open the several sheet, choose two files. The app
   starts again, the files are passed by, and the next press works.
5. A tablet with a mouse (`wayHere` says `pick`), or `chrome://inspect` running
   `document.querySelector('[data-open-folder-input]').click()` on a phone: the log's mode
   for a `webkitdirectory` input. If it is 2, Android's folder sheet opens; choose the
   folder above. The library shows it as `Folder` (or, if the WebView's Files do carry a
   relative path after all, under the folder's own name: note which), and its two series
   and the book group as loose files do ("Choosing a file"). If the mode is another
   number, note it: `Picking.of` refuses it.
6. A folder of more than 5,000 files, or nine folders deep: the log says `a folder read in
part`. A folder from Google Drive: whether its provider lists children at all, and how
   long the walk takes.
7. Each `adb logcat` line of the walks above, kept with the results here.

### What a spike measured only on a computer

[`PARITY.md`](PARITY.md) has a computer's figures for ffmpeg's jobs and for reading a page's text,
both in a browser's worker. The WebView is the same engine on a smaller machine. From the
console of an attached `chrome://inspect`, on THIS PHONE's own page:

1. `await VideoDecoder.isConfigSupported({ codec: 'avc1.640028', codedWidth: 1920, codedHeight: 1080 })`
   and `await AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2 })`:
   `supported` must be true for both, or an episode needs Android's own `MediaCodec`.
2. `await navigator.gpu?.requestAdapter()`: whether there is a GPU for the models at all.
3. Once a build has either job: the seconds a page or an episode takes, whether the phone
   grows hot, and whether the app is killed for memory (0.6 GB for a page here, up to 1.9 GB
   for an episode made an MP4).

### Saving the library

Nobody has seen Android's sheet here: the JVM's tests stop before it and the
browser's answer for it. On a phone with the mobile APK, in THIS PHONE, with a
library of some series and one highlight with a picture:

1. SETTINGS › 05 — LIBRARY: SAVE says NEVER SAVED with a size, and that
   uninstalling the app deletes the library. SAVE TO A FILE →: the file's name has
   the phone's model (`tsundoku-pixel-8-…`).
2. SAVE →, and Android's sheet opens with that name filled in. Save it to
   Downloads. The screen says Saved, TO DOWNLOADS, and the file is in the Files
   app at the size the screen says. SETTINGS names it.
3. Save again to the same folder, keeping the name: the screen says the name
   Android gave it, with ` (1)`.
4. SAVE →, then close the sheet with BACK: ANDROID'S SHEET WAS CLOSED, and no file
   anywhere. SAVE AGAIN → opens it anew.
5. Save to Drive: Saved, with no place named, and the file in Drive once it has
   uploaded.
6. With the disk nearly full (a video of most of what is left), pictures start off
   with NO ROOM HERE. Switch them on and save: THERE IS NO ROOM FOR THE FILE, and
   nothing left in the folder chosen.
7. With "Don't keep activities" on in the developer options, open the sheet, save:
   nothing says Saved, and no empty file is left behind.
8. `adb shell run-as dev.masshiro.tsundoku.app.spike ls cache/library-save` (the
   debug build) is empty after each.
9. With a password: how long until the first bytes, since a phone derives the key
   more slowly than a computer (140 ms there).
10. A computer's library in an APK from before the door (wave 65): SETTINGS › 05's
    SAVE row has no button, and says THE APP CAN'T SAVE A COMPUTER'S LIBRARY TO A
    FILE YET. Steps 15 on are this build's.
11. Save with pictures. Save again without them, tap the first file in the sheet and
    confirm replacing it: the screen says Saved, and the size in Files is the second
    file's, not the first's. The same on Drive.
12. With "Don't keep activities" on, replace an existing file the same way: the old
    one is still there at its old size, and nothing says Saved.
13. **Not walked** (wave 65, c1336): with the disk nearly full, save with pictures
    over an existing file of the text alone (tap it in the sheet, confirm): THE
    EARLIER FILE IS GONE in the heading, not NOTHING CHANGED, and THE LIBRARY IS AS
    IT WAS beside NO FILE WAS LEFT. `adb logcat -s TsundokuLocal` says `a library
file was not written: FULL gone`.
14. **Not walked** (wave 65, c1336): save to every place the sheet offers beyond
    Downloads (an SD card, Drive, another file manager's provider): each says Saved
    and the file stays, at the size the screen says. One that says another size
    after three seconds is logged as `ERR IOException` and its file deleted: note
    which provider, as that is the case left as it is.
15. **Not walked** (wave 65, c1335): a paired computer's library in the app.
    SETTINGS › 05's SAVE row says ANDROID ASKS WHERE IT GOES and has SAVE TO A
    FILE →; the file's name is the computer's, not the phone's model. SAVE →,
    Android's sheet opens with that name; save to Downloads: Saved, TO
    DOWNLOADS, and the file in Files at the size the screen says. Open it in
    THIS PHONE (OPEN A FILE): it is the computer's library.
16. **Not walked** (wave 65, c1335): SETTINGS › REPORT › SAVE, on the computer's
    page and then on THIS PHONE's: Android's sheet each time, named
    `tsundoku-report-<date>.txt`, and the file in Files reads as a report. Then
    HIGHLIGHTS › SAVE ALL .MD on both. Close the sheet once: nothing is saved and
    nothing is said (the page's console, through `chrome://inspect`, has no line
    for a closed sheet).
17. **Not walked** (wave 65, c1335): the guard. With `chrome://inspect` on the
    computer's page, `tsundokuSave.onmessage = (e) => console.log(e.data);
tsundokuSave.postMessage('1\u0001files')` logs call 1's empty answer (`1` and the
    separator, nothing after), and
    `adb logcat -s TsundokuLocal` says `a save call refused from <host>`. FORGET
    the computer in SERVERS from another tab or the TV, then press SAVE on its
    page still open: NOT SAVED, and the log's refusal. On a site that is no
    server (a link that leaves the app's pages, if any opens inside it):
    `typeof tsundokuSave` may be `object`, and every call is refused the same way.
18. **Not walked** (wave 65, c1335): the user agent. `chrome://inspect` on any
    page: `navigator.userAgent` ends `TsundokuApp/<version> TsundokuSave/1`, and
    SETTINGS › DEVICES names the phone `… · app <version>` as before.

The WebView must have `CompressionStream` with `deflate-raw` (Chromium 103).

### KEEP ON PHONE

On a phone with the mobile APK built from this source, paired with a
computer that has downloaded chapters. `adb logcat -s TsundokuKeep` shows the
queue.

1. A manga's series screen, DETAILS opened: a PHONE row under FILE reading
   `Nothing kept on this phone` with NEXT 10, ALL N and SELECT, each with a
   size. Press NEXT 10: Android asks for notifications (Android 13 and on);
   allow it. The row turns to the progress, the ongoing notification shows
   the queue with PAUSE, and the entries' ↓ cells fill as each is whole.
2. Close the app (swipe it away) while it copies: the notification stays
   and the count goes on. Open it again: the row says what was kept, and the
   library has a KEPT shelf after ALL with ↓10 on the tile.
3. Files: `adb shell run-as dev.masshiro.tsundoku.app.spike ls -R files/kept`
   (the debug build) lists the series' folders with `manifest.json` and the
   pages, and no `.part` left once the queue is done.
4. A full limit waits: SETTINGS › 09 — THIS PHONE, LIMIT 4 GB, then ALL on a
   series larger than what is left: the sheet offers the part that fits.
   Pick all: the band reads `4 GB REACHED · N WAIT`, nothing kept goes.
   Raise the limit: the queue goes on by itself.
5. Removing frees the space: ON THIS PHONE (SETTINGS › 09's KEPT, or MORE ›
   SERVERS › hold THIS PHONE › FREE SPACE →), SELECT a series, REMOVE: the
   meter drops by its size, and Android's Settings › Apps › tsundoku ›
   Storage drops with it.
6. A series hidden on the computer leaves nothing: keep some chapters, hide
   the series in the computer's browser, then open any screen in the app:
   within a few seconds its folder is gone from `files/kept` and from ON THIS
   PHONE. HIDE on the phone itself asks first and says how many go.
7. A restart: keep a series, reboot mid-copy. A notification says what waits
   and nothing copies; open the app and the queue goes on.
8. Six hours (optional, long): leave a large queue copying in the
   background past six hours and check that the service stopped cleanly (no
   "did not stop within its timeout" crash in logcat), and that the queue goes
   on when the app is opened.

### The guard and the app's page

These run in the WebView's inspector (`chrome://inspect`, a debug build).
On the message transport a call is a message, so paste this helper first; it
answers what the app replied, or `undefined` after 3 s:

```js
const ask = (method, ...args) =>
	new Promise((done) => {
		const id = Date.now();
		const on = (e) => {
			const m = JSON.parse(e.data);
			if (m.id === id) done(m.value);
		};
		TsundokuTV.addEventListener('message', on);
		TsundokuTV.postMessage(JSON.stringify({ id, method, args }));
		setTimeout(() => done(undefined), 3000);
	});
```

- **Which bridge.** `adb logcat -s TsundokuBridge` after a launch: nothing on
  a WebView with the listener; one line saying it falls back to the JavaScript
  interface on one without. In a page's console, `typeof TsundokuTV.postMessage`
  is `'function'` on the listener and `TsundokuTV.servers` is `undefined`; on
  the fallback it is the other way round. Note which the TV took and its
  WebView version (Settings › Apps › Android System WebView).
- **The origin a message carries.** On a server's library,
  `await ask('servers')` prints the list. If it prints `[]` on a server that is
  in SERVERS, the listener's `sourceOrigin` is not the bare origin the rule
  expects (a trailing `/`, say): that is the first thing to look at, since every
  read and write would then be refused.
- **A third-party frame inside a known server's page.** On a server's
  library, in the console:
  `const f = document.createElement('iframe'); f.src = 'https://example.com'; document.body.append(f);`
  then, once it has loaded, pick the frame in the console's context menu
  (`example.com`) and run `ask('servers')`, `ask('forgetServer', '<that server>')`
  and `TsundokuTV.postMessage(JSON.stringify({ method: 'forget', args: [] }))`.
  The first two print `undefined` (no answer at all), and MORE › SERVERS is
  unchanged after BACK. The same from the top frame (`ask('servers')`) prints
  the list. Repeat with a `srcdoc` frame on the server's own origin
  (`f.srcdoc = '<p>x'`): refused too, as every sub-frame is.
- **The writes' guard.** On a server's library, `ask('rename', location.origin, 'X')`
  renames the row in MORE › SERVERS; then `location.href = 'https://example.com'`,
  and on that page `ask('forget')` leaves SERVERS as it was after BACK. On the
  fallback WebView, the same with `TsundokuTV.rename(location.origin, 'X')` and
  `TsundokuTV.forget()`: the claim there is that `WebView.url` on the UI thread
  is the top-level page's and comes back within the guard's 2 s.
- **The reads' guard.** On a server's library, `ask('servers')` prints the
  list (and MORE › SERVERS and the bar's cell are as usual; on the address
  screen the prefix is still the device's own `192.168.x.`); on
  `https://example.com`, `ask('servers')` prints `[]`, and `ask('tvAddress')`,
  `ask('remembered')`, `ask('network')` and `ask('appUpdate')` an empty string.
  On the fallback, the same with the methods called directly.
- **The updater.** On a server's library with an update on offer, the band
  shows; `ask('appCheck')` from `https://example.com` makes no request to the
  release host (the inspector's Network panel of the app, or the router's log).
  Press UPDATE on the library: the download's percentage moves on the band (the
  pushes reach the page that read the state), and navigating to another server
  mid-download leaves the new page's band counting too once it has loaded.
- **The two skews.** An older APK (one from before this change) against a
  computer on this version: MORE › SERVERS, the bar's cell and the update band
  all work. This APK against a computer on a version from before it: the
  library draws as in a browser (no cell, no SERVERS rows, no update band), and
  the app's own pages (the first screen, the not-answering screen, ADD A
  SERVER) still work, since they ship in the APK.
- **The loader.** Pair from the first screen (the page itself must draw, so the
  loader served it); MORE › SERVERS › a server › FORGET (the page after must
  draw); from the library, BACK out of `/pair/tv` lands on the screen before it,
  not on the app's page; and with the computer off, open that server from
  SERVERS, so the not-answering screen draws, not the WebView's grey error page.
  If any is blank, the loader's path handler is the first place to look.
- **The navigation guard.** From a server's library, open (or set as
  `location.href`)
  `https://appassets.androidplatform.net/pair/index.html#connect=http://example.com:42143`:
  nothing happens, no address screen, no CHECKING, and MORE › SERVERS gains no
  `example.com`. A server page that embeds the asset page in a frame shows a 404. **Run this on an Android 6 (API 23) box or emulator** too, since API 23
  calls only the deprecated `shouldOverrideUrlLoading(WebView, String)`. Then an
  HTTP 302 from a server page whose `Location` is that asset URL: the page does
  not change, and SERVERS gains nothing; where the WebView APK does not report
  redirects, the token is what refuses it.
- **The POST.** From a server page's console, submit a form with
  `method="post"` whose action is that same asset URL: a 404, no pair screen,
  no `example.com` entry.
- **A URL `java.net.URI` cannot parse.**
  `location.href = 'https://appassets.androidplatform.net/pair/index.html?x=|#connect=http://example.com:42143'`
  leaves the page where it was, and a form `post` to the same URL shows a 404;
  SERVERS gains nothing, and the inspector's Network panel shows no request for
  `appassets.androidplatform.net` leaving the device.
- **A history step into an old pair-page entry.** Hand the device an address of
  a computer that answers and is not in SERVERS, press CONNECT, let it pair,
  then FORGET it. From any server page's console, step back through the history
  to the pair page's entry: it shows the first screen, its URL ends in `?t=…`
  with no `#connect=`, and SERVERS does not have the forgotten server back. Then
  hand the device the address of a server it does have, twice in a row while it
  shows CHECKING: the second is checked again (a second probe in the console),
  not dropped.

### The phone

- **The insets**: the cutout padding, the keyboard's padding on Android 15 and
  on 14 and older (where `adjustResize` still resizes), and whether
  `mandatorySystemGestures` still reports the home strip with the bars hidden.
  `InsetsTest` pins the arithmetic, not what a phone hands it.
- **`textZoom` and the day and night themes**, including whether
  `prefers-color-scheme` follows a switch made while the app is open (the
  activity handles `uiMode` itself, so it is not recreated). The 130% check in
  `text-zoom.e2e.ts` multiplies font sizes by 1.3 in a browser; it is not the
  WebView's own `textZoom`.
- **`Network.state` on mobile data**: the interface names are the common
  vendors', read from documentation.
- **The reader under the camera**: `edge()`, `SHORT_EDGES` and the
  `--app-inset-*` variables are unit- and browser-tested; a page drawn into a
  real cutout is not.
- **A fullscreen ask in the app**: the page never makes one
  (`fullscreenOffered`), and `tests/browse-player-portrait.e2e.ts` pins that
  FULL is not drawn for the app's user agent; a WebView handing a real ask back
  is built, not seen on a device.
- **The friend's SETTINGS panel by eye**: its arrangement is asserted
  (`friend-wifi.e2e.ts`: the address above, the digits and the QR side by side,
  the QR's 182 px), not looked at on a screen.

## Tests

The JVM unit tests in `android/app/src/test/` run once per flavour
(`./gradlew testTvDebugUnitTest testMobileDebugUnitTest`), and those in
`android/app/src/testMobile/` for the phone's alone, whose client the TV app
has not got:

- `PublicAddressTest` (phone only): what a novel plugin's request may reach:
  both ends of every range and the address on either side, an IPv4 address
  inside an IPv6 one, local names, a name with one public and one private
  address, a redirect home never sent, and one that goes round given up. Then
  through OkHttp itself, against a server on loopback: an address, a short or
  numeric spelling of one and a name that leads there refused with nothing
  sent, an unmarked request reaching it as before, and a redirect's method and
  headers.

- `SiteCheckTest` (phone only): what is a browser check; whose its cookies are (a
  sibling host, a host under it, `notexample.org` for `example.org`, a domain that
  isn't the site's and a public suffix, given to the rule by the test, since
  OkHttp's list is one of Android's assets); where its page may go, by address and
  by what a name leads to; the emulator's site being a debug build's alone; one
  solve for every call that meets it, a call that runs out, somebody who gave up,
  nobody there. No WebView in it.
- `SourceCheckTest` (phone only): the same check across the two processes, over a
  made-up app: the cookies kept before anybody who waited is told, a person missed
  known before the call is answered (with a page and without), no app to ask, and
  each fact of a cookie after the trip. No cookie of tsundoku's own makes it.
- `CrossingTest` (phone only): a call's texts between the processes, over byte
  arrays: empty, 3 MB, not ASCII, cut short at every byte, a length that can't be.
  The engine's side of a hang-up (`HungUpWatch`, its cases (written in wave 65 and not yet compiled or run: it waits on the workstation's Gradle run)): a call whose caller has gone is
  interrupted and its wait ends within 2 s, one whose caller stays never is, a
  thread whose call ended is never interrupted in its next call (thirty calls on a
  one-thread pool, each said gone as it ends), an interrupt meant for a call is
  cleared as it ends, and closing the watcher leaves no thread.
- `EngineHolderTest` (phone only): the engine's process starting, ending and starting
  again, over a made-up Android: a first call and a restart on one path, twenty
  calls and one engine, what is sent again and what never is, a late word about an
  old process, a connection refused or never made, and a caller interrupted while
  it waits keeping its interrupt. Then the engine's own start (`StartOnce`): one
  that answered an error and one that threw, each forgotten so the next call
  starts again; a good one never run twice; twenty calls during one start run one;
  a caller interrupted while it waits answers `LEFT` and the start goes on; a slow
  caller of a failed start never forgets the good start after it; a start that
  could not be begun; and what answer counts as started (`startedWell`). The
  interrupted caller's case and the `StartOnce` cases were written in wave 65 and
  are not yet compiled or run (they wait on the workstation's Gradle run).
- `EngineProcessTest` (phone only): which Android gives the engine a process of its
  own. Then read from the source: the manifest's service, the WebView's folder named
  before anything else, OkHttp given its list, what neither side may name, and the
  engine's door handing each call its caller's hang-up to the watcher, which is
  the engine's process's alone; `LocalEngine.warm` going through `handle`, and
  both of `handle`'s paths inside its catch, which takes an `Exception` and never
  an `Error`; and a download's call to the engine passing no `OpenCalls`, so only
  the app's process ending hangs it up. The cases from the engine's door on were
  written in wave 65 and are not yet compiled or run.
- `LocalCopierTest` (phone only): a chapter THIS PHONE fetches for itself, against a
  made-up engine: its pages in order and its `ComicInfo.xml`, the same file each time,
  a site's own address, an extension the engine lacks, a page asked twice, a page
  told by its bytes. At the moment it is synced, the file on the disk opens as a
  whole ZIP with every page and its `ComicInfo.xml`, and is still open; a chapter
  cancelled or failed is never synced, and a sync the disk refuses is a failed try.
  The sync's three cases were written in wave 65 and are not yet compiled or run.
- `KeptFilesTest` (phone only): read from the source, so it says only that the code
  is in that order (`LocalCopierTest` and `LocalFilesTest` hold the behaviour): the
  queue, a computer's item and a chapter are each synced before their rename and
  their folder after, and nothing kept is written with `writeText`. Written in wave
  65, and not yet compiled or run.
- `CheckWebViewTest` (phone only): read from the source, as `ListenerWiringTest` is:
  no bridge on a check's WebView, its profile before anything else, what it is
  refused.

- `AddressTest`: a host and a scheme typed in capitals come back lower case,
  the same origin `intentOrigin` gives, and `originOf` holds on its own output.
- `IntentAddressTest`: the given address's parser: a tailnet name, a LAN
  address and a domain; its port kept and its path dropped; `null` for a wrong
  scheme, a missing host, userinfo, and a port of 0 or above 65535 (`null` is
  the refusal, not a rewrite to the default port).
- `AttemptsTest`: the activity's two launch paths in order: a given address
  during the remembered probe keeps its address screen whether the probe answers
  or not. That `MainActivity` calls `Attempts` on both is read, not run: a JVM
  test cannot drive the Activity.
- `GivenTest`: the link-or-extra rule: an address not in the list asks; a
  shortcut's address does not, and one left behind by a forgotten server does;
  the intent's shape decides nothing; the plain launcher entry carries no
  address and someone else's link is not read; everything the parser refuses is
  refused even by a list that claims to know it; the list is asked about the
  origin, not the raw string; 80 characters is asked and 81 takes `#long=`.
  Three cases read the source: `MainActivity` asks this rule and writes no entry
  point of its own, the page takes every entry point the rule can name, and the page holds
  the same limit as the rule.
- `ServersTest`: the store: the migration of a device paired with one address (a
  list of one, opened, never asked to pair again), an add that never takes
  launch, the last used first and the not-answering screen's others, names,
  encode and decode as each other's inverse, an entry stored with its scheme's
  own port read back without it, as WebView's URL has it, a mixed-case entry
  read back lower case and found by its page's origin, an add typed in capitals
  stored lower case, two entries differing only in case folded to the one opened
  last with the names it lacked, forget down to the first screen, a server that
  moved, and the JSON the pages read. LOCAL: never a line in `servers`, `add`
  and `move` refusing it, its rename (a backslash and a tab in it kept) and
  emptying, launch order against the computers (never opened loses, opened
  last wins), `launch` (a new install into LOCAL, the TV with nothing into
  the first screen, the last used otherwise), `holds`, and `toJson` with
  and without it.
- `ShortcutsTest`: one per server, four at most, each link read back through
  `givenAddress`'s decoding and `Address.intentOrigin` to the same origin.
- `ForgetTest`: FORGET's cookie lines, one paired name per origin read from the
  table the server's spec reads too, another origin's pairing kept, and the
  paired page's name from its attribute or, for an older server, its first line.
- `FailedLoadTest`: every order WebView may report a failed load in, the app's
  next attempt ending a mark whose finish never came, and
  `FailedLoad.finish`'s decision.
- `BridgeGuardTest`: the guard: the asset page by its https URL, a known
  origin, one stored with its scheme's own port, one stored with capitals
  trusted on its lower-case pages, a scheme typed in capitals trusted without
  widening anything; refused: unknown origins, another port, the http/https
  twin, the asset page's `file://` URL and other `file://` pages. The asset
  host: a navigation to it with `#connect=`, `#add` or `#rename=` is refused, a
  frame's request for it is refused, the host is read case-blind, and a known
  or unknown server's page, or a URL that merely carries the host in a query,
  is not. Served only to a main-frame GET: a form `POST` to `ASSET#connect=…`, a
  lower-case `post` and a null method are refused, a main-frame `GET` served, a
  frame's `GET` refused, and no other host refused whatever its method. The
  token: a main-frame `GET` of the app's own `?t=…` URL (with any fragment) is
  served, and a tokenless `ASSET`, one with a wrong or extra query, a blank
  token and a token in the fragment are refused; `carriesAssetToken` on its
  own. The host when `java.net.URI` cannot parse the URL: `?x=|`, `?x={` and
  `#connect=|` refused at the navigation and the interception; every other
  spelling of the host a browser reads as it (capitals, userinfo before an
  `@`, a port, one trailing dot, `%2e`, a backslash, `https:` with one slash or
  none, a tab inside the name, a C0 control such as U+0001 or U+0000 at either
  end, the token's own URL behind one included, and a no-break space, an em
  space (U+2003) or U+3000 before it) refused too; and the host as userinfo, a
  longer or look-alike name, two trailing dots, the host in a path, query or
  fragment, and a `file:` path not. `hostOf` on its own.
- `MessageGuardTest`: `BridgeGuard.allowsMessage` over every origin-shaped
  input, as the listener delivers one: a third-party frame inside a known
  server's page refused, a known origin and `ASSET_ORIGIN` trusted only as the
  main frame, a host or scheme in capitals the same server, a path or trailing
  slash in place of an origin refused, the `file://` asset URL refused, and the
  opaque `null` no page at all.
- `BridgeMessagesTest`: the listener's dispatch with a real `PairingBridge`
  over `Servers` on an in-memory store. A third-party frame inside a known
  server's page (`https://ads.example`, not the main frame) asking every method
  (the card's `forget`, `servers`, `move`, `remember`, `probe`, `appDownload`
  and `open` among them) changes nothing and is answered nothing, and so is a
  sub-frame claiming the known server's or the asset page's own origin; the
  known server's main frame acts; a third-party main frame gets each guarded
  call's refusal (`[]`, `""`, nothing) and changes nothing; the asset origin and
  both known servers reach every guarded call; `open` and `welcome` still answer
  the main frame FORGET has just made unknown; `appUpdate` and `appCheck` are
  guarded (rule (a)); probe answers go to the asking frame, out of order; ids,
  no id, an unknown method and what is not a message; a missing argument; the
  listener never reads the top-level URL; the pushes' shapes; and every
  `@JavascriptInterface` method is a `PairingBridge.Call` and every call one.
  Dropping the main-frame check turns 2 cases red, dropping the per-method guard
  7 (with `PairingBridgeTest`), guarding `open` 2.
- `ListenerWiringTest`: what the pure rules cannot see, read from the source:
  one listener named `TsundokuTV` for `"*"`, each message through
  `BridgeMessages` with the frame's origin and main-frame flag, the reply
  through the frame's proxy; `addJavascriptInterface` only inside the branch
  for a WebView without the feature, which logs; the listener registered before
  every first load; nothing evaluated into the top page for the updater or a
  probe on the listener path; `CODE_FOCUS_JS` posting the keyboard as a
  message; and the asset page's head reading the form from the user agent, its
  client's transport and timeout the page client's.
- `PairingBridgeTest`: each guarded method called from an unknown page changes
  nothing, and from the asset page and a known server's acts; each guarded read
  from an unknown page reads `[]` or `""` and writes nothing, and from the asset
  page and a known server's reads the list, the server in use, the address, the
  prefix and the network; `forgetServer` refused answers `""`; `form` and
  `defaultPort` answer anyone; FORGET's `open` and `welcome` still answer the
  page it has just made unknown; `forget()` from a known server's page
  forgets every server, its own included; and the updater's `appUpdate`,
  `appCheck`, `appDownload` and `appInstall` refused to an unknown top page and
  reached from the asset page and a known server's (the fallback's rule (a)).
- `LeaveWindowTest`: two presses, the 2 s edge on each side, a doubled press at
  0 to 400 ms, a held one, a key or page change ending it, a same-URL
  `replaceState` not ending it, and an end or a press that arrives out of
  order. The paths into it are read, not run: it pins the source (the one
  `finish()`, `doUpdateVisitedHistory`, `repeatCount`, the manifest's flag).
  `BackTest` holds `Back.steps`, `Back.forLog` and the log line.
- `KeysTest`, `ScaleTest`, `ProbeTest`: the key mapping, the scale percent, the
  probe's manifest check.
- `FormTest` (each row of `Form.kt`'s table), `InsetsTest` (the padding in
  every combination, and which colours the band takes), `NetworkTest` (a
  carrier's 10.x never the home address).
- `VersionsTest`, `ReleaseCheckTest`, `UpdaterPlanTest`, `B64Test`: the
  updater's ([`UPDATES.md`](UPDATES.md)).

The browser specs, from the repository root (Playwright; [`TESTING.md`](TESTING.md)
has the projects). Every one that stands a bridge up installs the shared
stand-in, `tests/app-bridge-stub.ts`: the message transport, answering every
read late and out of order and hiding the methods as the injected object does,
except one case per caller family kept on the old JavaScript interface and
named for it (the bar's cell and FORGET in `tv-servers`, the updater in
`app-update`, a pairing in `tv-app-pair`). `tests/app-bridge.spec.ts` drives
the page client with the same stand-in in Node: replies out of order, an
unknown id, the 10 s bound, the old shape, no bridge, a push after the undo, and
an older server's own reads against the message object.

- `tests/tv-app-pair.e2e.ts`: the app's own page from the shipped asset file
  with a stand-in bridge: no real intent and no WebView. Each case opens the
  page and waits for `data-routed`, since the page reads the bridge before it
  draws; one pairs through the fallback WebView's interface. The first screen and
  the address screen: the mark on NEXT rather than the field (and on TYPE THE
  WHOLE ADDRESS one press down), the number keys typing into the field from
  there, the whole-address field staying visible, the first screen's step 01 and
  the not-answering screen's second reason keeping a friend's WI-FI remedy
  beside a Tailscale install's truth, and the first screen's steps grid ending
  above START. A `#connect=` address in the list shows neither the first screen
  nor the address screen and names what it is checking; a `#bad=` shows the band
  on the address screen, above the label and inside the frame, with the screen
  still usable, its hint and first line whole at a TV's 0.6 em monospace. The
  attempt rules: a refusal handed to a device on the not-answering screen stops
  its retry, so the band is still there past a 5 s tick and no probe for the old
  address is made; a typed probe in flight when a link's question arrives
  neither stores its answer nor leaves for `/pair/tv`, while the refused path
  into the address screen resets NEXT and the checking line; a probe in flight
  when a refusal arrives fails without replacing the band; a new attempt after a
  refusal clears the band and can still reach the not-answering screen; and a
  link after a refusal, once CONNECT is pressed and it answers, still remembers
  and pairs. Origins: a typed whole address with a path pairs at its origin, one
  with a query fails to the not-answering screen for the origin, and a scheme in
  capitals reads as its host on CHECKING and the not-answering screen. The
  question: `#ask=` calls neither `probe` nor `remember` until CONNECT, then
  each once; the mark starts off CONNECT; the line that shows the address
  follows the field under a remote's number key and under typing, and CONNECT
  probes what it shows; `#connect=` for an address not in the list asks; a
  non-http `#ask=` is refused; the entry loses its fragment (keeping the token)
  and a history step shows the first screen; the entry is replaced rather than
  added to, so from a page before it, back leaves the pair page and forward
  returns to it with no fragment and no second check, with either bridge (that
  case waits for `#connect` rather than `data-routed`, so it also runs, red, on
  the page from before the entry was replaced); the same link twice asks twice
  and another replaces it; a second link or the way out while
  CHECKING drops the late answer; CONNECT is not swallowed after a late answer
  and asks once if pressed twice; a failure reaches the not-answering screen and
  stores nothing until it answers; BACK saves nothing, and BACK while CHECKING
  drops a late answer or failure, with a server in use and with none (where the
  first BACK only toasts and CONNECT works again); BACK while a typed NEXT is
  checking drops it too, with no server (the address step back with what was
  typed, the mark on NEXT unless the user moved it, a second BACK the same, and
  NEXT again inside the 2 s window pairing once), from ADD A SERVER (the
  library opens, a late answer or failure changes nothing), from CHANGE THE
  ADDRESS (a late answer or failure moves nothing, and no not-answering screen
  comes up) and from THIS PHONE's PAIR → (the next START does not take the
  dropped answer); on a paused clock, CHANGE THE ADDRESS's new address failing,
  then the not-answering screen's TRY AGAIN failing too, and NEXT for the same
  address inside 2 s of that failure still checks it and moves the entry; a
  `#lost=` for an origin not in the list asks and probes nothing until CONNECT,
  while one in the list
  reaches the not-answering screen and its retry opens it; over 80 characters is
  refused through `#ask=`, `#connect=`, `#lost=` and `#long=` with the length's
  band, 80 exactly asks, and the band and an 80-character address fit a TV and a
  phone's column. The servers: the not-answering screen offers the others (each
  probed, answers landing out of order on their own rows, ↑ from TRY AGAIN
  reaching them, OK opening one; the frame at 48/500 and 580/332, buttons at
  416), and with one server is the plain not-answering screen; ADD A SERVER
  names who is here and BACK opens the library in use; an address already in the
  list opens without pairing, a new one is added and paired; on a paused clock,
  the address in the list opens a moment after its band, not at once, and
  nothing ends that wait but what should: BACK from ADD A SERVER (the library in
  use opens, the other never does) and from CHANGE THE ADDRESS (the address step
  back without the band, nothing opened, and NEXT again opening it), NEXT
  pressed again (it opens once, a moment after the last press), NEXT for a new
  address (that one is checked instead), TYPE THE WHOLE ADDRESS, and a link
  arriving as a hash change (its question stays up), while NEXT on the address
  in the list with another still checking drops that one, whose late answer or
  failure pairs nothing and brings no not-answering screen; a given address in
  the list, and the not-answering screen's server back, open its library; CHANGE
  THE ADDRESS moves the entry; the added screen and RENAME (from the added
  screen and from the library, saved, cancelled and emptied); and a bridge with
  no list is the page without servers.
- `tests/phone-app-local.e2e.ts` (phone project, its own viewports): LOCAL
  on a phone at 360 and 412 and a tablet at 800 × 1280, with a stand-in
  bridge answering as the phone app does. LOCAL alone (no cell, MORE's
  `1 · ADD A COMPUTER`, its row unprobed with the touch hint); in LOCAL with
  a computer (the cell `THIS PHONE` without `ON`, 14 px a side and at most
  112 px, the bar's cells side by side inside the screen with SELECT as
  MORE's first row, which starts selecting); in a computer's library (the
  cell names it, LOCAL first with what it holds and no ✓, every computer
  probed and LOCAL never, a tap opening it); LOCAL's options, RENAME, FREE
  SPACE → and the no-FORGET line; a renamed LOCAL; FORGET of the
  computer in use opening LOCAL; the tablet's `ON THIS TABLET` and its
  wording. The app's own page: the not-answering screen offering
  READ ON THIS PHONE above MOST LIKELY, never opening it by itself, a tap
  opening it, the empty and renamed wording, an APK list with no LOCAL
  unchanged, RENAME of LOCAL, the tablet's THIS TABLET, and `#welcome`
  reached from LOCAL's PAIR → (its words, BACK from the address screen to
  it and from it to LOCAL; an APK list with no LOCAL keeping the old words).
- `web/tests/local-start.e2e.ts` (`yarn run test:web`, Chromium): THIS
  PHONE's GET STARTED on the web build with the app stood in for
  (`tsundokuNative` and the pairing bridge): a new install's list, PAIR →
  calling `welcome`, MORE's `0 / 2` and `/start`, a repository added through
  it ticking 01, and a tab with no app keeping the web edition's list
  ([`ONBOARDING.md`](ONBOARDING.md), "This phone's own library").
  `tests/app-servers.spec.ts` and `tests/local-holds.spec.ts` drive
  `src/lib/app/servers.ts` and `local-holds.ts` in Node: the list's parse,
  names in both languages, the lines, and the fallback for an APK that
  refuses `servers('local')`.
- `tests/phone-app-keep.e2e.ts` (phone project): KEEP ON PHONE's screens
  with a stand-in keeper answering as `PhoneKeeper` does: the PHONE row's
  cells and sizes, NEXT and ALL's sheet asking the app to keep, the ↓ marks
  and REMOVE ALL, HIDE's line, no row in a browser, the KEPT shelf and ↓N,
  the queue's band, SETTINGS › 09's rows and REMOVE ALL, ON THIS PHONE's
  meter, COPYING, order, SELECT and REMOVE READ, and its empty and no-app
  states. `tests/keep-app.spec.ts` and `tests/keep-plan.spec.ts` hold the
  page's sums and words and the computer's plan.
- `LocalFilesTest`: THIS PHONE's own chapters on the disk (`LocalFiles`, in both
  flavours, since it is in `main/`): whole chapters listed and read by range; no
  path out of the folder, by `..`, a link, a backslash or a control character; a
  removal taking the folders it empties; a start dropping the `.part`s and a
  chapter of 0 bytes, which is never listed or counted (these two cases written in
  wave 65, not yet compiled or run); a name too long for the disk.
- `KeepQueueTest`: the queue's rules without a device: pick order, an item
  kept only once whole and never queued twice, the limit and the 2 GB
  reserve as a wait with nothing kept going, three tries with backoff, gone
  (a 404) final at once and TRY AGAIN, THE FILE CHANGED as a re-copy with the
  old copy kept until the new is whole, a series kept whole taking what is
  added, PAUSE saved, MOBILE DATA's choices and COPY NOW ON DATA, removing,
  hiding, STOP AND REMOVE, the `keepState` and `keepList` answers, the
  settings, the save, and a plan with an unsafe file name refused.
  `PairingBridgeTest` and `BridgeMessagesTest` hold the `keep*` calls' guard,
  their later answers and `keepSweep`'s depth.
- `tests/tv-servers.e2e.ts`: the web half in the `tv` project with a stand-in
  bridge: no SERVERS row without the bridge; MORE's SERVERS row with one server;
  SERVERS' order, mark, probes and frame; a server's options and FORGET with its
  0.6 s; forgetting the one in use and the last; a refused FORGET changing
  nothing, and FORGET of the one in use pressed twice opening the next once and
  never the first screen; the layout telling the app, and only the app, the
  server's name; MORE's TO LINK row reached by keys. The bar's cell: none
  without the bridge, with an APK without `servers`, with five kinds of answer
  that are not a list of servers, with two of which none is in use, or with one;
  two put the one in use after the wordmark, the device's name first, the
  server's own without one, a long one clipped (a 200 px cell, 124 px of name, the rules, `ON`
  in the second ink); ↑ reaches it, OK opens SERVERS on the one not in use, MENU
  and BACK climb as from MORE, BACK closes onto the cell; OK on the one in use
  closes onto the cell; FORGET leaving one server takes the cell away and the
  mark to MORE; a rename shows when MORE closes and on a reload, not before;
  MORE opened again while SERVERS is still leaving gives focus back to MORE;
  `EM` in Portuguese; right after a switch, the cell and SERVERS name the page's
  own server and FORGET acts on the right one; a server not named yet shows its
  name on the first library. MORE › SERVERS' own read landing after BACK is
  dropped, and a second FORGET while the first answer is still out forgets
  once. With every `servers` answer held until the case lets it go:
  a late answer draws the cell when it lands, an older answer landing after a
  newer one is dropped, one landing after the library is left changes nothing, a
  bridge that throws or answers non-JSON draws no cell, a late refused read
  draws none, and a bridge that never answers leaves the page cell-less with its
  grid drawn and MORE opening.
- `tests/tv-pair.e2e.ts`: the computer's `/pair/tv` at 960×540 with no pointer:
  every band clearing the label and the six cells, a wrong code spending a try,
  the right one landing on the paired page, five wrong ones burning it.
- `tests/tv-pair-origins.e2e.ts`: two servers of its own, `ORIGIN` on
  `tsundoku.test:<port>` and a browser resolving that name to 127.0.0.1, so one
  jar holds both (the WebView's shape), each server's `Date.now` moved by a file
  the spec writes: an expired code made new on `/pair/tv` and paired, a used one
  kept for ✓ USED's 2 minutes then made new, a code that runs out while the code
  screen is up, a burned one kept burned past its 10 minutes; the paired page's
  `data-paired-name` read by `PAIRED_JS` taken out of `MainActivity.kt`; and two
  servers on one host each staying paired after the other pairs and after FORGET
  on the other, and a jar holding only the old name staying paired and moved.
- `tests/pairing-tv.spec.ts`: the six digits: once, 10 minutes, five wrong
  tries burn it, every answer of the state machine; the tailnet path, the rule
  that draws the DEVICES block only where that cookie opens (never with no
  `ORIGIN` or a loopback one), and the friend branch's refusal of a paired
  cookie off Wi-Fi.
- `tests/pairing-origins.spec.ts`: `pairedCookie` over the shared table
  (localhost, IPv4, IPv6, a tailnet name; legal cookie names; on its own
  output), `readPaired`'s move from the old name and what it leaves alone, and
  the report scrub of every paired name.
- `tests/settings-devices.e2e.ts`: the DEVICES block on two token installs of
  its own, with and without a tailnet `ORIGIN`, and a code a device spends while
  SETTINGS is open. `tests/friend-wifi.e2e.ts`: the Wi-Fi panel's FOR THE APP
  digits beside the browser's QR, under THIS COMPUTER'S ADDRESS, and its
  measurements. `tests/friend-tailnet.e2e.ts` and `tests/tv-devices.e2e.ts`
  (the TV's `Android TV · app` label) follow SETTINGS' words.
- `tests/app-ua.spec.ts`: the user agent, `appDevice`, and the DEVICES label
  and cell.
- `tests/fullscreen.spec.ts`: when the readers and the player offer FULL, and
  when they must not (an installed app, the Android app).
- `tests/phone-app-pair.e2e.ts`: the app's own pages with the phone app's
  user agent (`TsundokuApp/`) and a stand-in bridge, at 360×780, 1280×800,
  800×1280 and 780×360, with the layout's measurements, the pinned buttons
  riding a shorter viewport (the keyboard), mobile data, the colour told to the
  app, and the TV's words unchanged under a TV's user agent.
- `tests/phone-pair-route.e2e.ts`: `/pair/tv` as the phone app, the code screen
  on a phone and a tablet and the paired page reached with a seeded paired row,
  never spending the six digits the TV's specs pair with.
- `tests/phone-app-reader.e2e.ts`: the reader asks for the band and gives it
  back, its top bar reaches up through a 32 px band with its contents below it,
  and the bottom bar hugs the edge; in a browser the top bar is 64.
- The three phone specs run once, in the `phone` project (`PHONE_ONLY`,
  `playwright.config.ts`); each sets its own viewport. `tests/text-zoom.e2e.ts`
  is the 130% check, in the same project.
- `tests/release-apk.spec.ts` runs the release script ([`RELEASE.md`](RELEASE.md)).
