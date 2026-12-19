# What each edition can do

tsundoku is one codebase in three editions: **SELF-HOSTED**, the app on a computer
and the devices that open it; **WEB**, the same server in a browser tab
([`WEB-EDITION.md`](WEB-EDITION.md)); and **THIS PHONE**, also called LOCAL, the web
build inside the Android app ([`ANDROID-EDITION.md`](ANDROID-EDITION.md)). This is the one
list of what the last two lack. The two edition documents say how each works and why,
and point here for what is missing.

**How a row is written.** One feature a row, by the name the app draws. A cell is one of:

- **WORKS**.
- **PARTLY**: then what is missing.
- **NOT YET**: then why.
- **—**: the feature makes no sense there, and why.

**UNCHECKED** stands beside the word when nobody has seen it on a real device. Every
THIS PHONE cell marked so was seen in Chromium with the app stood in for, or on an
emulator, or is the same code as the WEB cell. _Traced_ marks a cell read from the code
and not run. A gap names its card, or says **no card**.

**Whoever changes what an edition can do changes its row here, in the same commit.** When
something starts working, its reason goes.

Last walked whole on 2026-12-13, in Chromium 153 and Firefox 155, with the fetcher and
without.

## Where things come from

| Feature                                                          | SELF-HOSTED                              | WEB                                                                                                                                                                                                                                                                                  | THIS PHONE                                                                                                                                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manga, manhwa and doujin from a source: browse, read online, ADD | WORKS                                    | WORKS, with the fetcher. Slow: each visit starts the engine (about 20 s), and a page of a parsed site is about 5 s of Java (c1139)                                                                                                                                                   | WORKS · UNCHECKED                                                                                                                                                                            |
| The same: DOWNLOAD, FOLLOW, the queue                            | WORKS                                    | WORKS while the tab is open                                                                                                                                                                                                                                                          | WORKS · UNCHECKED. Seen on an emulator; handed to the app only while THIS PHONE is open                                                                                                      |
| Novels from a plugin: browse, read online, ADD                   | WORKS                                    | WORKS, with the fetcher. A site's browser check is not passed (no solver)                                                                                                                                                                                                            | WORKS · UNCHECKED. A site's check is not passed for a plugin                                                                                                                                 |
| Novels: DOWNLOAD                                                 | WORKS                                    | PARTLY: a chapter downloads into the novel's book while the tab is open, and reads with the network off (`web/tests/downloads.e2e.ts`). REMOVE FILE does not take it back: it removes from manga's downloads folder only (`downloadsFolder`, `src/lib/server/downloaded.ts`)         | PARTLY · UNCHECKED, the same code                                                                                                                                                            |
| Anime, films and shows: browse, watch online, ADD                | WORKS                                    | WORKS, with the fetcher. No anime extension has run in the real engine, only a stand-in. A tab moves about 3 MB/s at most                                                                                                                                                            | WORKS · UNCHECKED                                                                                                                                                                            |
| Anime, films and shows: DOWNLOAD                                 | WORKS                                    | NOT YET: ffmpeg muxes it ("ffmpeg's jobs", below)                                                                                                                                                                                                                                    | NOT YET · the same                                                                                                                                                                           |
| A source whose site checks a browser (Cloudflare)                | WORKS with FlareSolverr                  | PARTLY: the reader passes it in a tab of their own, and the fetcher carries the cookie                                                                                                                                                                                               | PARTLY · UNCHECKED (c1286). The app passes it in a page of its own. The engine is in a process of its own, so an extension's WebView has none of the computers' sign-ins (from Android 9 on) |
| An extension that needs a WebView                                | WORKS where SETTINGS' WEBVIEW is on      | NOT YET: Java in a tab has no WebView. No card                                                                                                                                                                                                                                       | WORKS · UNCHECKED: the phone's own                                                                                                                                                           |
| EPUB of your own                                                 | WORKS                                    | WORKS, from a folder, files opened one by one, or the cloud                                                                                                                                                                                                                          | NOT YET: the app's file picker gives one file to OPEN A FILE alone; OPEN A FOLDER asks for several, or a folder, which it refuses (`FileChooser.kt`). No card                                |
| CBZ and folders of images of your own                            | WORKS                                    | WORKS, the same ways                                                                                                                                                                                                                                                                 | NOT YET · the same. SETTINGS › 05 still offers OPEN A FOLDER →                                                                                                                               |
| Video files of your own                                          | WORKS                                    | NOT YET: a picked folder's scan has no video importer, so an episode is neither listed nor named NOT READ (`pickedSources`, `src/lib/server/import/folder.ts`). Its bytes would already be read from the folder in ranges ([`WEB-FOLDER.md`](WEB-FOLDER.md), "What is not here yet") | NOT YET · the same                                                                                                                                                                           |
| CBR, PDF and 7z                                                  | NOT YET: named as NOT READ               | NOT YET · the same                                                                                                                                                                                                                                                                   | NOT YET · the same                                                                                                                                                                           |
| Google Drive, Dropbox, OneDrive                                  | NOT YET: the owner's choice, for now     | WORKS, where the build was given each service's public id. Read only. Each service was stood in for                                                                                                                                                                                  | PARTLY · UNCHECKED: the rows are drawn, but no service knows the app's own origin, so a sign-in has nowhere to come back to _(traced)_. No card                                              |
| SERVERS (OPDS: Komga, Kavita, Calibre-Web)                       | WORKS                                    | WORKS, with the fetcher. Walked by hand in Chromium with a made-up Komga; no browser test holds it. No card                                                                                                                                                                          | WORKS · UNCHECKED _(traced)_                                                                                                                                                                 |
| OPEN A FILE, Mihon's backup                                      | WORKS                                    | WORKS                                                                                                                                                                                                                                                                                | WORKS · UNCHECKED: through the phone's own file sheet                                                                                                                                        |
| OPEN A FILE, Aniyomi's and LNReader's                            | NOT YET: their importers are not written | NOT YET · the same                                                                                                                                                                                                                                                                   | NOT YET · the same                                                                                                                                                                           |
| Hentoid's folder                                                 | WORKS                                    | —: it is read where Syncthing puts it, on a computer                                                                                                                                                                                                                                 | — · the same                                                                                                                                                                                 |
| Pictures that failed with no fetcher                             | —                                        | PARTLY: a cover refused before the fetcher was installed waits a week to be asked again. No card                                                                                                                                                                                     | —                                                                                                                                                                                            |

