# The Android edition (planned)

**Nothing here is built, and nothing here is measured yet.** This document is
the plan for turning the phone and tablet app into a self-contained reader in
the way Mihon is one: the library on the phone, extensions running on the
phone, and no computer needed. Today the app is a WebView around a server
somewhere else ([`ANDROID.md`](ANDROID.md)). It was written on 2026-11-29,
before any spike, so every claim about Android that has not been tried is
marked as one to check. Update this document as each part is built or proven
wrong.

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
the app's Kotlin side
  ├── the engine: Mihon and Aniyomi extensions loaded as Android code
  ├── the network: the app's own HTTP client and cookie jar
  ├── a real android.webkit.WebView, for WebView extensions and Cloudflare
  └── files: downloaded chapters kept as real files in the app's storage
```

## What carries over, and what is replaced

| Piece            | The web edition                                 | The Android edition                                                   |
| ---------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| The server       | SvelteKit's server in a worker of the tab       | the same, in the WebView                                              |
| The database     | SQLite (WebAssembly) on OPFS                    | the same, first; a native SQLite behind the bridge only if OPFS fails |
| The engine       | tsundoku-engine in CheerpJ, in a worker         | a native engine in the app, speaking the same contract                |
| The network      | the fetcher, a browser extension                | the app's own HTTP client; nothing to install                         |
| Cloudflare       | the visitor passes the check in a tab of theirs | a real WebView, the way Mihon passes it                               |
| Downloaded files | not there yet                                   | real files in the app's storage                                       |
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
  its repositories and keeps them under their SHA-256. To check: since
  Android 14, a file loaded as code must be read-only, so the app marks each
  APK read-only before it loads it.
- **The `/image/` and `/video/` proxies**: bytes through the source's own
  client, with its interceptors, and the video proxy's manifest rewriting.

**Worth finding out before writing it:** whether tsundoku-engine's routing
(`EngineRoutes`, which the fork already moved out of the socket server for the
browser target) and its method dispatch can become a module that the app
depends on, compiled against the real `android.jar` instead of
AndroidCompat's stubs. If it can, the three targets share one implementation
of the contract and cannot drift apart. If it can't, the Android engine is a
second implementation, and the contract's tests have to run against both.

**Trust.** An extension loaded into the app runs with the app's permissions
and can read its files, the library database included. That is Mihon's model
too. On the desktop, the engine is a process of its own. Running extensions in
a separate Android process (`android:process`) would keep that separation,
but costs a second hop for every call. Decide this when the engine is built.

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
- **To measure in the spike:** base64 costs a third more bytes and at least
  one copy each way. A reader that fetches a 1 MB page through it may be too
  slow. If it is, the app answers image bytes on a reserved path of its own
  origin through `shouldInterceptRequest` instead, and only the small calls go
  over messages.

## The library on the phone, and the computer's

**This is the owner's decision, and it is open** (c1191, "Android edition: is
the phone's library its own, or the computer's?"). Three
ways:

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
the connection fails") overlaps this. Its design needs a local database, an
offline library page and local files served to the reader, which the Android
edition has as its starting point. Read c843 again against this document
before building either one, so that the phone does not get two local
libraries.

## What waits on Node

The web edition lists what still reaches Node-only code
([`WEB-EDITION.md`](WEB-EDITION.md), "What the proof found" and "The thin
path"). The same list applies here. The difference is that the app has a
native side that can stand in for some of it:

- **Novels.** The LNReader plugin host is a Node child process. Sandboxed
  scripts in a worker, as the web edition runs a site's JavaScript, are one
  way. A second WebView with no access to the app's storage is another.
- **Anime and video**: what needs ffmpeg (downloads, remuxing). The engine's
  `/video/` proxy is native here.
- **OCR** (`scripts/ocr.ts`, a child process) and the image statistics that
  `sharp` gives the server.

Manga comes first. Every other kind says it is not there yet, politely, the
way the web edition does (c1151), until its part arrives.

## The TV

The TV flavour stays as it is: a WebView around a server. A TV is not where a
library is kept, its WebView can be years old (`minSdk` is 23 for old TV
boxes), and the remote's ten-foot layout is already served from the
computer. The Android edition is the `mobile` flavour's.

## The spike: what it has to answer

It is one card (c1190, "Spike: the web edition's build running inside the
phone app's WebView, server and SQLite included"), and it decides whether the
rest goes ahead. On the Galaxy Z
Fold6 and the Xiaomi Pad 5 (LineageOS's own WebView), the two devices
[`ANDROID.md`](ANDROID.md) already names:

1. **The web build served from the APK's assets** by `WebViewAssetLoader`,
   with its service worker registered and in control. To check: a service
   worker's own requests go through `ServiceWorkerControllerCompat`'s client,
   not the WebView client's, so both have to serve the assets.
2. **The server worker opens SQLite on OPFS** (`opfs-sahpool`, which needs a
   dedicated worker's synchronous file handles), climbs every migration, and
   still has the library after the app is closed and opened again.
3. **How long until it is ready**, on a first start and a later one, beside
   the desktop's 4.4 s and 1.2 s.
4. **One round trip over the bridge**: a small call, and a 1 MB body, timed.
5. **One Mihon extension, loaded privately**, answering its popular list
   through the bridge.

A failure in 1 or 2 is a no for this plan as written: the server would then
need a different home, such as Node on Android, which is a much larger
undertaking. Parts 3 to 5 decide speed, not whether it works.

## The order, after the spike

1. The native engine and network, for manga.
2. Downloads to real files, and reading them offline.
3. The local library beside SERVERS, as the owner decides above.
4. Novels, then anime and video.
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
