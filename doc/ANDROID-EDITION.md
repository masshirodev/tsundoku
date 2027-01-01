# The Android edition (in progress)

**The first two slices are built: THIS PHONE in SERVERS (c1195, 2026-12-07),
on top of the spike's engine, which merged with it, and a new install opening
it (c1196).** The phone and tablet app now has its own library, LOCAL, as
the first row of SERVERS ([`ANDROID.md`](ANDROID.md), "This phone's own
library"), and a new install lands in it, empty, with its own GET STARTED
([`ONBOARDING.md`](ONBOARDING.md), "This phone's own library"). A computer's
chapters can be kept on the phone as files (KEEP ON PHONE, K1, c1197) but are
not yet read offline, and a release with it is still to come ("The order, after
the spike", below). LOCAL's own chapters download to files and read with no
network ([`OFFLINE.md`](OFFLINE.md), "Downloaded on this phone"; c1284). The spike proved the plan on an emulator and on the
Galaxy Z Fold6; the Pad 5 is still to try. This document is the plan
for turning the phone and tablet app into a self-contained reader in the way
Mihon is one: the library on the phone, extensions running on the phone, and
no computer needed. Today the app is a WebView around a server somewhere else
([`ANDROID.md`](ANDROID.md)). It was written on 2026-11-29; the spike ran on
2026-11-30 ("The spike", below). A claim about Android that has not been
tried is still marked as one to check. Update this document as each part is
built or proven wrong.

The app keeps everything it does today. Its list of servers, pairing and its
own updates stay. A local library is added beside them, not in their place.
The TV flavour stays a thin client (below, "The TV").

## Why it is within reach

Three things already built do most of the work:

- **The server already runs without a computer.** The web edition
  ([`WEB-EDITION.md`](WEB-EDITION.md)) runs SvelteKit's own server, with every
  route's `load` and action unchanged, in a dedicated worker of a browser tab.
  SQLite runs there too, in its WebAssembly build, on the browser's private
  file storage (OPFS). The app's WebView is a Chromium too, so the same build
  can run inside the app. That is not a second app to write. It is a third
  place to run one codebase, after the self-hosted server and the tab.
- **The app already serves its own pages from an https origin.**
  `WebViewAssetLoader` serves the pairing page at
  `https://appassets.androidplatform.net` ([`ANDROID.md`](ANDROID.md), "The
  app's own page"). A service worker and OPFS both need a secure origin, and
  that one is one.
- **The engine's contract is narrow on purpose.** tsundoku asks the engine
  for a handful of methods, `/image/` and `/video/`
  ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "API reference"), so that the
  engine stays replaceable. On Android it is replaced with one that runs the
  extensions natively.

## Shape

```
the app's WebView, on the app's own https origin
  │  the web edition's build, served from the APK's assets
  ▼
service worker → the leading page → server worker
  │                                 (SvelteKit's server, SQLite on OPFS)
  │  fetch(ENGINE_URL), and the network the fetcher gives a tab
  ▼
a web message to the app (WebViewCompat.addWebMessageListener)
  ▼
the app's Kotlin side, in the app's process
  ├── the network: the app's own HTTP client, for the server and novel plugins
  ├── a WebView for a site's browser check, shown to a person when it needs one
  ├── files: downloaded chapters kept as real files in the app's storage
  │
  │  a socket pair a call (Crossing), the way there handed over by binder
  ▼
the process `:engine` (EngineService)
  ├── the engine: Mihon and Aniyomi extensions loaded as Android code
  ├── its own HTTP client and cookie jar, a check's clearance in it
  └── a WebView folder of its own, for WebView extensions
```

Before Android 9 there is one process, the app's, with all of it ("Trust", below).

## What carries over, and what is replaced

| Piece            | The web edition                                 | The Android edition                                                   |
| ---------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| The server       | SvelteKit's server in a worker of the tab       | the same, in the WebView                                              |
| The database     | SQLite (WebAssembly) on OPFS                    | the same, first; a native SQLite behind the bridge only if OPFS fails |
| The engine       | tsundoku-engine in CheerpJ, in a worker         | a native engine in the app, speaking the same contract                |
| The network      | the fetcher, a browser extension                | the app's own HTTP client; nothing to install                         |
| Cloudflare       | the visitor passes the check in a tab of theirs | a real WebView, the way Mihon passes it ([`ANDROID.md`](ANDROID.md))  |
| Downloaded files | a file each in the browser's storage, manga     | real files in the app's storage, fetched by the app, manga            |
| CheerpJ credit   | a row in SETTINGS › 07 — BROWSE                 | not shown: no CheerpJ                                                 |

The screens do not change. They do not know which server answers them in the
web edition, and they would not know here either. What the web edition already
learned stays true: a first visit reloads once to come under the service
worker, a plain form post goes through `use:enhance`, and there is no
server-rendered HTML ([`WEB-EDITION.md`](WEB-EDITION.md), "What the proof
found").

## Why the engine is native, not CheerpJ

The web edition proves that the engine can run in CheerpJ. On Android that is
the wrong way to run it, for five reasons:

- **Speed.** In CheerpJ a page of a site that an extension parses takes about
  5 s of Java, and the engine answers one call at a time
  ([`WEB-EDITION.md`](WEB-EDITION.md), "The engine" and "Measuring"; c1139). A
  phone's CPU is slower than the workstation the 5 s was measured on.
- **CheerpJ's licence ties it to the CDN.** The free Community licence requires
  the runtime to be loaded from `cjrtnc.leaningtech.com`. Bundling it in the
  APK counts as self-hosting, which Community does not include. An app whose
  engine can't start offline isn't self-contained.
- **No dex2jar.** On the desktop, extensions are APKs converted to JVM bytecode,
  and the conversion is the likely cause of Toonily's and Toonily.me's search
  crash ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Limits"). Android runs
  the dex as written.
- **No AndroidCompat.** The desktop engine gives extensions stand-ins for
  Application, SharedPreferences, Looper, WebView and the rest. On a phone they
  get the real classes they were written against.
- **A real WebView.** Extensions that use `android.webkit.WebView` get one,
  with no Chromium 111 download, no Xvfb and no unsandboxed renderer. Mihon's
  way of passing Cloudflare works there: open the URL in a WebView, wait for
  `cf_clearance`, take the cookies and the user agent, then retry. The desktop
  engine still can't do that and leans on FlareSolverr.

What a native engine still has to provide, because Mihon's app provides it to
its extensions:

- **The Injekt graph extensions look things up in**: `Application`,
  `NetworkHelper`, `Json`, `ProtoBuf` and the rest, matching Mihon's and
  Aniyomi's app modules. A missing entry is a silent runtime failure. MANGA
  Plus and `ProtoBuf` showed that on the desktop
  ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Why a fork").
- **The two source APIs**: Mihon's tachiyomix 1.6 and Aniyomi lib 14–16, as
  tsundoku-engine carries them.
- **Loading.** Mihon loads extensions two ways: installed as packages of their
  own, or private, an APK kept in the app's storage and loaded through a class
  loader. Private fits tsundoku, which already downloads extension APKs from
  its repositories and keeps them under their SHA-256. Since Android 14, a
  file loaded as code must be read-only, so the app marks each APK read-only
  before it loads it (the spike does; loading a writable one was not tried).
- **The `/image/` and `/video/` proxies**: bytes through the source's own
  client, with its interceptors, and the video proxy's manifest rewriting.

**The engine's code is shared** (c1192, 2026-11-30). tsundoku-engine has an
Android target (its `doc/FORK.md`, "The Android target"), and the phone app
compiles the engine's own routes, dispatch (`EngineRoutes`, `DalvikHandler`,
`MihonInvoker`), proxies and source APIs unchanged, from the engine's
checkout beside this repository (the Gradle property `tsundoku.engine.dir`;
the build fails, saying so, without one; a worktree finds it through
`~/projects/worktrees/tsundoku-engine`, a link to the checkout). The Android
target replaces only what is the desktop's: the dex2jar loader, the headless
Chromium, the network client, the preference screen's AndroidCompat
additions, and the listener. Its `AndroidEngine` is the browser target's
`BrowserEngine` on the real Android, so the three targets answer the contract
with one implementation.

**How the server reaches it.** Inside the app, the tab hands the server
worker an engine port whose other end is the app (`appEngine`,
`web/app-bridge.js`), in the web edition's place for CheerpJ, and the engine
is ready as the app starts (about 0.2–0.7 s on the emulator). The app passes
each call on to the engine's process, and its answer back ("Trust", below). Calls
to the app are plain text, never JSON (`"<id>\u0001<op>\u0001<arg>…"`): JSON-escaping
a megabyte of base64 made a round trip several times slower than the body
itself.

### Trust

**The engine and every extension run in an Android process of their own**
(decided by the owner on 2026-12-14; `android:process=":engine"`,
`EngineService`). On the desktop the engine is a process of its own too; in Mihon
it is the app's.

**What that keeps from an extension**: the app's cookie jar. A WebView an
extension makes, and `CookieManager` asked from its code, have a folder of their
own (`WebView.setDataDirectorySuffix`, `app_webview_engine`), so neither finds the
sign-ins of the computers the app is paired with. Its code no longer shares the
app's memory either, and an extension that ends its process ends no page and no
copy of a computer's chapters. Seen on an emulator with the made-up extension's
**Made Up Jar**: with a pairing cookie in the app's jar, both ways found it when the
engine ran in the app's process, and neither does now, with the cookie still there.

**What it does not keep**: the app's files. Both processes are one app to Android,
with one user id, so an extension's code can open any file of the app's: the
library's database, the downloaded chapters, and **the WebView's own cookie file,
`app_webview/Default/Cookies`, with the sign-ins in it**. Made Up Jar opens that
file and finds the pairing cookie's name there, and its value is in it in plain
text. So an extension written to steal a sign-in still can. One that uses a
WebView or asks the cookie manager as extensions do no longer comes by one.
Closing the files as well would take an isolated process or an app of its own,
where Mihon's extensions, which use the app's storage, settings and network, would
not run as they are.

**Accepted, and said instead** (the owner's choice of 2026-12-14, `c1359`'s
option 1). An extension is a program the reader chose to install, and closing the
files would take the isolated process the paragraph above says Mihon's extensions
would not run in. So the app does not try: it says so where a repository is added.
The found band of EXTENSIONS › REPOSITORIES, on every edition, carries one line
before ADD: AN EXTENSION IS A PROGRAM · IT CAN READ WHAT THIS APP KEEPS ON THIS
DEVICE, YOUR SIGN-INS TO PAIRED COMPUTERS INCLUDED · ADD ONLY REPOSITORIES YOU TRUST
(an LNReader repository's says a plugin is a program too, whose sandbox is not a
wall; [`BROWSE.md`](BROWSE.md), "REPOSITORIES"). HELP's 03 › EXTENSIONS AND
REPOSITORIES says the same in prose, in both languages. A stolen sign-in is ended
from the computer, with one exception each way
([`WIFI.md`](WIFI.md), "Signing in over Wi-Fi" and "Limits", where the check and
its spec are):

- **A pairing** (the cookie a code's link or a TV's digits set) ends at once, copies
  included, when SIGN OUT is pressed on the phone's row in SETTINGS › 08 — DEVICES:
  the copy's next request is refused.
- **A phone that paired and never opened the computer's library after** has no row
  there to sign out until it does.
- **A sign-in made with the password** (typed into a computer's `/login` in the
  app's WebView) is not a pairing: SIGN OUT leaves it, and only changing the
  password, or the token on a token install, ends it.

On Android 8 and 8.1 there is no separate process at all (above); the line is the
same there.

What the app's process answers the engine's, an extension can ask too, and it is
three things (`CheckAsk`): open a site's browser check, whether somebody is there,
and note that a person was missed. The check's page goes only where `CheckRules`
lets it, and its answer is the site's own cookies, never one of tsundoku's
(`Passage.passed`).

**Android 8 and 8.1 (API 26 and 27) have none of this.** There a second process
could not have a WebView folder of its own: it would share the app's, cookies and
all. So the engine stays in the app's process (`engineApart`), and an extension's
WebView still shares the app's cookie jar. Nobody has seen that path run: only an
Android 14 image is installed here. On it, `LocalEngine.warm` and every call
answer and never throw: a start that failed, or a page closed while the engine
starts, is an `ERR` the page reads as an engine that is down, where before either
would have ended the app. That fix and its JVM tests are written and not yet
compiled or run (they wait on the workstation's Gradle run), and not seen on a
device; [`ANDROID.md`](ANDROID.md)'s Device checks have the walk, "THIS PHONE on
Android 8", not walked.

**Calls.** Each is a socket pair of its own (`Crossing`), because Android's binder
has about 1 MB for all of a process's calls and an APK or a slice of video is
more; only one end of the pair goes by binder. Texts cross as UTF-8 with their
length first.

**The engine ending.** Android may end either process. A call the engine had is
answered `ERR the engine stopped`, at once, since the socket closes with the
process; it is not sent again, because a source may have been asked to sign in or a
setting written. A call it never had goes to the next engine, once. The next call
starts another (`EngineHolder`), which loads its extensions from the APKs it kept.
What went with the old one: the clearances of passed checks, and the addresses of
pages and video it had handed out, which are asked for again. The app ending leaves
the engine's process for a while, and the app's next start finds it and goes on with
it. So a start that failed inside that process (a full disk) is not kept for its
life: the call that met it answers `ERR the engine did not start`, and the next call
starts the engine again (`StartOnce`, on a thread of its own, so an interrupted
caller never cuts it). A call nobody waits for any more (LOCAL's page closed, or the
app ended) is interrupted in the engine's process and ends at its next step: a wait
at once, a read of a site blocked on its socket only at OkHttp's two-minute limit.
Both, and their JVM tests, are written and not yet compiled or run (they wait on
the workstation's Gradle run), and neither is seen on a device.

**What it costs**, on an emulator (Android 14, 4 cores, a debug build, the computer
busy): the same calls from LOCAL's page, over the bridge both times, the two APKs
in turn, three rounds each. Times in ms.

| Call                                      | Each round | Median before | Median after     | Worst before | Worst after |
| ----------------------------------------- | ---------- | ------------- | ---------------- | ------------ | ----------- |
| Small (`GET /capabilities`)               | 199        | 6.8, 7.0, 7.6 | 11.3, 11.7, 11.0 | 40           | 37          |
| 1 MB to the engine                        | 59         | 79, 76, 84    | 129, 125, 120    | 152          | 215         |
| 0.75 MB to the engine, and 1 MB back (\*) | 59         | 582, 595, 582 | 692, 711, 676    | 938          | 931         |

(\*) An error that repeats the call's own words, so most of its time is the engine
writing a stack trace: read the difference, not the time.

So a small call costs about 4 ms more, and a megabyte sent about 50 ms more. The first
call after the engine's process ended took 470 to 620 ms, the process's start in it.
Memory: the app's process had 130 MB before and has the same now (PSS), and the
engine's has 36 MB beside it.

**An update to this loses one thing, once**: what an extension's own WebView had
stored, such as a sign-in to a site, was in the app's WebView folder, and the new
one starts empty. The extensions, their settings and the library stay.

## How the server knows it is LOCAL

Inside the app the build is the web edition's, so `__WEB_EDITION__` says
`web` there as it does in a tab. Where LOCAL differs (its GET STARTED, so
far), the server asks `edition()` (`src/lib/server/edition.ts`): the tab
that starts the server worker names it `tsundoku-local` when the app's
native side, `tsundokuNative`, is there (`web/boot.js`; the app injects it
on LOCAL's origin only), and `web/process.js` turns that name into
`TSUNDOKU_EDITION=local` before any server code runs. A name rather than a
message, because a worker has its name before its first line, so no request
can be answered before the server knows. A self-hosted server never reads
the variable.

## The bridge

The server worker cannot talk to the app directly. As in the web edition, it
reaches the outside through the page that leads it. The web edition sends
`ENGINE_URL` over a `MessagePort` to the engine's worker
(`web/engine-port.js`). Here, the other end of that port is the app.

- **The transport is `WebViewCompat.addWebMessageListener`.** It tells the app
  each message's `sourceOrigin` and whether it came from the main frame. The
  pairing bridge already runs on it (c549; [`ANDROID.md`](ANDROID.md), "The
  bridge and its guard"): one listener for `"*"`, each message decided by
  `BridgeMessages`, which refuses every sub-frame and asks
  `BridgeGuard.allowsMessage(origin, isMainFrame, known)` of a main frame's
  guarded call. That rule is the one here too, narrowed: only the app's own
  origin, main frame only. A WebView without the listener falls back to the
  JavaScript interface for pairing; the engine has no such fallback to offer,
  so this edition needs a WebView that reports `WEB_MESSAGE_LISTENER`.
- **The frame is the web edition's** (`web/engine-frame.js`): a request is
  text plus a base64 body, an answer is a status, headers and base64. The
  engine side and the network side would use the same frame, as they do in
  the tab.
- **Measured in the spike, on the emulator:** a small round trip takes
  0.35–0.95 ms, and a 1 MB body as base64 (1.4 million characters, there and
  back) 32–50 ms, once 124 ms on a fresh install. That is fast enough for
  pages to go over messages. If a phone proves it is not, the app answers
  image bytes on a reserved path of its own origin through
  `shouldInterceptRequest` instead, and only the small calls go over
  messages.

## The library on the phone, and the computer's

**Decided by the owner on 2026-11-30** (c1191, "Android edition: is the
phone's library its own, or the computer's?"): the app stays a wrapper as
well. SERVERS lists the computers it knows plus a **LOCAL** entry, selected
by default, which is the phone's own library (way 1 below); a server is a
computer's library, as today. Sync (way 2) is not decided and is not needed
for this. What LOCAL looks like in SERVERS and in the bar's server cell was
designed in the `android-local` handoff and built in c1195 ([`ANDROID.md`](ANDROID.md),
"This phone's own library"). A new install opens LOCAL (c1196): its empty
library is GET STARTED for the phone, a repository, then an extension, and a
computer to pair, whose PAIR → is the app's first screen. The three ways
that were weighed:

1. **Its own library, as Mihon has.** The phone's database is the phone's,
   and the SERVERS list still opens a computer's library in the same app.
   This is the simplest by far. Moving a series between the phone and a
   computer needs a way that does not exist yet: tsundoku reads a Mihon
   backup ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)), but writes no backup of
   its own that another install can import.
2. **A copy of a computer's library that syncs.** Progress, shelves and
   ratings flow both ways. The web edition has no sync either ("Accounts and
   sync: the library lives in one browser only"), so this is a project of its
   own: conflicts, hidden series, deletes.
3. **Both:** its own library first, sync later, for those who want it.

The recommendation is 3: build 1 first, and keep the schema's identities
(series and chapter ids, the reading log in
[`READING-LOG.md`](READING-LOG.md)) such that 2 can be added without a
migration that rewrites them.

**c843** ("Android app: keep chapters on the phone, as real files, for when
the connection fails") overlapped this, and was split so the phone does not
get two local libraries: its offline library page is LOCAL's, and its files
are KEEP ON PHONE's (c1197, K1), kept by the app beside LOCAL, not in it.
What the computer's chapters are on the phone is the queue's
(`filesDir/kept/`), and reading them offline is K2.

## What waits on Node

What reaches Node-only code waits here as it does in a tab, and what each edition
lacks is one table: [`PARITY.md`](PARITY.md). The difference is that the app has a
native side that can stand in for some of it:

- **Novels**: a plugin runs in a worker of the WebView, inside a sandboxed frame with
  no way onto the network ([`NOVELS.md`](NOVELS.md), "The browser host"), and its
  requests go through the app's client, which refuses a private address
  ([`ANDROID.md`](ANDROID.md), "What a novel plugin may reach").
- **Anime and video**: an episode plays through the engine's native `/video/` proxy,
  2 MB at a time ([`ANIME.md`](ANIME.md), "In a tab and on THIS PHONE").
- **A chapter's files** are the app's to fetch and keep ([`OFFLINE.md`](OFFLINE.md),
  "Downloaded on this phone").
- **A file of the reader's own**: OPEN A FILE gets the phone's own file sheet
  (`onShowFileChooser`; [`ANDROID.md`](ANDROID.md), "Choosing a file"), and OPEN FILES
  and a phone's OPEN A FOLDER its sheet for several files, so a reader's CBZs and EPUBs
  come in as in a tab. A `webkitdirectory` input gets Android's folder sheet, walked by
  the app, but its files carry no relative path, so the page names that folder `Folder`
  (`TREE_NAME`, `src/lib/web/folder.ts`) and its files sit flat at its top
  ([`WEB-FOLDER.md`](WEB-FOLDER.md), "The mount"). Written in wave 65, not compiled or
  run.
- **A file the page saves** (SAVE THIS LIBRARY, SAVE A REPORT, a highlight's `.MD`,
  SAVE CLIP) goes to the app a piece at a time and on to Android's own "save to" sheet,
  from THIS PHONE's page and from a paired computer's, which has a door of its own for
  the six save calls alone ([`ANDROID.md`](ANDROID.md), "Saving a file"). On a paired
  computer's page SAVE CLIP's MP4 goes this way (`saveBlob`); THIS PHONE makes no MP4,
  and its SAVE CLIP is a plain link to the clip as kept, taken as any `download` link is
  ([`WEB-EDITION.md`](WEB-EDITION.md), "Saving a file").

None of them has been seen on a device.

## The TV

The TV flavour stays as it is: a WebView around a server. A TV is not where a
library is kept, its WebView can be years old (`minSdk` is 23 for old TV
boxes), and the remote's ten-foot layout is already served from the
computer. The Android edition is the `mobile` flavour's.

## The spike

c1190 ("Spike: the web edition's build running inside the phone app's
WebView, server and SQLite included") decides whether the rest goes ahead. Its
code was on the branch `spike/android-edition`: a second launcher entry in
the phone app, TSUNDOKU LOCAL (`LocalActivity`), that served `build-web/` from
the APK's assets, logged what it measured under the tag `tsundoku-spike`, and
ran extensions natively (`ExtensionHost`). The branch merged with c1195
(2026-12-07), and `LocalActivity` went with it: LOCAL is now served inside
the one `MainActivity` by `LocalHost` (mobile flavour), opened from SERVERS,
and logs under `TsundokuLocal`. The debug build keeps the suffix `.spike`
(`dev.masshiro.tsundoku.app.spike`) so it still installs beside the released
app.

**Run on 2026-11-30, on an emulator only**: Android 14 (API 34, x86_64), its
WebView 113.0.5672.136, 4 cores, 2 GB, and a software GPU. Every time below is
from that emulator and says nothing yet about a phone; the Galaxy Z Fold6 and
the Xiaomi Pad 5 (LineageOS's own WebView) are still to run it (c1190's
steps). A failure in 1 or 2 would have been a no for this plan as written,
since the server would then need another home, such as Node on Android.

1. **The web build, served from the APK's assets, works**, service worker
   included. It is served at `https://local.tsundoku.invalid` (`LocalSite`),
   an origin of the app's own that can never resolve, so a request the app
   misses fails instead of reaching a real host. Found on the way:
   - The service worker's own requests go to
     `ServiceWorkerControllerCompat`'s client, not the WebView client's, so
     both answer them.
   - Android's asset packager drops every folder whose name starts with `_`
     (aapt's default `<dir>_*`), which is SvelteKit's whole `_app/`: 334 of
     993 files reached the APK until the app set its own pattern.
   - Nothing of `WebViewAssetLoader` is needed: the app answers the whole
     host itself, falling back to `index.html` as `web/serve.js` does.
2. **The server worker opens SQLite on OPFS**, climbs every migration, writes
   (a shelf, through `?/newShelf`), and still has it after the app is killed
   and started again, three times. `navigator.storage.persisted()` answers
   false and the quota is 3.7 GB: the storage is the app's own data, cleared
   with it or with an uninstall, so the web edition's KEPT row and its
   "the browser may clear this" band are wrong here and must say so instead.
3. **Ready in 4.4 s on a first start and 2.5–3.7 s on a later one**, counted
   from the activity's creation, beside the desktop's 4.4 s and 1.2 s from a
   tab's opening; the first screen is drawn 1.2–2.4 s after that. Most of a
   later start, about 2 s, passes between loading the page and starting the
   server, and where it goes is not yet known (the emulator's software GPU
   may be most of it). Measure on a phone before optimising.
4. **The bridge**: as "The bridge" says above, 0.35–0.95 ms a small call and
   32–50 ms for 1 MB.
5. **Three Mihon extensions run natively, end to end**, from
   `files/extensions/`: their popular list, the first series' chapters
   (through `getMangaUpdate`, as `MihonInvoker` asks for them; tachiyomix
   1.6 extensions answer the old `getChapterList` with
   `UnsupportedOperationException`), and one chapter's pages:

   | Extension    | Load  | Popular     | Chapters       | Pages       |
   | ------------ | ----- | ----------- | -------------- | ----------- |
   | Weeb Central | 9 ms  | 32 in 1.4 s | 1,200 in 5.7 s | 57 in 0.4 s |
   | MangaDex     | 94 ms | 20 in 0.7 s | 25 in 0.2 s    | 19 in 0.5 s |
   | Mangahere    | 15 ms | 70 in 1.7 s | 422 in 3.4 s   | 19 in 2.8 s |

   MangaDex is one extension with 62 sources; Mangahere's page list runs the
   site's script in QuickJS. In CheerpJ each page of a site that an extension
   parses took about 5 s ("Why the engine is native", above).

**What a host needs to give extensions, found by running them** (each was a
failure until it was there):

- **Libraries Mihon's app ships**: OkHttp 5 with its Brotli, Zstd,
  DNS-over-HTTPS and logging modules; jsoup; RxJava 1; Injekt (from JitPack);
  kotlinx.serialization's JSON, its okio streams and ProtoBuf; coroutines;
  androidx.preference; Jackson's annotations; NanoHTTPD (Aniyomi's
  extension-run server); and `app.cash.quickjs:quickjs-android`, which
  extensions call directly.
- **Two interceptors, found by their class names.** Extensions refuse a
  client without a `CloudflareInterceptor` and a `UserAgentInterceptor` in it
  ("… must be present in default client"). The spike's Cloudflare one passes
  every request through; the app's own now solves a challenge in a WebView, as
  Mihon's does ([`ANDROID.md`](ANDROID.md), "A site's browser check").
- **Mihon's User-Agent rule, not the desktop's.** The engine's interceptor
  puts the client's User-Agent over an extension's own, since tsundoku sends
  one with every call. On Android, MangaDex then answered 403. Mihon lets an
  extension's own stand and gives a request with none the WebView's.
- **`minSdk` 26, as Mihon's.** Below 24 the build rewrites library
  interfaces' default methods into helper classes, and an extension compiled
  against the real interfaces fails (`AbstractMethodError` in
  kotlinx.serialization's `GeneratedSerializer`). The TV flavour keeps 23;
  only the phone flavour moves.
- **The six files that are the desktop's own**, each with an Android version
  in the spike: the network client (no FlareSolverr, its cache in the app's
  cache folder), the JavaScript engine (QuickJS for Android), the two
  interceptors above, the Injekt module, and `BuildConfig`. The other 65
  compiled unchanged from the engine's checkout.

**On the Galaxy Z Fold6** (2026-11-30: Android 17, WebView 157, on mobile
data), one start of a process with the service worker already installed:

- Ready in 1.2 s and the first screen at 1.8 s from the activity's creation,
  where the emulator took 3–4 s: as fast as a desktop tab.
- The bridge: 0.65 ms a small call, 29 ms for 1 MB.
- Mangahere and MangaDex end to end, in the emulator's times or better
  (Mangahere's popular list 1.3 s, its script-run page list 3.0 s; MangaDex
  0.5–1.8 s a call).
- **Weeb Central could not be reached**: "Unable to resolve host
  weebcentral.com". Brazilian carriers block such sites in their DNS; the
  same site answers at home. Mihon's answer is a DNS-over-HTTPS setting, and
  the Android edition needs one too: OkHttp's DoH module is already in the
  app.

**Later runs on the Fold6** (2026-11-30, the builds with the engine):

- Later starts ready at 0.57–0.60 s, first screen at 1.2–1.4 s.
- The app's engine starts in 17–25 ms (0.2–0.7 s on the emulator).
- The bridge with plain-text calls: 0.8–0.9 ms small, 36–43 ms for 1 MB.
- **An APK update's first start runs the old build.** The second run, the
  first after installing a new APK, stalled at the measurement: the service
  worker had answered with the build it kept, which had no app bridge. The
  app now compares the page's build with the one it carries
  (`_app/version.json`) and drops a stale one (the worker unregistered, the
  page loaded again; the library is in OPFS and stays): seen on the next
  start, "stale build …, the APK carries …", ready again 0.7 s later. The
  edition keeps this: an app update must never start on the last version's
  pages.

**The fetcher's place is the app's** (found on the phone, 2026-11-30). Adding
Keiyoushi in the app failed: the address its README gives,
`https://github.com/keiyoushi/extensions/raw/repo/index.pb`, redirects to
`raw.githubusercontent.com`, and the redirect carries no cross-origin
permission, so the WebView's own fetch refused it, where the web edition's
fetcher extension would have carried it. The spike now sends the server's
site requests to the app (`web/app-bridge.js`, numbered calls so several run
at once; `NativeFetch`, OkHttp), answered in the web edition's text frame,
and the repository adds with its 1,723 listings. An extension then installs
(its APK is downloaded and kept), but browsing a source says the engine is
not answering: the native engine is not yet behind `ENGINE_URL`, which is
the first step after the spike.

**A file leaves by the app too.** LOCAL's page can't download: SAVE THIS LIBRARY
sends its file over the same numbered calls, and the app asks Android where it goes
([`ANDROID.md`](ANDROID.md), "Saving a file").

**The engine's sources are generated sources** (c1194). The spike copied the
engine's files into the build with a Sync task, added the folder as a Kotlin
source folder and hung the copy on `preBuild`; Kotlin's incremental
compilation once missed a file that copy wrote (`AppInfo`, found as a
`NoClassDefFoundError` at run time until a full rebuild). Now
`android/app/build.gradle.kts` registers one copy per phone variant through
AGP's variant API (`androidComponents.onVariants`, `addGeneratedSourceDirectory`,
a task whose output is a `DirectoryProperty`), so AGP picks the folder
(`build/generated/java/sync<Variant>EngineSources`) and records the task as
the producer of those sources, and the Kotlin compile tracks them as inputs.
They are added as the variant's **java** sources, not `sources.kotlin`: the
Kotlin plugin (2.2.20, with AGP 8.13) compiles every `.kt` in the java
folders but does not read a generated folder added to `sources.kotlin`, and
the compile then has none of the engine's classes. The web edition's build
(`build-web/`, the assets under `web/`) is registered the same way, as the
variant's generated assets. Checked by adding a class to one copied file and
a new file to the engine's Android target: the incremental build (8 s)
recompiled them and both classes were in the phone APK's dex, and removing
them took them out again.

An extension installed while the app had no engine keeps its failure until
TRY AGAIN.

**Not tried in the spike:** a source behind Cloudflare, image bytes through a
source's own client (`/image/`), anime, a WebView extension, the engine's
dispatch layer, and anything on a real phone. Since then, on an emulator and with
a made-up extension and site (2026-12-12, c1286): a source behind a check, its
pictures through its own client, and a source that reads its list in a WebView
all work, and still do with the engine in a process of its own (2026-12-14). A
real site's check has not been tried, nor an episode.

## The order, after the spike

1. The native engine and network, for manga. **Done on the spike's branch
   (c1192)**: Keiyoushi added, MangaDex installed, browsed with covers, a
   series opened and a chapter read on tsundoku's own screens, on an
   Android 14 emulator. On the Fold6 too (2026-11-30): a repository
   added, extensions installed, browsing, a series and reading all work;
   MangaDex is slow to load there as on the PC (the source), Weeb Central quick. Merged with LOCAL in SERVERS (c1195,
   2026-12-07); the engine's sources are generated sources through AGP's
   variant API (c1194, above), the cleanup it waited on.
2. Downloads to real files, and reading them offline. **K1 is built
   (c1197, 2026-12-07)**: KEEP ON PHONE in a computer's library copies
   chapters, books and episodes into the app's storage as files, in one queue
   that outlives the app, run by a `dataSync` foreground service; the series'
   PHONE row, the KEPT shelf, SETTINGS › 09 — THIS PHONE and ON THIS PHONE
   (THIS PHONE's FREE SPACE → opens it) ([`OFFLINE.md`](OFFLINE.md), "Kept on
   the phone"; [`ANDROID.md`](ANDROID.md), "KEEP ON PHONE"). **LOCAL's own
   chapters are too (c1284)**: they go through the same queue, from their own
   sources, and the reader opens them with no network. Still to come: reading
   offline what was kept from a computer (K2).
3. The local library beside SERVERS, as the owner decided above. **Its first
   slice is built (c1195)**: THIS PHONE as SERVERS' first row, its options
   and RENAME, the bar's cell in both libraries, launch reopening it, and the
   not-answering screen offering it. **Its second (c1196)**: a new install
   opens it, empty, with GET STARTED for the phone and PAIR → to a computer;
   the server knows it is LOCAL by its worker's name (below, "How the server
   knows it is LOCAL"). Still to come: its FROM ‹computer› rows once series
   are kept from a computer.
4. Novels, then anime and video. (Done online: c1281 and c1282. Keeping them is
   still to come.)
5. A release with it. The APK grows by about the web build's size: the
   client's 11 MB and the server's 5.3 MB, minified, and SQLite's WebAssembly.
   The app's own updates ([`UPDATES.md`](UPDATES.md)) carry it as they carry
   any version.

## Licences (not legal advice)

The extensions are other people's and stay outside the APK, as they do on the
desktop. Mihon's extension loading is Apache-2.0, and code taken from it keeps
its notice. tsundoku-engine is MPL-2.0. If a module of it ships in the APK, the
source of its MPL files has to be available, as it already does for the
desktop bundle ([`DISTRIBUTION.md`](DISTRIBUTION.md), "Licences"). CheerpJ is
not in the APK.