## The library

| Feature                                                                      | SELF-HOSTED                                                                                  | WEB                                                                                                                                 | THIS PHONE                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Shelves, KIND, FILTER, sort, search, SELECT                                  | WORKS                                                                                        | WORKS                                                                                                                               | WORKS · UNCHECKED                                                 |
| Ratings, FAV, tags                                                           | WORKS                                                                                        | WORKS                                                                                                                               | WORKS · UNCHECKED                                                 |
| GROUP, Works, BOOKS, editions                                                | WORKS                                                                                        | WORKS. BOOKS and editions are _(traced)_                                                                                            | WORKS · UNCHECKED _(traced)_                                      |
| Hidden series, `/reveal`, `/incognito`, `/lock`                              | WORKS                                                                                        | WORKS. No fingerprint is asked: there is no sign-in to unlock _(traced)_                                                            | WORKS · UNCHECKED                                                 |
| HISTORY, CONTINUE, the reading log                                           | WORKS                                                                                        | WORKS. The last second of reading is kept and sent at the next start                                                                | WORKS · UNCHECKED                                                 |
| EDIT a series: title, other names, cover, synopsis, status, one UNDO         | WORKS                                                                                        | WORKS, with the network off too, in Chromium and Firefox                                                                            | WORKS · UNCHECKED                                                 |
| MOVE to another source                                                       | WORKS                                                                                        | WORKS _(traced)_, with the fetcher. A comparison is seconds of Java                                                                 | WORKS · UNCHECKED _(traced)_                                      |
| DELETE                                                                       | WORKS: files go to a trash folder                                                            | WORKS: files downloaded here are erased, yours stay                                                                                 | WORKS · UNCHECKED, the same                                       |
| POSSIBLE DUPLICATES                                                          | WORKS                                                                                        | WORKS for a folder of your own. A cloud's books are not compared: it would download every page                                      | NOT YET: there is no folder to compare (above)                    |
| Two series of one title at one source                                        | PARTLY: they share a folder, so one's chapter replaces the other's of the same name. No card | PARTLY · the same                                                                                                                   | PARTLY · UNCHECKED: the second is taken for already here. No card |
| Covers from the source, AniList and the first page; a page chosen as a cover | WORKS                                                                                        | WORKS                                                                                                                               | WORKS · UNCHECKED                                                 |
| EDIT a Work: its name, other names and cover                                 | WORKS                                                                                        | WORKS                                                                                                                               | WORKS · UNCHECKED                                                 |
| A cover of your own: a picture, an address, one it has, a page, its cut      | WORKS                                                                                        | WORKS. An address needs the fetcher, or a site that allows browsers                                                                 | WORKS · UNCHECKED. A file comes from the phone's own sheet        |
| A frame of an episode as the cover                                           | WORKS                                                                                        | NOT YET: only an episode whose source gives a picture                                                                               | NOT YET · the same                                                |
| Offline: what opens with no network                                          | WORKS: what the device cached                                                                | WORKS: the whole library, and every chapter whose file is here. A source's chapters don't open, and a cloud's only when it was kept | WORKS · UNCHECKED, the same                                       |
| Two devices, one library                                                     | WORKS                                                                                        | NOT YET: a library lives in one browser, with no account or sync                                                                    | NOT YET · the same                                                |

