# Updates

How an install learns of a new version and installs it, and where releases
are published. Never automatic: tsundoku looks and says so; the user presses
UPDATE.

## Where releases live: dl.tsundoku.masshiro.pro

A folder on a server, served read-only by a plain file server (Caddy's
`file_server browse`), at its own subdomain because the address is compiled
into every install (`UPDATES` in `ops/release/launcher/plan.ts`), so it has to
outlive any other change to the site. Not GitHub releases: the host only has
to serve files, and an install trusts none of them without the release key
(below).

```
tsundoku-releases/
  latest.json             the signed announcement every install checks
  latest -> 2026.10.30.4/ moved by publish
  2026.10.30.4/           written once, never rewritten
    tsundoku-win-x64.exe        unversioned names: latest/<name> is a lasting link
    tsundoku-win-x64.zip
    tsundoku-linux-x64.tar.xz
    flaresolverr-3.4.6-win-x64.zip, flaresolverr-3.4.6-linux-x64.tar.gz
    tsundoku-app.apk  tsundoku-tv.apk   2026.11.05.1 and older have neither
    SHA256SUMS  README.txt
```

`latest.json` and `latest/` are sent `no-cache`; a version folder
`immutable`. **The lasting download link** is
`https://dl.tsundoku.masshiro.pro/latest/tsundoku-win-x64.exe`.

## The release key

`latest.json` is `{ "manifest": "<JSON as a string>", "signature": "<base64>" }`:
an ed25519 signature over exactly the manifest's bytes, so nothing has to agree
on how JSON is spelled. The manifest names the version, its date, the notes a
user reads, and each file's name, size and SHA-256
(`src/lib/server/update-manifest.ts`).

- The private key is `~/.config/tsundoku/release-signing.pem` on the machine
  that publishes (mode 600; `TSUNDOKU_SIGNING_KEY` points elsewhere), and
  nowhere else but its backup. Its public half, raw, is `RELEASE_KEY` in
  `update-manifest.ts`, in every build.
- An install refuses a `latest.json` whose signature isn't that key's, and an
  installer whose size or SHA-256 isn't the manifest's. The host only serves
  files; it is never trusted to choose them. Someone who took over the host
  could withhold an update, never push one.
- **Losing the key** means no install can verify a new release: every user
  would install the next one by hand, from a build carrying a new key. So it
  is backed up off the machine, as one line (`base64 -w0
~/.config/tsundoku/release-signing.pem`), in the secrets store but in a
  folder of its own (`release`, secret `RELEASE_SIGNING_KEY`), because
  `yarn run secrets:pull` copies the store's top level into the app's `.env`,
  where a signing key has no business ([`SECRETS.md`](SECRETS.md)).
- Not code signing: SmartScreen still warns on a first install. An update
  from inside tsundoku doesn't see that warning, since the installer was
  downloaded by tsundoku, not a browser (no mark of the web).

## Publishing

```sh
git tag release/2026.10.30.4
git push origin release/2026.10.30.4
yarn run release 2026.10.30.4
ops/release/android-apk.sh 2026.10.30.4     # both apps, from the tag, with the keystore
ops/release/smoke.sh 2026.10.30.4           # writes out/<v>/.smoked when every platform passed
$EDITOR ops/release/notes/2026.10.30.4.txt  # what a user reads: a few plain lines
yarn run release:publish 2026.10.30.4       # --dry-run signs and checks, uploads nothing
```

`publish` (`ops/release/publish.ts`) refuses a version smoke.sh didn't pass
whole (its `.smoked` mark), one rebuilt since it did, one without notes, one
without both release-signed APKs, and one already on the host. It
hard-links the files under their published names, signs `latest.json` and
opens it with the builds' public key (a mismatched key would publish a release
nobody can install), rsyncs the folder to
`<TSUNDOKU_RELEASE_HOST>:<TSUNDOKU_RELEASE_DIR>/.<v>.part` over SSH (defaults
`vps` and `tsundoku-releases`), renames it into place, points `latest` at it,
and only then writes `latest.json`. Last, it fetches `latest.json` and every
file back over https (`TSUNDOKU_RELEASE_URL`, the release host by default), as
an install will.

## On an install

On only where the launcher sets `TSUNDOKU_UPDATES` (the release host) and the
build's version is a release's (`YYYY.MM.DD[.N]`): a development build is not.
`TSUNDOKU_UPDATES=off` in the data folder's `.env` stops it looking.

- **Looking** (`src/lib/server/updates.ts`): at most once a day, on any page
  load, without waiting for the answer; SETTINGS looks if the last check is
  over an hour old, and CHECK looks now. One GET of `latest.json`: the host's
  log sees the address, nothing else is sent. **The last answer is kept**:
  `<data>/update-latest.json` holds the signed text as the host sent it and
  when it came, written whole (a temp file, then a rename), and beside
  `updates/` rather than in it, since the sweep below empties that folder. A
  start reads it back through the same signature check, so a file that is cut
  short, edited, or signed by a key this build doesn't hold counts as nothing
  kept and says nothing to the page. The daily and hourly limits therefore
  outlive a start. Only an answer is written: a failed look keeps the last good
  one on offer and shows its error for as long as this start lasts, and the
  next start, knowing only the last answer, may look again (someone who
  started offline is not made to wait a day). A version kept that isn't newer
  than the one running, as after an update, is never offered.
