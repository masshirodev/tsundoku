# The website: tsundoku.masshiro.pro

One static page that says what tsundoku is, shows it, and gets a Windows or
Linux install running. It is built here, in `site/`, from the signed release
manifest, and deployed by a GitHub workflow.

## Commands

```sh
yarn run site            # build site/build/ from the live latest.json
yarn run site:serve      # look at it: http://localhost:42150/
yarn run site:test       # unit tests, then the page in Chromium (desktop and phone)
yarn run site:captures   # retake the figures (below); commit what changes
```

`yarn run site --manifest file.json --offline` builds from a saved
latest.json with no network at all (FlareSolverr's sizes are then left out
rather than guessed). The browser tests build that way, from
`site/test/fixtures/latest.json`, a real latest.json saved from the download
host: it is signed by the release key, so it opens exactly as the live one does.
It is from a release without Android apps, so it has no `files.android` and the
browser run covers the page without app rows. The app rows are covered by
`site/test/page.test.ts`, which renders a manifest with `files.android` signed
with a key of the tests' own (`readRelease(text, key)`), never the release key.

## What is where

| Path                                                                | What                                                                    |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `site/build.ts`                                                     | The build: reads everything below, writes `site/build/`.                |
| `site/lib/data.ts`                                                  | Pure: opening latest.json, sizes, dates, escaping, tokens, font picks.  |
| `site/lib/page.ts`                                                  | The page's HTML. Copy lives here.                                       |
| `site/src/site.css`                                                 | The page's CSS.                                                         |
| `site/src/order.js`                                                 | Which download a visitor sees first: shared by the page and the tests.  |
| `site/src/site.js`                                                  | The only script: theme, and the visitor's system.                       |
| `site/captures/`                                                    | The figures, committed, with `captures.json` (sizes for `<img>`).       |
| `site/captures.config.ts`, `captures-db.ts`, `test/captures.e2e.ts` | How the figures are taken.                                              |
| `site/test/`                                                        | Unit tests (`*.test.ts`, `node --test`) and `site.e2e.ts` (Playwright). |
| `.github/workflows/site.yml`                                        | Build and deploy.                                                       |

`site/` sits outside both suites' globs on purpose: vitest takes
`tests/**/*.spec.ts` and the app's Playwright takes `tests/**/*.e2e.ts`
(TESTING.md), so neither collects the site's files, and the site's own
configs collect nothing of the app's. Like `scripts/` and `ops/`, `site/` runs
under Node's type stripping and isn't in svelte-check's tsconfig; ESLint and
its own tests cover it, and `yarn run check` type-checks it with
`tsc -p site/tsconfig.json`, `checkJs` over `site/src/*.js` included.
`site/src/globals.d.ts` names what the build inlines above `site.js`.

## What the build reads, never types

- **The release.** `latest.json` from dl.tsundoku.masshiro.pro, opened with
  `openManifest()` (`src/lib/server/update-manifest.ts`) and the release key
  in every build, exactly as an installed copy opens it. A signature that
  doesn't verify, a missing download, or a host that doesn't answer **stops
  the build**: the page never offers a file the release key didn't sign for,
  and never goes out without a release. Version, date, notes and each file's
  size come from the manifest; the links are `latest/<name>`, which
  `ops/release/publish.ts` keeps pointing at the newest release, so a page
  built a day late still downloads the newest.
- **The Android apps** are in the same signed manifest, under
  `files.android.app` and `files.android.tv`. A row is drawn only for an app
  the manifest carries, with its signed name, size and SHA-256; a manifest
  without them is not refused, because older releases have none, and the page
  is then built with no app row, so a link is never drawn to an APK the
  release did not publish.
- **FlareSolverr.** It isn't in the signed manifest, so its version comes from
  `ops/release/versions.json`, read through `readPins` (`ops/release/pins.ts`),
  which stops the build on a pins file a release build would refuse, and its
  sizes from a HEAD request to `latest/`.