## Reading and watching

| Feature                                                       | SELF-HOSTED                                        | WEB                                                                                                                                                                                                                                                                                                         | THIS PHONE                                                   |
| ------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| The image reader, the text reader                             | WORKS                                              | WORKS                                                                                                                                                                                                                                                                                                       | WORKS · UNCHECKED                                            |
| CROP BORDERS                                                  | WORKS                                              | WORKS, in Chromium and Firefox: `web/sharp.js` measures the border as sharp's `trim` does (`trimBox`). A library that kept "no border" for pages before is measured again, once (`page_crops_cleared`)                                                                                                      | WORKS · UNCHECKED, the same code                             |
| The player: servers, qualities, audio, subtitles, LOOK, speed | WORKS                                              | WORKS                                                                                                                                                                                                                                                                                                       | WORKS · UNCHECKED                                            |
| SKIP INTRO and SKIP ENDING                                    | WORKS                                              | PARTLY: from the source and AniSkip. Not from the sound itself ("ffmpeg's jobs")                                                                                                                                                                                                                            | PARTLY · UNCHECKED, the same                                 |
| An episode's picture                                          | WORKS                                              | PARTLY: the source's own. Not taken from a frame                                                                                                                                                                                                                                                            | PARTLY · UNCHECKED, the same                                 |
| The seek bar's picture                                        | WORKS                                              | NOT YET: the time alone                                                                                                                                                                                                                                                                                     | PARTLY · UNCHECKED: a second picture, where a pointer hovers |
| HIGHLIGHT a passage, with its note and colour                 | WORKS                                              | WORKS, offline too                                                                                                                                                                                                                                                                                          | WORKS · UNCHECKED                                            |
| HIGHLIGHT a page, or both of a spread                         | WORKS                                              | WORKS, in Chromium and Firefox: the copy is made in the tab, drawn in HIGHLIGHTS and carried by SAVE THIS LIBRARY. A spread too large for the browser's canvas is not kept: Chromium drew 16384 × 16384 and refused 20000 × 20000, Firefox drew that and refused 20000 × 30000 (two pages of 10000 × 30000) | WORKS · UNCHECKED, the same code                             |
| HIGHLIGHT a clip (MARK IN)                                    | WORKS                                              | NOT YET: ffmpeg cuts it. The cell says `SELF-HOSTED ONLY`                                                                                                                                                                                                                                                   | NOT YET · the same                                           |
| SAVE CLIP                                                     | WORKS: the MKV, or an MP4 with subtitles burned in | PARTLY: the MKV as it was kept, for a clip that came from elsewhere _(traced)_                                                                                                                                                                                                                              | PARTLY · the same                                            |
| HIGHLIGHTS' page, EXPORT →                                    | WORKS                                              | WORKS                                                                                                                                                                                                                                                                                                       | WORKS · UNCHECKED                                            |