- **Saying so**: a modal on the library (below, "Told on entry"), and one
  band, TSUNDOKU <v> IS OUT, until SETTINGS is opened (`tsundoku.update.seen`
  in the browser). SETTINGS > 08 — DEVICES > UPDATES shows the version
  running, when it last looked, and what's new.
- **UPDATE** (Windows, installed by the installer: the launcher passes
  `TSUNDOKU_INSTALLED=1` when `uninstall.exe` is beside it): the server
  downloads the installer into `<data>/updates/<v>/`, checks its size and
  SHA-256 against the signed manifest, and starts it on its own, `/S
/RELAUNCH`. The installer stops tsundoku (as any update does), replaces the
  program, and starts the new one with `--no-browser`; the tab that pressed
  UPDATE polls `/api/updates` and reloads once the new version answers.
  Installers already run are deleted at the next check.
- **DOWNLOAD** everywhere else (Linux; Windows from the zip): the version's
  archive, and the steps (unpack beside, start the new one, delete the old).

## Told on entry

A new version is also a **modal on the library**,
`src/routes/UpdateModal.svelte`. Its words and rules are `src/lib/updates.ts`;
the run it starts is `src/lib/update-run.svelte.ts`, the same loop SETTINGS'
UPDATE runs, so the two can't differ.

- **Where**: only the library, where the band was: someone opening a
  bookmarked chapter isn't stopped mid-read. Only where updating works (the
  layout's `updateOffer`), and never over the home Wi-Fi (`locals.via` is
  `lan`): the computer updates, not the phone. A phone over Tailscale does see
  it; UPDATE there still updates the computer.
- **When**: on the first library page of any start after a look has found
  the version, because a start knows what the last look found (above).
  The look itself doesn't wait for its answer, so the first page after a
  look finds something new can't say so: the next open, or the next load in
  the same run, does. **That includes the very first start**: with nothing
  kept, its first page shows nothing. **LATER** (and Escape, and the scrim)
  snoozes it for a day, not the whole version, for that version, in that
  browser (`tsundoku.update.later`); the note under it says ASKED AGAIN
  TOMORROW, SETTINGS can still update at any time, and a newer version asks
  at once.
- **What it says**: the version, `RELEASED 2 NOV · 182 MB · SIGNED BY
TSUNDOKU'S RELEASE KEY`, the notes a line each, UPDATE → / LATER. On Linux
  and the zip, DOWNLOAD ↓ and the three steps, with the same note under its
  buttons as the install variant.