- **The colours.** The `:root` and `[data-theme='light']` custom properties of
  `src/lib/styles/colors.css`, copied into the CSS, plus the same light block
  under `prefers-color-scheme: light` (the app decides by its cookie; the
  site follows the system until the visitor chooses). The site's CSS uses the
  app's own token names (`--surface-page`, `--text-prose`, ...), and every
  colour on the page is one of them.
- **The fonts**, self-hosted: IBM Plex Mono 400/500 from IBM's complete build
  (it has ← and →; `src/lib/styles/fonts-mono.css` says why), Plex Sans Latin
  400/500, and Plex Sans JP only in the Fontsource chunks that hold 積ん読,
  the page's only Japanese (three chunks a weight).
- **Sizes** are whole megabytes of 1024², the number Windows' Explorer shows
  for the file once downloaded.

Every published asset is named `name.<10 hex>.ext` after its content
(captures, fonts, icons, CSS, script), so the web server can serve them as
immutable and only `index.html` (and `version.json`) needs revalidating.

## The visitor's system

The HTML as built is the no-JavaScript page: Windows, Linux, macOS, then any
app rows, in that order, nothing tagged, the Windows installer on the accent
(most people are on Windows), the hero button `↓ DOWNLOAD`, no theme button
(it is added by the script, so without it there's no dead control). The page
is one document that the script reorders, so the no-JavaScript state is
literally the HTML; there is no `<template>` per system. `site.js` then:

| Visitor | Rows                                                               | Tagged YOUR SYSTEM    | Accent                        | Hero button            |
| ------- | ------------------------------------------------------------------ | --------------------- | ----------------------------- | ---------------------- |
| Windows | Windows, Linux, macOS, then any app rows                           | Windows               | the installer                 | ↓ DOWNLOAD FOR WINDOWS |
| Linux   | Linux, Windows, macOS, then any app rows                           | Linux                 | the tar.xz                    | ↓ DOWNLOAD FOR LINUX   |
| macOS   | macOS, Windows, Linux, then any app rows                           | macOS                 | none: nothing is theirs       | ↓ DOWNLOAD             |
| phone   | the phone app (if any), the TV app (if any), then the desktop rows | the phone app, if any | the phone app, else installer | ↓ DOWNLOAD             |
| iOS     | the desktop rows, then any app rows                                | none                  | the Windows installer         | ↓ DOWNLOAD             |
| TV      | the TV app (if any), the phone app (if any), then the desktop rows | the TV app, if any    | the TV app, else installer    | ↓ DOWNLOAD             |

A release without `files.android` has no app rows at all. A phone and an iOS
device also get the band above 04's rows ("ON A PHONE?"); a TV does not.

An iPhone, iPad or iPod is `ios`, never `phone`, even though it gets the band
and the same line about needing a computer: both APKs are Android's, so an app
row never leads, is tagged YOUR SYSTEM or takes the accent for it, and the
Windows installer keeps the accent. 06's lead says the app is Android's, so an
iOS reader is not offered it.

`navigator.userAgentData.platform` where Chromium offers it, else the user
agent. Android says Linux in its user agent, so phones are checked first; an
iPad asking for the desktop page says Mac, and its touch screen gives it away
(also `ios`). An Android television has no dependable "is a TV" flag, so the
names TV browsers use (`Android TV`, `Google TV`, `Fire TV`, `AFT…`, `BRAVIA`,
`SHIELD`) make it a TV, and an Android tablet without one stays a phone, which
the phone app serves too. The rules are `site/src/order.js`, one copy for the
page and the tests.

The Android rows (ANDROID and ANDROID TV) use the desktop rows' own
name/body/note markup, so 04 keeps its shape; their buttons, sizes and SHA-256
come from the manifest. 06 and the phone band name the app under the same
condition. The install line (allow installs from the browser; on a TV, a USB
stick or a downloader app) is plain text in each row.

## Theme

Dark (Graphite / lime) or light (Paper / ink) follows the system, in CSS. The
header's cell reads `/LIGHT` or `/DARK`, the app's own search commands, sets
`data-theme` on `<html>`, and is remembered in `localStorage` (guarded: a
private window that refuses storage just doesn't remember). Each figure is
captured in both palettes and CSS shows the one in force; the two reader
figures are dark only, as the reader is.

## Copy and layout

- **Numbers** are whatever the signed manifest says: version, sizes, date.
  Notes are one paragraph per line of the manifest's `notes`.
- **IMPORT** says "your Mihon downloads and EPUBs in the library folder", not
  "CBZ files and EPUBs": a CBZ is only imported as a Mihon (or Hentoid)
  download (IMPORT-FORMATS.md), never as a loose file.
- **FlareSolverr's size** in its prose is the measured one ("about 311 MB",
  as its buttons say), not README.txt's "about 330 MB", which is the same file
  in decimal megabytes; two numbers for one file on one page read as a mistake.
- **Between phone and desktop.** The layout is drawn at 1440 and 390. Below
  1080px the header's six anchors don't fit, so they go (the phone's header);
  below 900px the hero, WHAT IT DOES and STARTING IT stack, and the figures go
  two up. Below 600px is the phone layout.
- **The help line**, the footer's slot and the last row of IF SOMETHING GOES
  WRONG, is `DEFAULT_HELP` in `site/lib/page.ts`: "Ask whoever gave you
  tsundoku." (README.txt's own answer).
- `site/test/site.e2e.ts` pins the layout's measurements: header 56/48px,
  gutters 24/16px, the 1200px column, hero 5fr/7fr, look 10fr/7.2fr/7.2fr,
  the 380px stills column, 160px feature labels, 220px download names, 48px
  and 44px step numbers, 120px data labels, the footer's 1:2:1:1, 44px
  controls and 48px hero buttons.

## Captures

`yarn run site:captures` builds the app, seeds a fresh library into a scratch
folder (on `/mnt/hdd2/tmp` when it exists, since `/tmp` can be RAM, and
removed afterwards), serves it, and takes the six figures with Playwright at
device scale 2, as WebP, with their sizes in `captures.json`. They're
committed: a deploy never boots the app, and a figure that changes shows up as
a reviewable diff. Retake them when a screen they show changes.

The figures are captures of the seed library as it is, not drawings: its real
titles, progress and chapters, its striped covers, its AniList linking band.

| Figure  | Screen                | Device           | Palettes |
| ------- | --------------------- | ---------------- | -------- |
| FIG. 1  | Library               | desktop 1440×900 | both     |
| FIG. 2  | Series (Frieren)      | tablet 800×1280  | both     |
| FIG. 3  | Library               | phone 412×915    | both     |
| FIG. 4  | Reader, controls up   | phone 412×915    | dark     |
| STILL A | Long strip (a manhwa) | phone 412×915    | dark     |
| STILL B | History               | phone 412×915    | both     |

Phone captures are 412×915, the full screen of the phone, not the e2e `phone`
project's Pixel 7 viewport (412×839). FIG. 1 on a phone is the desktop
capture cropped from the right to 1190/900, which is exactly the library
without its 247px sidebar.

**Nothing hidden ever reaches a figure.** The seed has a hidden Hentoid root
of doujinshi (`src/lib/server/fixtures.ts`, `HIDDEN_TITLES`). Reveal is never
turned on, and every shot is refused if a hidden title, the word HENTOID or
HIDDEN, or the word DOUJIN is anywhere in the page. `site/captures-db.ts`
readies the scratch database first, and only that one (it refuses any path
that isn't a capture run's):

- it clears the sample description every seed series carries ("Development
  sample. ... Hentoid has none ..."), which is right for development and
  wrong on a public page; the series screen then draws as it does for any
  series without one;
- it moves the seed's one visible doujin (Hoshi no Umi no Tabibito) into the
  hidden root, so the library figures name no doujinshi.

Both change the data the app shows, never the picture of it.

## Deploy

`.github/workflows/site.yml` runs on a push to main that touches the site (or
the colours, the manifest code, the friend README, `versions.json`, the
`ops/release/pins.ts` that reads it, the lockfile), and on dispatch.
`ops/release/publish.ts` dispatches it at the end of a successful publish
(`gh workflow run site.yml`; a failure there only warns, since the release is
already out), so the download block shows a new version within minutes. The
job runs the unit tests, builds from the live latest.json, and rsyncs
`site/build/` to the web server:

```sh
rsync -rlz --delete-delay --delay-updates --checksum \
  -e "ssh -p $SITE_SSH_PORT -i ~/.ssh/site -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=~/.ssh/known_hosts" \
  site/build/ "$SITE_DEPLOY_TARGET:public/"
```

- **`SITE_DEPLOY_KEY`**: a key used for nothing else, locked on the server by
  `authorized_keys` (`restrict`, `command="rrsync -wo ~/sites/tsundoku"`) to
  writing that one folder: no shell, no reading, nothing else.
- **The destination is named**, `public/` (what the web server serves), never
  a bare `host:`. Through rrsync they'd be the same folder, but without the
  lock a bare `host:` is the home directory, and an `rsync --delete` aimed
  there empties it.
- **`SITE_KNOWN_HOSTS`**: the server's host key line (`[host]:port ssh-ed25519 …`),
  pinned; it is never learned on first contact.
- **`SITE_DEPLOY_TARGET`** (`user@host`) and **`SITE_SSH_PORT`**: where it
  deploys, kept as secrets so the repository doesn't name the server.
- `--delay-updates` and `--delete-delay` swap the new files in at the end and
  remove the old after, so a visitor mid-deploy gets one version or the other.
  Old hashed assets go with the next deploy, which is safe because the new
  `index.html` no longer names them.

Install runs with `--ignore-scripts`: the site needs no native module, and
`prepare` wants the sibling kotoba checkout (`link:../kotoba`), which yarn
leaves as a dangling link on a runner. The site never imports kotoba.

The web server's side (its site block and the read-only mount of the deploy
folder) is configured outside this repository.

## Supporting it

The footer's last cell, SUPPORT IT, links the owner's Ko-fi
(https://ko-fi.com/masshirodev) and GitHub Sponsors
(https://github.com/sponsors/masshirodev), the same two as
`.github/FUNDING.yml` (the repository's Sponsor button) and the README's
"Supporting it". They are the only outside links besides the downloads and
Tailscale, and `site/test/page.test.ts` holds the list. Nothing in the app is
locked behind supporting it (2026-11-30); supporter features, when they come,
are tsundoku card c1204.

## The fetcher's privacy policy

`/fetcher/privacy/` (https://tsundoku.masshiro.pro/fetcher/privacy/) is the
fetcher's privacy policy, the public address both extension stores ask for
(card c1201). `site/lib/fetcher-privacy.ts` renders it with the site's
stylesheet and wordmark, and `site/build.ts` writes it beside `index.html`,
its assets and font preloads linked from the root since it sits two folders
down. Its words are held to what the fetcher does (`doc/WEB-EDITION.md`, "The
fetcher": the requests it makes, the cookies it sends, the one list it keeps):
change one with the other, and move `FETCHER_PRIVACY_UPDATED` in
`site/build.ts` with the text. It moves to tsundoku.lt once the web edition is
deployed there (c1199), if that reads better to a reviewer.

## Limits

- The page carries `<meta name="robots" content="noindex">`
  (`site/lib/page.ts`) and has no SOURCE → cell in the footer.
- No page for older versions or notes: OLDER VERSIONS links the download
  host's file listing, which has the checksums.
- The series figure shows the series screen's real FILE row, with its HIDE
  and DELETE buttons and the sample's `sample:library/...` path.
- No Open Graph image or social card.