## Looking words up

| Feature                                            | SELF-HOSTED                                               | WEB                                                                                                                                                                                                                                                                                     | THIS PHONE                                            |
| -------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| LOOK UP in a novel: the words split, with furigana | WORKS                                                     | WORKS in English. Japanese asks the host for kuromoji's files (17.8 MB) at the first look-up, so that one needs a network                                                                                                                                                               | WORKS · UNCHECKED, when the build carries those files |
| Its meanings                                       | WORKS: JMdict and the English pack, built on the computer | NOT YET: neither dictionary is in the edition, and the panel says so. No card                                                                                                                                                                                                           | NOT YET · the same                                    |
| OCR: LOOK UP on a page of manga                    | WORKS: mokuro, on a timer                                 | NOT YET: a child process. No row offers it ("Reading a page's text", below)                                                                                                                                                                                                             | NOT YET · the same                                    |
| WORDS: look-ups logged, cards sent to Kumiko       | WORKS                                                     | PARTLY: they are logged and listed, and sent with a token and deck typed on SETTINGS' KUMIKO row. A card has no meaning there (no dictionary): the word, its reading and the sentence. Kumiko is reached through the fetcher, or not at all if it refuses cross-site reads (unmeasured) | PARTLY · UNCHECKED, the same. No device was used      |

## Catalogues

| Feature                                     | SELF-HOSTED                                        | WEB                                                                                                                                                                                                                                                                                                                     | THIS PHONE                                                            |
| ------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| LINK to AniList, SEARCH AGAIN, PASTE A LINK | WORKS                                              | WORKS                                                                                                                                                                                                                                                                                                                   | WORKS · UNCHECKED _(traced)_                                          |
| TMDB's films and shows, with a key of yours | WORKS                                              | WORKS: the key is checked with TMDB from the tab                                                                                                                                                                                                                                                                        | WORKS · UNCHECKED _(traced)_                                          |
| Tracking: AniList and MyAnimeList sign-in   | WORKS, where the install has their app ids         | NOT YET: the build's public app ids are built in where they exist ([`TRACKING.md`](TRACKING.md), "In the web edition"), and none is registered yet, so SETTINGS says `SIGN-IN IS IN THE SELF-HOSTED APP` and offers no SIGN IN. With them: AniList's implicit grant, MAL's code with no secret, which needs the fetcher | UNCHECKED · the same, and the round trip has not been run on a device |
| Ranobe                                      | WORKS, with a token typed in SETTINGS or in `.env` | WORKS · UNCHECKED: a token typed in SETTINGS, kept in this browser's database. Ranobe is reached through the fetcher, or not at all if Ranobe refuses cross-site reads (unmeasured); a check or a send that can't get through says RANOBE DIDN'T ANSWER, as offline                                                     | WORKS · UNCHECKED: kept in the app's database. No device was used     |

## Keeping it safe, and the app itself