- **UPDATE, in the modal**: Downloading (a 4 px bar and the count; HIDE puts
  it away and the library's band counts, `UPDATING · 41%`, with SHOW),
  Installing, Opening again (the tab waits, with a clock), then the reload. A
  failure says nothing was changed, with TRY AGAIN. After the reload the
  library says `UPDATED TO <v>` once (`tsundoku.update.done`), with ✕.
- **The band** `TSUNDOKU <v> IS OUT` stays as it is, until SETTINGS is
  opened.

**Not tested end to end**: the modal needs a release-dated build and a
manifest signed with the release key, which no test holds and none should.
`tests/updates-client.spec.ts` covers when it asks, every line it says and
the UPDATE loop (old server, nobody, the new one; a failure; a refusal);
the Windows smoke test covers the server's side. Checking it by eye needs a
dated build and a scratch-signed manifest.

## The Android apps

The phone and tablet app and the TV app are sideloaded, so nothing else
updates them; they update themselves from the same host and the same signed
`latest.json` ([`ANDROID.md`](ANDROID.md)).

- **Published with every release.** `ops/release/android-apk.sh <version>`
  builds both beside the bundles, release-signed; `release:publish` refuses a
  version without them, or with a `-debug` one (a debug-signed APK can't
  update an installed app, whose certificate is the keystore's). They go up
  as `tsundoku-app.apk` and `tsundoku-tv.apk`, in the manifest under
  `files.android.app` and `files.android.tv`, size and SHA-256 signed with
  the rest. **The lasting link** for a first install is
  `https://dl.tsundoku.masshiro.pro/latest/tsundoku-app.apk` (and
  `tsundoku-tv.apk`); it answers 404 whenever the version published last
  carries no APKs, because `latest` is whichever that is.
- **Looking** (`Updater.kt`): on launch at most once a day, never for a
  build whose version is no release (a local `1.0.0`), and when asked. One
  GET of `latest.json`, with a user agent of `tsundoku-app/<version>`.
- **Trust, as on a computer** (`ReleaseCheck.kt`): the manifest's ed25519
  signature checked against the same release key (`net.i2p.crypto:eddsa`,
  since Android 6 has no ed25519; a JVM test reads `RELEASE_KEY` out of
  `update-manifest.ts`, so the two copies can't drift), and the APK checked
  against the signed size and SHA-256 before anything installs it.
- **Newer** is the release-version order, and a dev build counts by its date
  (`2026.11.05-dev2` is offered `2026.11.05.1` and later). Android's
  `versionCode` is the date version as YYYYMMDDNN (`Versions.code`, and the
  same rule in `app/build.gradle.kts`), so every release is newer to the
  installer than the one before.
- **Installing** is Android's PackageInstaller. Android 8 and later ask once
  to allow installs from tsundoku (the app opens that switch and installs when
  you come back), and Android shows its own "Update this app?" the first
  time. From Android 12, an app that installed itself may update without
  asking again (`USER_ACTION_NOT_REQUIRED`). Never silent the first time:
  only an app store can be.
- **Saying so** is the web app's: the bridge gives the page `appUpdate`
  (the version running, the phase, the release on offer), `appCheck`,
  `appDownload` and `appInstall`, every one of them guarded: only the app's
  own page and a known server's main frame reach them (`ANDROID.md`, "The
  bridge and its guard"). That `appUpdate` and `appCheck` are guarded is the
  owner's decision on c549 (2026-11-05, option (a): what the device knows is
  its user's): refused, `appUpdate` answers `""`, which the page reads as an
  app with no updater, and `appCheck` does nothing, which also keeps an
  unknown page from making the app ask the release host again and again
  (`Updater.check` refuses only while a check is in flight). Every change is
  pushed to the page that read `appUpdate`: a `{"kind": "update", "state"}`
  message through that frame on the message listener, or
  `window.tsundokuAppUpdate(state)` into the top page, while the guard trusts
  it, on a WebView that falls back to the JavaScript interface. The page asks
  through `src/lib/app/bridge.ts`, which speaks an APK from before the
  listener too, so an old APK still draws the band that updates it. It reuses what the computer has rather
  than drawing anything new: a THIS APP row under SETTINGS' UPDATES, and the
  library's modal for the app, the same `UpdateModal.svelte` given `app`.
  `src/lib/app/update.svelte.ts` is the page's one copy of the state,
  connected by the layout, so a browser (no bridge) and an app too old to
  update itself (no `appUpdate`) draw nothing. `connect()` awaits the state; a
  change pushed before that answer lands wins over it, and nothing lands after
  the layout has gone. The app's LATER is its own
  (`tsundoku.app-update.later`), a day, for that version, and the computer's
  offer goes first if both are out. A failed **check** ends in the same
  `error` phase as a failed update and keeps the release it last read, so the
  modal says UPDATE FAILED only after UPDATE was pressed here. A cancelled
  Android prompt comes back as an offer. The modal is a focus scope, since
  this is the one way it reaches a TV: a remote lands on UPDATE, and BACK is
  LATER.

## Tests

`tests/update-manifest.spec.ts` (signatures, tampering, malformed manifests,
version order), `tests/release-plan.spec.ts` (what the launcher passes),
`tests/updates-client.spec.ts` (the modal's rules and words, and the UPDATE
loop), `tests/updates-restart.spec.ts` (what a start knows: the layout's first
load, a file that doesn't open, a failed look, the limits, the sweep, the
atomic write). On Windows, `ops/release/smoke/windows-update.ps1` runs in every
release's smoke test: the test VM plays the release host on loopback
(`serve-dir.mjs`), offering a pretend 9999.01.01 whose installer is the one
under test, signed with the real key (`fake-update.ts`); tsundoku finds it,
UPDATE downloads, checks and runs it, and tsundoku must come back by itself on
the same data.

The Android apps': `tests/app-update.spec.ts` (the state the page reads, the
modal's phases), `tests/app-update.e2e.ts` and `tests/tv-app-update.e2e.ts`
(THIS APP, the library's offer, UPDATE through HIDE and Android, a failure and
a cancelled prompt, and a remote on a TV) against the shared stand-in bridge,
`tests/app-bridge-stub.ts`, on the message transport, with one case on an old
APK's JavaScript interface; `tests/app-bridge.spec.ts` (the updater over the
page client: the read awaited, a push heard first winning, nothing after the
undo, `""` and no answer as no updater). On the app's side,
`ReleaseCheckTest`, `VersionsTest`, `UpdaterPlanTest` and `B64Test`, and the
guard on `appUpdate` and `appCheck` in `BridgeMessagesTest` and
`PairingBridgeTest` ([`ANDROID.md`](ANDROID.md), "Tests").

## Limits

- **Updating in place on Linux**: there, UPDATE is a download and steps.
- **An Android app on a computer that has not updated** draws no update band
  once the app itself is new enough to have the message listener: that
  computer's pages look for `TsundokuTV.appUpdate`, which the listener's object
  does not have ([`ANDROID.md`](ANDROID.md), "Limits"). The computer's own
  update fixes it; the app's own check still runs on launch, once a day.