| Feature                                          | SELF-HOSTED                                                                                                            | WEB                                                                                                       | THIS PHONE                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Backups by themselves                            | WORKS: each night, and before a migration                                                                              | NOT YET: the browser holds the only copy. KEPT asks it not to clear it                                    | NOT YET · the app's storage holds the only copy                      |
| The `.tsundoku` file                             | WORKS: SETTINGS › 05 saves one and opens one, merged or in this library's place ([`LIBRARY-FILE.md`](LIBRARY-FILE.md)) | WORKS · the same                                                                                          | WORKS · UNCHECKED: through Android’s own sheets                      |
| Updates                                          | WORKS: UPDATE, from the release's manifest                                                                             | WORKS: a deploy moves every open tab                                                                      | WORKS: the app's own updates                                         |
| A phone beside it: WI-FI's code, Tailscale, PAIR | WORKS                                                                                                                  | —: nothing can connect to a tab                                                                           | — · it is the phone. PAIR opens a computer's library beside this one |
| The tray, launch at sign-in                      | WORKS                                                                                                                  | —: there is no program to run                                                                             | — · the same                                                         |
| TV                                               | WORKS, in the TV app and a TV's browser                                                                                | UNCHECKED: nobody has opened it on a TV                                                                   | —: the TV app opens a computer's library                             |
| The app in English and Portuguese                | WORKS                                                                                                                  | WORKS. The starting screen is in English only                                                             | WORKS · UNCHECKED                                                    |
| SAVE A REPORT                                    | WORKS                                                                                                                  | PARTLY: versions and state, with no logs, since none are kept                                             | PARTLY · UNCHECKED, the same                                         |
| HELP                                             | WORKS                                                                                                                  | PARTLY: it says downloads run on the computer, and its phone pages are about Wi-Fi and Tailscale. No card | PARTLY · the same                                                    |

## SETTINGS, by section

| Section                         | SELF-HOSTED                                | WEB                                                                               | THIS PHONE                                                                                                                                                               |
| ------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 01 — READING · MANGA AND MANHWA | WORKS                                      | PARTLY: BLOCKS change nothing (above)                                             | PARTLY · UNCHECKED, the same                                                                                                                                             |
| 02 — READING · NOVELS           | WORKS                                      | WORKS                                                                             | WORKS · UNCHECKED                                                                                                                                                        |
| 03 — WATCHING                   | WORKS                                      | WORKS                                                                             | WORKS · UNCHECKED                                                                                                                                                        |
| 04 — DOWNLOADING                | WORKS                                      | PARTLY: its rows are an episode's, which nothing downloads yet                    | PARTLY · the same                                                                                                                                                        |
| 05 — LIBRARY                    | WORKS                                      | WORKS, with KEPT, FOLDER and the cloud, which are this edition's                  | PARTLY · UNCHECKED: IMPORT and FOLDER need the file picker (above), and KEPT and CLEARED BY say "in this browser", where it is the app's storage. No card                |
| 06 — CATALOGUES                 | WORKS                                      | PARTLY: LINK and TMDB (above)                                                     | PARTLY · UNCHECKED, the same                                                                                                                                             |
| 07 — BROWSE                     | WORKS                                      | PARTLY: its WEBVIEW row names `ENGINE_WEBVIEW`, which a reader can't set. No card | PARTLY · UNCHECKED: the same, and ENGINE credits CheerpJ, which is not there. No card                                                                                    |
| 08 — DEVICES                    | WORKS                                      | WORKS: one device, this one                                                       | WORKS · UNCHECKED                                                                                                                                                        |
| 09 — THIS PHONE                 | WORKS, for a computer's library in the app | —                                                                                 | NOT YET: the app's LIMIT and MOBILE DATA are set from a paired computer's SETTINGS only, so a phone with none keeps 16 GB and no mobile data. A design question. No card |

## ffmpeg's jobs, without ffmpeg

A spike (c1287): nothing here is built. The self-hosted app starts ffmpeg for six jobs,
and neither other edition can start a program. Each was tried in a dedicated worker of
a page under the web edition's own policy.

**The way that won is no ffmpeg at all.** The browser already decodes (WebCodecs), and
[mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.7 reads and writes the files
around it: plain TypeScript, MPL-2.0, 766 KB (199 KB gzipped). MPL-2.0 is per file, as
tsundoku-engine's is, so it can ship beside tsundoku's licence with its source named.

| Job                                                     | The way                                                                                                          | Time, Chromium / Firefox                             | Peak memory of one process | Verdict                                                                                                                                            |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| An episode saved, HLS (`muxArgs`)                       | Its MPEG-TS segments written one after another into one file, as they come. No library                           | 772 MB in 16 to 57 s / 12 to 43 s, from this machine | 1.0 to 1.3 GB / 0.8 GB     | **BUILD**, first. A real one is bound by the source: at a tab's 3 MB/s, over 4 minutes                                                             |
| The same, made an MP4                                   | mediabunny, nothing re-encoded                                                                                   | 750 MB in 22 to 42 s / 182 s                         | 1.9 GB / 0.6 GB            | **BUILD** with it: one file another app opens, and a `<video>` seeks it                                                                            |
| An episode saved, a plain MP4                           | Written as it comes                                                                                              | as the first row                                     | as the first row           | **BUILD**                                                                                                                                          |
| Skip marks from the sound (`fingerprint.ts`)            | The sound decoded by the browser, then chromaprint itself as WebAssembly (`@unimusic/chromaprint` 0.1.4, 107 KB) | 6 minutes of sound in 10 to 14 s / 44 to 57 s        | 0.4 GB / 0.5 GB            | **BUILD**, for a saved episode only: it read 214 to 341 MB of an MP4 to hear 6 minutes of it, which from a source would cost more than the episode |
| The seek bar's pictures (`sprites.ts`)                  | A key frame each 10 s, drawn on a canvas                                                                         | 144 pictures in 5 to 10 s, 107 KB / 4.4 s, 119 KB    | 1.5 to 1.7 GB / 0.5 GB     | **BUILD**, for a saved episode only, for the same reason                                                                                           |
| An episode's picture (`pictures.ts`)                    | One frame a quarter in, and its statistics from `web/sharp.js`                                                   | 1.0 to 1.2 s / 0.2 s, 18 MB read                     | 1.5 GB / 1.1 GB            | **BUILD**: it is the same code as the row above                                                                                                    |
| A clip kept (`clips.ts`)                                | The range's packets copied from the key frame before it, into an MKV                                             | 3 minutes, 94 MB, in 1.4 s / 2.3 s                   | 0.3 GB / 1.1 GB            | **BUILD**. A clip starts on a key frame, up to 2 s early here; cutting on the exact frame re-encodes, and took 202 s                               |
| A clip as an MP4 with subtitles burned in (`export.ts`) | Each frame decoded, drawn with its line, and encoded as H.264 by the browser                                     | 30 s of 1080p in 40 s / 5 s in 7 s                   | 1.0 GB / 1.2 GB            | **LEAVE OUT** for now: the browser draws one styled line, not ASS, and MKV already leaves by SAVE CLIP                                             |

**The fingerprints are the same ones.** For the first and the last 6 minutes of the
episode, each browser's 2,886 points were the 2,886 that ffmpeg's `-f chromaprint` gives,
bit for bit. So marks made in one edition can be compared with another's.

**What each kind of stream needs**, for saving: MPEG-TS segments join as they are
(measured). fMP4 joins behind its `#EXT-X-MAP`. An AES-128 key decrypts with WebCrypto,
segment by segment. `#EXT-X-BYTERANGE` is already gathered by `web/engine-port.js`. The last
three were not run. Separate audio is a second playlist, so a second file, or a mux.

**Room.** An episode is hundreds of megabytes: this one, 24 minutes at about 4 Mb/s, is
750 MB. It shares the browser's quota with the library and every chapter, so the
queue's room check ([`DOWNLOADS.md`](DOWNLOADS.md), "A full device waits") comes before it,
and making an MP4 needs twice the room while it runs.

**ffmpeg as WebAssembly was ruled out by its licence.** `@ffmpeg/core` 0.12.10, the usual
build, is GPL-2.0-or-later (`--enable-gpl`, with x264 and x265), which can't be linked
into a PolyForm Noncommercial app; the release bundle takes an LGPL ffmpeg for the same
reason ([`RELEASE.md`](RELEASE.md), "Pinned"). It is 32 MB (10 MB gzipped) and has no
chromaprint. It did remux the 772 MB in 34 s; the seek pictures had not finished after
two minutes, since it decodes in software. An LGPL build would be one of our own.

**On THIS PHONE** the WebView is a Chromium, so the same code is the first thing to
try, with the files going to the app as chapters do. Nothing is added to the APK by it.
All UNCHECKED: no device was used, and the memory above is a desktop's. Failing that,
Android's own `MediaExtractor`, `MediaMuxer` and `MediaCodec` do the same jobs with no
APK growth either. A bundled ffmpeg is the last resort: `ffmpeg-kit-min` 2.3.0
(LGPL-3.0, a community fork of a project its author ended) adds 15.6 MB for arm64 to a debug
APK of 63.9 MB, and 82 MB for the four ABIs the app ships in one file.

**How it was measured.** Ryzen 5 5600X, 2026-12-13, Chrome 153.0.8010.36, Playwright's Chromium
153.0.8010.12 and Firefox 155.0, the machine shared with other work (load 20 to 58), so the
times are high and vary. The input is ffmpeg's `testsrc2` with noise and a melody of random notes,
24 minutes of 1080p24 H.264 and AAC, served from the same machine in 240 segments of 6 s and
as one MP4. Reference points: BtbN's LGPL n8.1.4-18 (the pinned n8.1.3-25 is no longer
published). H.264 and AAC decoded in Playwright's Chromium too. AAC **encoding** was
offered by none of the three, so an export copies the sound. Memory is the largest
process of the browser, and a job's figure includes what the one before it left.

## Reading a page's text, without a workstation

A spike (c1288): nothing here is built. On a computer mokuro finds the text on a page and
reads it ([`JAPANESE.md`](JAPANESE.md)). Both halves were tried in a browser.

**It works, in a worker, on one thread, under the web edition's policy.** Two models, both
run by onnxruntime-web 1.31.1 (MIT):

1. **Finding the text:** `ogkalu/comic-text-and-bubble-detector`, the small int8 model
   (RT-DETR, Apache-2.0). It gives a box for each block, which the reader needs.
2. **Reading it:** manga-ocr's 2025 fine-tune, as ONNX, its decoder made int8 here.

| What ran                                | Where                             | A page                 | Characters wrong | Blocks found, missed, invented | Models    | Peak memory |
| --------------------------------------- | --------------------------------- | ---------------------- | ---------------- | ------------------------------ | --------- | ----------- |
| **Small detector, 2025 reader, int8**   | Chromium, WebAssembly             | **9 to 10 s**          | **0.9 %**        | 45, 0, 0                       | **63 MB** | 0.6 GB      |
| The same                                | Firefox, WebAssembly              | 12 s                   | 1.1 %            | 45, 0, 0                       | 63 MB     | 0.5 GB      |
| Large detector, 2025 reader, full size  | Chrome, WebGPU (NVIDIA, "ampere") | 5.7 s                  | 0.7 %            | 45, 0, 0                       | 309 MB    | 1.3 GB      |
| Larger detector, manga-ocr base, int8   | Chromium, WebAssembly             | 22 s                   | 1.3 %            | 45, 0, 1                       | 160 MB    | 0.7 GB      |
| mokuro 0.2.5, what the workstation runs | Python, CPU                       | not comparable (below) | 2.7 %            | 45, 0, 2                       | 524 MB    | 1.4 GB      |

- **A block takes about 1.1 s and finding them about 2 s**, so a page costs by its text.
  mokuro on the workstation's GPU takes 1.6 s a page (54 pages in 88 s).
- **The pages** are seven made for this: 45 blocks, 565 characters of vertical Japanese in
  bubbles and captions, with furigana, small type and tilted shouts, over line art and
  tone, drawn by a browser from HTML. The four lines
  it got wrong were a kanji taken for one that looks like it (息 for 島, 絹 for 箱) and a
  dropped mark.
- **Real lettering is harder, and was barely tested.** Two pages of Pepper&Carrot in
  Japanese (David Revoy, CC BY 4.0): 2.4 % wrong in its bubbles, which are horizontal and
  in colour, and sound effects mostly unread (20 of 24 blocks found, 78 % of those characters
  wrong, one of them read as a whole sentence that is not there). No freely licensed page of hand-lettered vertical manga was found, so **how it
  reads a real manga is not known.**
- **WebGPU is a bonus, not the plan.** Headless Chromium had no adapter, and Firefox on
  Linux none by default; forced on, it had not finished a page in 90 s. The half-size
  models need `shader-f16`, which this card's driver did not offer.
- **Threads were not measured.** The page is not cross-origin isolated, so there is no
  `SharedArrayBuffer`. The headers that would isolate it ask every other site's file for its
  consent: CheerpJ's, the cloud pickers' and covers from sources would stop loading.

**What a first use downloads:** 63 MB of models and the 15 MB runtime (about 53 MB in all,
gzipped; the runtime measured here was the build that also holds WebGPU, 29 MB). They would be kept in the browser's storage, beside the library and in its quota.

**Licences.** The detector and manga-ocr (`kha-white/manga-ocr-base`, and
`jzhang533/manga-ocr-base-2025`, which the reader above comes from) are Apache-2.0. The ONNX copy
measured names no licence of its own, so a build would export the Apache one itself.
mokuro is GPL-3.0, and so is the text detector inside it: neither can be linked into
tsundoku, which starts mokuro as a program of its own.

**The phone.** The same two models in the WebView are the first thing to try, since it is the
same code; a native runtime should be faster and grows the app: `onnxruntime-android`
1.32.0 (MIT) adds 36.4 MB for arm64 to a debug APK of 63.9 MB, 151 MB for the four ABIs it
ships in one file, the models apart. Android's own text
recognition (ML Kit, `text-recognition-japanese` 16.0.1) reads Japanese on the device,
needs no model beside it, and adds 13.7 MB for arm64, 43.7 MB for the four. Its
[documentation](https://developers.google.com/ml-kit/vision/text-recognition/v2) says nothing about
vertical text, and its [terms](https://developers.google.com/ml-kit/terms) say "The ML Kit APIs also
send metrics about the performance and utilization of the APIs in your app to Google", which an
app that says nothing is uploaded can't do. All UNCHECKED: no device was used.

**Without OCR: a word in a novel.** It is split on the device in both editions, and there
is no dictionary to look it up in, so the panel says so. **The dictionary comes before OCR**:
without it, a page's text would open a panel with no meanings. JMdict as the app reads it is
a SQLite file of 74 MB, 24 MB gzipped, built on a computer; the web edition's SQLite could
open it from the browser's storage, after one download the reader agrees to.

**Recommendation.** WEB: build the dictionary first, then OCR a chapter at a time, asked for
by the reader, on one thread, with the 63 MB models downloaded at that first ask. THIS PHONE:
the same, once a device has timed a page. Another answer to the same wish is c982 ("Shared OCR
corpus: borrow a chapter's OCR by edition fingerprint, from a tailnet-only repo").

**How it was measured.** Ryzen 5 5600X and an RTX 3050, 2026-12-13, Chromium 153.0.8010.12,
Chrome 153.0.8010.36, Firefox 155.0, load 25 to 35. A character is wrong by edit distance
against the known text, after NFKC and with dots and brackets set aside. mokuro ran on four
threads at a load of 50 and took 39 minutes for the seven pages, so its time says nothing.
