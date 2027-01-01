# Downloads

tsundoku downloads manga, novels and video itself, on the computer that serves
it, rather than leaving it to Mihon on Android, which keeps pausing and halting
its downloads however much leeway it is given. Manga comes through Mihon's own
extensions, run on the extension engine
([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)); novels through LNReader
plugins ([`NOVELS.md`](NOVELS.md), "Downloading"); anime through Aniyomi
extensions ([`ANIME.md`](ANIME.md), "Downloading"). All three share one queue
and the same screens. This file is how the queue, the workers and the files
work, and the screens that drive them on every device. Finding series and
managing extensions is [`BROWSE.md`](BROWSE.md).

It is written for the self-hosted app. A browser tab (manga, novels and episodes)
and THIS PHONE (manga and novels) download with the same queue and screens, and
differ in what [Where each edition downloads](#where-each-edition-downloads) says.

## Where each edition downloads

|                        | Self-hosted                                                                                        | In a tab (the web edition)                                                                                                                                                 | THIS PHONE (LOCAL)                                                                                                                                                                                                          |
| ---------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What                   | manga, novels, episodes                                                                            | manga, novels, episodes                                                                                                                                                    | manga, by the app; novels, by LOCAL itself as in a tab                                                                                                                                                                      |
| Where the bytes go     | `$LIBRARY_ROOT/devices/tsundoku/`                                                                  | the browser's own storage: a manga's chapter and an episode a file each (`web/kept-files.js`), a novel's book a row of the server worker's files table (`web/fs-store.js`) | a manga's chapter, the app's storage, real files ([`OFFLINE.md`](OFFLINE.md), "Downloaded on this phone"); a novel's book, a row of LOCAL's files table, as in a tab                                                        |
| Who runs the queue     | the server, always                                                                                 | the tab that leads, while it is open                                                                                                                                       | manga: the app, with LOCAL closed too. A novel: LOCAL's own server, while LOCAL is open                                                                                                                                     |
| What stops it          | PAUSE                                                                                              | PAUSE; no tab open; no network; no room; and, for manga and episodes, no engine (a novel needs none)                                                                       | manga: PAUSE; the LIMIT; mobile data; no network; six hours a day in the background. A novel: PAUSE; LOCAL closed; no network; no room (its worker runs in LOCAL's own server, so the LIMIT and mobile data don't reach it) |
| How many at once       | 3 sources, a chapter each, 6 pages at a time; 2 novels' batches of up to 10 chapters, side by side | 1 chapter, 2 pages at a time, and an episode, behind what is read; a novel's batch of up to 10 chapters, a second apart, then its book, the plugins taking turns           | 1 item of the app's queue, a page at a time; a novel's batch as in a tab                                                                                                                                                    |
| No room left           | the try fails, as any other                                                                        | it waits, with no try spent, and goes on by itself                                                                                                                         | the same, under the LIMIT or 2 GB free; a novel, by the browser's room, not the LIMIT                                                                                                                                       |
| Tries                  | 3, from 15 s apart                                                                                 | 3, from 15 s apart                                                                                                                                                         | manga: KEEP ON PHONE's: 3, 30 s then 2 min apart. A novel: the server queue's, 3, from 15 s apart                                                                                                                           |
| No engine answering    | it waits 30 s, with no try spent                                                                   | the same                                                                                                                                                                   | the same                                                                                                                                                                                                                    |
| Taking one chapter off | delete the file in the folder, and scan                                                            | SELECT › REMOVE FILE, a manga's chapter only                                                                                                                               | SELECT › REMOVE FILE, a manga's chapter only                                                                                                                                                                                |
| DELETE a series        | its files go to the trash folder                                                                   | its files are erased                                                                                                                                                       | erased                                                                                                                                                                                                                      |

One function answers whether an edition keeps what a source family serves,
`downloadsHere(edition, family)` (`src/lib/web/room.ts`, read through
`src/lib/server/edition.ts`), by family and never by kind. The queue asks it
last (`enqueue`), so a chapter this edition would never fetch can't enter
whoever queues it, FOLLOW's step included. The screens are handed its answer
with what they load: `notHere` on a series' downloads, `downloadsHere` on a
preview, `here` on DOWNLOADS. Only BROWSE's SELECT bar, which no load of its
own answers, asks in the page (`editionHere`). Where the answer is no, the row says so
([`BROWSE.md`](BROWSE.md), "What the web edition can't do yet"); a press over a
selection of several sources adds every series and queues those it can, and
FIRST 10's count is of those alone.

### In a tab

The same worker (`engine/worker.ts`) runs in the server's worker of the tab that
leads ([`WEB-EDITION.md`](WEB-EDITION.md), "One tab leads"). What is different:

- **The queue stops with the tab, and goes on at the next visit.** A chapter
  cut off midway is fetched again from its first page. No two tabs fetch one:
  the next leader cannot open the database until the last one's worker has let
  it go. A tab that was open beside it draws the queue again once it, or
  another, leads.
- **A start puts right what the last visit left** (`settleDownloaded`,
  `src/lib/server/downloaded.ts`), since nothing scans by itself there: what was
  half written goes, a file no chapter names is attached, and a chapter whose
  file is gone is NOT DOWNLOADED again.
- **A tab behind another keeps its pace.** The worker's clock is a worker's, which
  neither browser slowed: in a tab hidden for six and a half minutes its 3 s timer
  came round at most 0.06 s late in Chromium 153 and 0.35 s in Firefox 155
  (2026-12-12). What was not measured: hours behind, a laptop on battery, a browser
  that puts tabs to sleep, a phone's.
- **An episode is kept with no ffmpeg** ([`ANIME.md`](ANIME.md), "Downloading",
  in a tab): mediabunny copies its packets into the same MKV, asking 2 MiB at a
  time, with its subtitles as WebVTT files beside it. It needs room for the
  episode twice, and waits for it as a chapter does. An HLS of MPEG-TS
  segments, an encrypted one, and one with its audio apart are NOT YET.
- **The reader goes first.** The engine in a tab takes one call at a time
  (about 3 MB a second, [`ANIME.md`](ANIME.md)). A download's pages carry a
  header (`x-tsundoku-download`) that puts them in a line of their own in
  `web/engine-queue.js`, behind a list, a page turned to, a cover and a video's
  slice; after twelve pictures or slices have passed one that waits, it goes, so
  an episode playing doesn't hold the queue for an hour.
- **One chapter, two pages at a time.** More would only wait in that line, each
  holding a page in memory: one comes while the one before it is written. A strip
  of 150 pages of 2 MB (a 300 MB chapter) peaked at 114 MB of buffers this way, and
  at 168 MB six at a time; held whole, as it was before, it was the chapter twice
  over (Node, this repository's worker against a local engine, 2026-12-12).
- **No network and no engine are waits, not failures.** The queue stands still
  with no network, and a chapter whose engine doesn't answer is asked again in
  30 s, its tries untouched, as on a computer.
- **A live screen's stream is ended by the server every 15 s, in a tab and on
  THIS PHONE**, and opened again by the screen (`STREAM_MS`, `downloads-watch.ts`;
  `EventSource`'s own reconnect, about 3 s later in Chromium and 5 s in Firefox).
  The end is there because a screen that closes tells that server nothing:
  the service worker lets go of its own port alone, and no message carries the
  cancel on to the leader or the server worker. Without it, a closed screen's
  listener would stay for the tab's life, the watcher would look every 3 s
  rather than 30, and the leader would keep the service worker awake for good
  (left by a client navigation, a screen's listener stayed until the server's
  end; one the browser cut stayed the same way). What landed is part of what a
  stream says (`besides`), so a chapter queued and landed while the next one is
  being opened is still told. Firefox no longer ends such a stream at about 30 s,
  now that the service worker holds itself up while an answer is open: with the
  end raised to 90 s, one stream lived 80 s in Firefox 155 and Chromium 153 and
  heard a chapter land at 44 s (2026-12-31; [`WEB-EDITION.md`](WEB-EDITION.md),
  "Kept awake while it answers"). Where Firefox did end the worker under a
  stream (its limits at 15 s and no `awake`), the `EventSource` tried again.
  `web/tests/downloads.e2e.ts` holds a screen open 40 s before its chapter lands,
  in both browsers. THIS PHONE's WebView was not measured.
- **The browser is asked to keep the storage** (`KeepAsk`) at a first download,
  as it is at a first ADD, when it never was: a library that came from an import
  or a picked folder may not have been.

### A full device waits

On every device the library's own database shares the room with the downloads:
filled to the last byte, the page just read could not be saved. So every lane
reads the room before it writes, and stops while there is still some, 256 MB
of it, or a tenth of the whole where there is less than 2.5 GB: in a tab and on
THIS PHONE what the browser gives this site (`navigator.storage.estimate()`,
`src/lib/web/room.ts`), on a computer the disk under the library (`diskRoom`,
from `statfs`). A chapter is guessed at the average of those its series has
had here, removed since or not, and at 25 MB when it never had one; a novel's
batch at its whole book again plus what its chapters add (`likelyNeed`), and
an episode as below.

**One rule, every lane, every edition** (`src/lib/server/engine/lane.ts`, "the
room rule"): each lane is handed its reader (`roomFor(library)`), asks
`askRoom` before a write with its own need, and says through `refuseRoom` when
a write found no room anyway. The rule:

- **Waiting spends no try.** The chapter stays QUEUED with `failure = 'full'`,
  and the whole lane waits with it: the next chapter would fit no better. The
  episode lane holds whole the same way (`laneHasRoom`); the novel lane holds
  the batch that doesn't fit, not another plugin's that does.
- **The marked row says what it waits for.** `laneHasRoom` writes the bytes
  its lane waits for into that row's own `error`, a whole number in text
  (`roomNeeded`, `src/lib/server/engine/queue.ts`), on every pass that holds,
  so a size learnt since (a tab's exact need, a computer's proven one, a
  series' average after a chapter landed) replaces the guess; `roomCame`
  clears it with the mark. In the row and not in memory: a tab's lanes run in
  the tab that leads, and another tab's server reads the same database but not
  that memory, and a restart forgets memory. A lane held only by a refused
  write (below) waits for no size, since its reader already says there is room
  for it (Chromium's estimate says gigabytes free whatever the disk), so it
  writes none; nor does the novel lane, whose batches mark rows through
  `waitFor`. `/downloads` draws it where the row would say QUEUED: `NO ROOM ·
WAITS FOR 1.2 GB`, `NO ROOM · 1.2 GB` on a phone (below 600 px, where the
  long words leave a 360 px row's title 60 px), and `NO ROOM` alone where no
  size was written ("The queue"). So do the series screen's chapter and
  episode rows, in words that follow the row's own width ("The series
  screen").
- **The room is asked again each pass**, and the lane goes on once its need
  fits. Then its own rows waiting for room go back to the queue, and only its
  own (`roomCame(db, kind)`): an episode that asked a gigabyte is not let go
  because a chapter of 25 MB fits.
- **The reading can be wrong**, so a write can still be refused. A file's write
  says `ENOSPC`, and SQLite's `SQLITE_FULL`; in a tab and on THIS PHONE,
  through SQLite, the same refusal is `SQLITE_IOERR`, the browser pool's only
  word for it. Each waits (`foundNoRoom`), none leaves half a file, and that
  lane isn't tried again until the reading says more room than it said then,
  or a file here is removed, or the next start. On a computer an
  `SQLITE_IOERR` is the disk failing, not a full one: a try, as any failure.
- **ffmpeg says it in words.** On a computer an episode is written by ffmpeg,
  which ends any failure the same way; a disk that filled under it is the
  line `No space left on device`, mid-way through what it printed, and that
  line is what makes it a wait. ffmpeg can't say what an episode needs before
  it writes, and a write that finds no room has filled the disk first, so an
  episode is guessed at the average of its series' here, else 1 GB
  (`UNKNOWN_EPISODE`): a disk with less than that past its reserve holds the
  lane. **A try the disk refused has proven its need**, and the episode waits
  for that, not for a megabyte more than there was: the bytes ffmpeg had
  written when it failed and all that was free at the refusal, each with
  64 MB more (`provenNeed`, `PROVEN_MARGIN`), and never less than it asked
  before. It is the entry's until it arrives or leaves the queue. A file
  removed asks the room again, and still holds the episode while the disk
  has less than that. A tab's episode asks its exact need before a byte is
  written ([`ANIME.md`](ANIME.md), "In a tab and on THIS PHONE").
- **In Chrome and Chromium the refusal is all there is.** Their estimate is what
  is used plus a fixed 10 GiB, whatever the disk or a quota set over CDP
  (WEB-EDITION.md, "A private window in Chrome", measured), so the room kept back
  is kept back only from that number, and a full device is known when a write
  is refused. Firefox's estimate is the browser's own, and there the worker
  stops while there is still room. `web/tests/downloads.e2e.ts` holds each:
  Chromium's quota made small for real, Firefox's `estimate` stood in.
- **DOWNLOADS says so** in the band PAUSED uses: `NO ROOM LEFT · 2 WAIT`, with
  what is used and left in a tab. The progress band and the line at the foot say
  the same two numbers. They are the whole site's, the app and its library
  included, and the browser rounds them, hence ABOUT. On a computer the band
  says nothing of room (`waits` is never asked there): the room rule holds
  each lane on its own (`laneHasRoom`, and `roomCame(db, kind)` lets go only
  that lane's rows), while `waitsForRoom` asks whether any row of the whole
  queue is marked, whatever its lane and whoever may see its series. With
  0.3 to 1.3 GB free, an episode guessed at 1 GB holds its lane while 25 MB
  chapters go on fitting, and a band from that mark would stand over the
  chapter downloading, in place of its progress, or say a hidden series'
  wait. The marked row's `NO ROOM · WAITS FOR` (above) is the computer's way
  of saying it. In a tab and on THIS PHONE the band is said only while the
  queue stands still: a row is marked, and no row the viewer sees is DOWNLOADING
  or queued in a lane that carries no mark (`waits`,
  `src/routes/downloads/+page.server.ts`, and `roomSaid`,
  `src/lib/server/downloads-watch.ts`, which also moves a listening screen's
  version when it changes). A tab downloads in three lanes, chapters, novels and
  episodes, each waiting for room on its own, and a lane that waits carries one
  mark: the chapters' and the episodes' lanes mark only the row they would start
  next (`laneHasRoom`), so the rows behind it stand unmarked, and the novels'
  lane puts its marks on and takes them off together. So a lane with a mark
  stands still whatever its other rows say, and one without moves: a manga
  chapter downloading, or queued in a lane with room, beside a novel that waits
  shows its progress line instead of the band, and an episode downloading takes
  the band away too (its own line is drawn under the band either way). A
  DOWNLOADING row moves even in a marked lane, as a chapter still being written
  does while a refused write of the same pass marks another. The mark and the
  lanes it holds are the device's, read over every row: the room is the
  device's, and a lane held by a hidden series' chapter holds the visible ones
  behind it. Whether a row moves is asked only of the rows reveal lets the
  viewer see, so a hidden series' chapter downloading takes NO ROOM LEFT off the
  band only for a viewer with reveal: without it, its progress line is not drawn
  for them, and the band hides nothing. What holds the whole queue has the band
  said whatever the rows say: a tab's network, which its lanes wait for before
  they start anything, and on THIS PHONE the app's network or its PAUSE (a tab's
  PAUSE needs no rule: the page hides the band while PAUSED). On THIS PHONE the
  band says the app's own reason (MOBILE DATA, the LIMIT, its NO ROOM LEFT) when
  it gives one. Otherwise its marked row is a novel waiting for the browser's
  room, said as a tab says it, `NO ROOM LEFT · 1 WAIT`: the app's manga never
  carry the mark and the episodes' lane does not run there, so the rule asks
  what `runPass` asks before it marks a novel (no manga chapter downloading,
  none queued for anything but room). While the app downloads, its progress line
  shows instead: a novel's mark outlives the moment it was put on, since only a
  novel that fits takes it off. The numbers under it stay the app's, not the
  browser's room the novel waits for.
- PAUSE, CANCEL and RETRY work over the wait.
- **One reader of the room for every lane** (`roomFor`,
  `src/lib/server/engine/lane.ts`): the browser's share in a tab and on THIS
  PHONE, the disk's on a computer (`diskRoom`, from `statfs`, read in a server
  module so `node:fs` never reaches a screen's bundle), with the same reserve
  and `fits` (`src/lib/web/room.ts`). The chapter, novel and episode lanes
  wait by the rule above; the OPDS lane reads it before every book, which TOO
  BIG refuses short of the reserve, a refusal and not a wait. And one reading
  of a refusal, `isFull`: the backup's upload takes it too, but on a computer
  an `SQLITE_IOERR` is the disk failing, not a full one, and says so as itself.

### Removing a chapter

In a tab and on THIS PHONE nobody can open the folder, so SELECT has **REMOVE FILE** beside
DOWNLOAD, counted like it (`?/removeFiles`, `removeDownloaded`). The chapter
stays in the series and reads online again; its progress, its log, its
highlights and the day it first arrived stay. It works offline and with no
engine. Only files this edition downloaded are ever touched, never one in a
folder the reader picked, and a file two chapters read goes with the last of
them. The reader's cached copy (↓ CACHE) goes too, or the space would not come
back. FOLLOW doesn't fetch it again; NEXT and ALL do, as any unread chapter with
no file.

## Turning it on

**Downloading is off unless `ENGINE_URL` and `ENGINE_TOKEN` are set**
([`SECRETS.md`](SECRETS.md)): without them no worker starts and no screen draws
BROWSE (`downloadsBackend`, `src/lib/server/engine/run.ts`). The e2e build
depends on this: only `tests/downloads-flow.e2e.ts` and the browse specs turn it
on, each against a fake engine.

DOWNLOADS is drawn either way, under HISTORY in the sidebar (the layout's
`queue` is the queue's counts, read from the database) and in MORE, and leads
to `/downloads`. Without an engine that screen is KEPT OFFLINE alone while the
viewer sees a server's book kept there (a book needs no engine: [`OPDS.md`](OPDS.md),
"Kept offline"), with no PAUSE, band, FAILED or chapters' queue, since nothing
here would download them; and 404 once they see none, a hidden series' books
counted only with reveal on. CANCEL N on the last book they see goes back to
the library (a 303 to `/`, with script or without), since the screen would be a
404 by then.

With the engine set up, the root layout starts the workers and FOLLOW's step
once (`ensureEngineWorker`, `src/lib/server/engine/run.ts`): the manga worker,
the novel worker (which needs no engine, but everything that queues a novel is
behind it) and the episode worker.

## Which downloader takes a series

A series is a source's manga by its key, `mihon:<source id>:<url>`: the same
key a Mihon backup gives it, so a series a backup lists here and one downloaded
here are **one series**. A chapter is the source's chapter by its URL. A source's
id belongs to the extension, not the app, so Mihon's keys hold across apps. A
novel from an LNReader plugin is `lnreader:<plugin>:<path>`, each chapter by its
path, and an anime from an Aniyomi extension has an Aniyomi key; both download
through the same screens and queue. Series keyed any other way (Hentoid, an
EPUB, a `mihon-dir:` folder) have nothing to download, until a backup names one,
which adopts it and gives it the URL key ([`IMPORT-MIHON.md`](IMPORT-MIHON.md),
"Before the backup knows it").

**Which downloader takes a series is its key's family, never its kind**
([`KINDS.md`](KINDS.md)). The prefix each family writes is one fact,
`KEY_PREFIX` in `src/lib/library/kinds.ts`, and `keyFamily(key)`
(`src/lib/library/downloads.ts`) answers `mihon`, `lnreader`, `aniyomi` or
**null**. `src/lib/server/downloads.ts` sends a Mihon key to the engine, an
LNReader key to the novel downloader and an Aniyomi key to the episode one
(`byDownloader`), and null is a case of its own: its row says nothing to
download, `enqueue` queues none of its chapters (the queue asks `sourceOfKey`
first) and FOLLOW refuses it. The queue's lane (`QueueKind`) is the family's
kind (`SOURCE_KINDS`): `manga`, `novel` or `anime`.

The rules are pure and tested (`src/lib/library/downloads.ts`,
`tests/downloads-domain.spec.ts`); the screens ask `src/lib/server/downloads.ts`,
which answers from the engine's backend (`engine/backend.ts`).

## tsundoku is a device

tsundoku's manga downloads are **one more device**: it writes Mihon's download
layout and a Mihon backup, and the importer reads them as it reads a tablet's
copy:

```
$LIBRARY_ROOT/devices/tsundoku/Mihon/
  downloads/<Source> (<LANG>)/<Series>/<Scanlator>_<Chapter>.cbz   ComicInfo.xml inside
  autobackup/tsundoku_<date>_<time>.tachibk                         what it has, keyed as Mihon keys it
```

Why, over writing entries straight into the database:

- **The importer is the one place a file becomes an entry**, with every rule
  it holds: keys, two devices' copies of one series, tombstones, page counts,
  covers, the NEW shelf, arrivals, duplicates. A second writer would have to
  repeat all of it, and drift.
- **A download with no backup entry is read as a new series** keyed by its
  folder (`mihon-dir:`, [`IMPORT-MIHON.md`](IMPORT-MIHON.md), "Before the
  backup knows it"), which only a later backup adopts. Writing the backup with
  the files is what makes them the right series' from the first scan. That rule
  is about `devices/tsundoku/Mihon/`, the one device folder read this way: a
  `Mihon/` folder under any other device is not read at all
  ([`SYNC.md`](SYNC.md), "Other devices"), so a file dropped there becomes
  nothing.

So tsundoku writes four things the importer reads: a CBZ, its ComicInfo, a
`.tachibk`, and chapter numbers.

Of the other Mihon folders on disk, the library's own `Mihon/` (the tablet's
synced folder) is read for its `Mihon/autobackup` backup, which brings a series,
its chapters and its reading but attaches no files. Any other device's `Mihon/`
folder is not read.

### Two series of one title

Mihon names a series' folder by its source's name and language and the series'
title, so two series of one title at one source (two editions, a remake), or at
two sources of one name, would write to one folder. On a computer or in a tab
the second's chapter replaced the first's of the same name; on THIS PHONE the
first's file was taken for the second's, which was then never fetched and
opened the wrong pages. Mihon's own layout has the same collision.

So before a chapter's place is worked out (a download, a hand-over to the
phone, a round looking for what landed), `ownFolders` (`engine/worker.ts`)
gives every series a folder of its own: where two would meet, one keeps the
title and the other's folder title takes a mark, `A Strip (2)`, then `(3)`,
whichever is free. Folders are compared as a phone's storage compares them,
without case, so `A Strip` and `A STRIP` meet too. The title with its mark is
the series' folder title (`engine_series.title`, a grouped book's
`engine_title`), and the device's backup names the series by it, so the import
finds each folder's own series with nothing else told. The series' own title,
the one every screen shows, does not change: tsundoku's own backup is never
taken as the source's words ([`SERIES.md`](SERIES.md), "Who speaks for the source").

**Who keeps the title:** the one with files in the folder already, then the
one here first (its first chapter's entry, which keeps its id through GROUP
and UNGROUP). One with files is never given a mark: its files are where its
name says, so every existing folder stays readable. Two that both have files
in one folder (downloaded before this) keep sharing it: what each has stays
readable, and a chapter name both have still meets.

`tests/downloads-editions-db.spec.ts` ("two series of one title", and the
phone's cases) downloads both on a computer, in a tab's worker and through the
phone's stand-in, and reads back each file's own chapter.

One title from two sources of different names (`Made Up` and `Made Up Check`,
which read one site, so the series' addresses are the same) is no collision:
each source has its folder. The same spec adds both with ADD, downloads a
chapter of each and finds them at the next start, in every edition, and both
keep their chapters. A phone was seen putting the second's chapters back to
ONLINE at its next start (an emulator, wave 54); the server's side does not do
it with the phone's stand-in, on this code or on wave 54's, so what is left is
the app's own side, which no spec here runs.

## Attaching

**Each worker attaches what it just wrote** (`attachWritten`,
`src/lib/server/import/index.ts`), so a finished chapter opens as soon as its
file lands. The importer is still the one place a file becomes an entry: the
file goes to the source whose folder holds it (the innermost root, since a
device's folder sits inside the library's), and that source's `planOne` plans
its series exactly as the scan's `plan` does (`planMihonSeries`, the same
backup, only the series that folder is; `planAnimeSeries`, the series folder
whole; `planEpubFile`, the book). The plan is written by `writeSeries` with the
scan's own root, `markMissing` and `deviceRoot`, and duplicates are reconciled
for those series. A chapter attaches after the batch's backup is written, so
the backup it plans from already names it. **A backup that can't be written holds
its chapters back**: they stay IMPORTING, it is tried again every 30 seconds,
and nothing more is downloaded until it is written (`nameWritten`,
`engine/worker.ts`), since a chapter attached without it becomes a series of its
own.

**The scan stays the cross-check**, and the way in for everything that arrives
otherwise (files dropped into a folder the importer reads, and the tablet's
`Hentoid/` and `Library/` copies over Syncthing). The workers' specs attach,
then scan, and require every row of the series to be as the attach left it
(`engine-worker-db`, `anime-download-db`, `novel-download-db`). A scan still
follows a download when:

- **a file attached nothing** (no source holds it, or the plan was empty):
  `attachWritten` gives it back;
- **a scan is already running**: it planned before the file existed, and
  writing that plan would mark the new file gone, so the running scan is waited
  out and a scan of its own follows;
- **attaching threw**: logged, and the scan takes over.

That scan comes twenty seconds after the last file landed and never more than
once a minute, so a series downloading chapter after chapter is scanned in
batches. At startup, chapters written but not yet imported (a restart dropped
their import) are scanned the same way.

## The parts

| Part                 | What                                                                                                                                           | Where                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Chapter numbers      | Mihon's chapter recognition, ported: every source but Webtoons returns `chapter_number = -1`                                                   | `src/lib/import/chapter-number.ts`                                         |
| The backup           | A `.tachibk` writer, the decoder's mirror: the manga tsundoku downloads for, their chapters, and source names                                  | `src/lib/import/mihon-backup.ts`, `protobuf.ts`                            |
| The CBZ              | A zip writer (stored, not deflated: pages are already compressed) and ComicInfo, in the shapes the importer reads                              | `src/lib/server/zip-write.ts`, `src/lib/import/comicinfo.ts`               |
| The engine client    | Token, browser User-Agent, `cf-proxy-url`, handles (resend on 409), one call at a time per extension, failures told apart by the body's `code` | `src/lib/server/engine/client.ts`, `protocol.ts`                           |
| Extensions           | Repositories (Keiyoushi's v2 `index.json`), APKs installed only when signed by the repository's key, source preferences                        | `src/lib/server/engine/extensions.ts`, `repo-index.ts`, `apk-signature.ts` |
| The queue and worker | Queued chapters in the database; per source one chapter at a time, pages six at a time, backoff, a CBZ written to a temp name and renamed      | `src/lib/server/engine/queue.ts`, `worker.ts`, `device.ts`                 |
| The screens' backend | DOWNLOAD, the queue, search, preview, ADD, FOLLOW                                                                                              | `src/lib/server/downloads.ts`, `src/lib/server/engine/backend.ts`          |

### The writers

`chapterNumbers` and `chapterNumberOf` port Mihon's recognizer rule for rule,
checked against Mihon's own 90 test cases (`tests/chapter-number.spec.ts`).
`encodeBackup` sits beside `decodeBackup`; the protobuf encoder in
`protobuf.ts` builds its output from chunks, so 30,000 chapters encode (a
spread of one array overflows). `comicInfoXml` sits beside `parseComicInfo`.
`zip-write.ts` writes real CRC-32s and a real date: a CRC of 0 makes Python's
`zipfile` refuse the first member. Each round-trips through the importer's own
reader (`tests/device-writers.spec.ts`). A CBZ's zip index is written last, so
a chapter caught mid-write is refused as unreadable rather than imported
half-done (`src/lib/server/zip.ts`).

### The engine client

`src/lib/server/engine/client.ts`, over the pure `protocol.ts`. Every call
carries the token, a browser User-Agent, the solver and tsundoku's preferences
in replace-present mode. Calls into one extension run one at a time, extensions
side by side. A 409 sends the APK once (checked against its handle). Failures
are read from the body's `code`, so a 429 is `rate-limited` though the engine
answers 500. `fetchProxied` takes pages and streams through `/image/` and
`/video/`, and fetches a page whose address is a site's (not one of the
engine's loopback proxy addresses, not on `ENGINE_URL`) as any address a source
names: without the token, on the internet only (`net-guard.ts`), and up to
64 MB (`MAX_PAGE_BYTES`). `imageType` tells a picture from an error page by its
bytes. The engine's down mark (`engineDownSince`, with its count
`engineDownMark`) is set, where none stands, by a request of the client's that
the engine refused or reset (`unreachable`: a call, or a page through
`fetchProxied`) and by a download's page refused at a tab's port
(`markEngineDown`, from `worker.ts`' `pageAt`; "A download's page in a tab has
a time limit", below), and only the next call that answers (`post`) clears it.
Tested against a fake engine (`tests/engine-client.spec.ts`).

### Extensions and repositories

`src/lib/server/engine/extensions.ts`, over the pure `repo-index.ts` and
`apk-signature.ts` (migration 39). A repository needs a `repo.json` with a
signing key; its index is the v2 `index.json` (Keiyoushi, Yuzono), or
`index.min.json` for older ones. **An APK is installed only when its v2
signature verifies and its signer is the repository's key**: Keiyoushi's index
publishes no per-APK hash, and either check alone passes a forgery (a genuine
signing block on other code, or code signed by anyone). APKs are kept under
their handle in `ENGINE_STORE` (default `TSUNDOKU_HOME/engine/store`). An
update keeps the previous version a week for BACK TO; removing an extension
keeps its sources' preferences. An installed extension updates only from the
repository it came from (`engine_extensions.repo_id`, `listingToInstall`),
even while that repository fails, and from the first that lists it only once
the reader removed that one. A source id belongs to one installed extension:
an install, an update or TRY AGAIN whose sources another installed extension
holds is refused before anything is written, naming it (`refuseHeldSources`).

### The queue and the worker

`src/lib/server/engine/queue.ts`, `worker.ts` and the pure `device.ts`
(migration 40). The queue (`download_queue`) is keyed by entries. The worker
resolves a series at its source (a details call first, so a source whose URLs
moved answers an old URL with its new one, kept in `engine_series`), matches
the source's chapters onto the entries (`matchSourceChapters`: URL, then
recognized number with scanlator, then number; a book of a group, whose
position is its slot and not a number its source gave it, by URL, then by
the one chapter its source lists when it lists exactly one, and never by
number), fetches pages through the
engine six at a time, judges each by its bytes, and writes the CBZ beside its
place, page by page in order as they come, and renames it. One chapter per source at a time, three sources at once.
A failure backs off: 15 s doubling, 60 s doubling for a rate limit or a site's
browser check, capped at 30 minutes; after three tries the chapter is FAILED
and waits for RETRY. A chapter the source doesn't list fails at once, with
no retries. **An engine that doesn't answer is no try** (its connection
refused, as while its container restarts for an update): the chapter stays
QUEUED with `failure = 'down'`, its tries untouched, and is asked again in
30 s (`waitFor` and `DOWN_WAIT_MS`, `src/lib/server/engine/queue.ts`), on a
computer as in a tab and on THIS PHONE, so a restart fails no queue. An
episode waits the same way ([`ANIME.md`](ANIME.md), "Downloading"). **No room
is no try either**, in every edition ("A full device waits"). A row's `error`
is its last failure's words while it is FAILED or backing off, and on a row
waiting for room (`failure = 'full'`) the bytes its lane waits for, or empty
(`roomNeeded`); `waitFor` and RETRY empty it.

**Every lane runs in one shell** (`src/lib/server/engine/lane.ts`): the chapter
worker, the novel worker, the episode lane and the OPDS lane, which downloads
a server's books kept offline ([`OPDS.md`](OPDS.md), "Kept offline"). Each
brings its pass and the rows it recovers; the shell brings the rest, the same
for all four:

- **The rows a stopped process left DOWNLOADING go back to the queue** before
  the first pass, each lane its own, and again after a pass that threw, which
  may not have settled its rows (the database refused even that). A chapter
  worker's pass ends only when every chapter it started has, so nothing still
  being written is put back.
- **A pass that throws is logged and the next waits 30 s** (`AFTER_THROW_MS`):
  the disk or the database, most likely, which three seconds won't have
  mended. Otherwise a pass every 3 s; the first a second after the start (the
  episode lane's a second and a half).
- **One lane of a kind runs in a process.** A second start, which a dev
  server's reload makes with a fresh module, stops the first, waits for its
  pass to end, and only then recovers. SIGTERM, SIGINT and
  `sveltekit:shutdown` stop every lane.
- **Every lane's failure lands in one place** (`settleTry`): a wait, which
  spends no try, or a try counted with its backoff. What waits is each kind's
  to say:

| Lane                           | Runs on                       | Waits, with no try spent                                                                                                                                                                                 |
| ------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chapters (`worker.ts`)         | a computer, a tab             | an engine not answering (`'down'`, 30 s); no room, or a write refused for it (`'full'`)                                                                                                                  |
|                                | a tab                         | no network (`'down'`)                                                                                                                                                                                    |
| Novels (`novels/downloader`)   | a computer, a tab, THIS PHONE | no room, or a book's write refused for it (`'full'`)                                                                                                                                                     |
|                                | a tab, THIS PHONE             | no network (`'down'`, the batch stops)                                                                                                                                                                   |
| Episodes (`anime/download`)    | a computer, a tab             | an engine not answering; a source's failure when the engine's mark was set during this try; no room, or a write refused (`'full'`), then on a computer until the disk has more than the refused try took |
| The phone round                | THIS PHONE                    | the app's own; what this side hands over waits per chapter (`hold`), and `'down'` as a chapter's                                                                                                         |
| A server's books (`opds/keep`) | every one                     | no network (`'down'`); nothing else: a book past the room is TOO BIG at once, never a wait                                                                                                               |

Each lane's room is the rule in "A full device waits"; the cases are each
lane's spec's (`tests/downloads-editions-db.spec.ts` for chapters,
`tests/novel-download-db.spec.ts` and `tests/novel-download-tab-db.spec.ts`
for novels, `tests/anime-download-db.spec.ts` for episodes) and the rule's own
`tests/worker-shell.spec.ts`.

The phone round is no timer: the app downloads, and `syncPhone` asks it at the
start, while a screen listens and after every press. It takes the shell's
guard and stop, and its failures land in `settleTry`, but no pass every 3 s.

**A download's page in a tab has a time limit**, 180 s from the ask to its
last byte (`PAGE_WAIT_MS`, `worker.ts`), after which it is the source's try,
unless the engine was marked down at any time since the chapter's try began:
then it is a wait with no try, as any `down` is, even if the engine answered
again before the limit (a restarted engine lost the call). That is told by
`engineDownMark` (`engine/client.ts`), a count of the client's marks that
moves only when a mark is set where none stood, and that the answer that
clears a mark leaves where it was. `downloadChapter` reads it once, when the
try begins, and both attempts of a page, and every page of the chapter,
compare the count at the limit against that one reading. So a mark set and
cleared inside the wait is seen however briefly it stood, and a second
attempt that waits behind the engine its first attempt found down is a wait
too, not the source's try. A mark from before the try is not the try's: the
try's own `getPageList` is asked fresh (page tokens die with an engine
restart), and its answer clears any mark before a page is asked.

**A page refused or reset at the engine's port marks the engine down** as a
refused call does (`markEngineDown`, `engine/client.ts`, called from `pageAt`'s
catch), because a port that refuses a page is an engine that is not answering.
So a first attempt refused at the port, then a second that waits to the
limit, is a wait with no try: the refusal moved the count the try read. A
computer's page already did this, since `fetchProxied` reads a refused or reset
connection to the engine through `unreachable`. In a tab the refusal cannot
come from a source. The engine answers its own failures, a source's included,
with a status (a 500 with its trace, a 503 before it has started), which
`pageAt` reads as the source's try or as not found; and the tab's port
(`web/engine-port.js`) refuses a fetch only when the engine is off, failed, or
still starting after 120 s, when it stopped while the call was in it, or when
no answer came back (an `ERR`, or no frame). The case is
`tests/downloads-editions-db.spec.ts`' page whose connection the stand-in
resets.

The mark is what every NOT ANSWERING reading shows: the series screen's
DOWNLOAD row (`seriesDownloads` answers `down`, which a tab words
`○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB · SINCE …`, "The series
screen" below), with DOWNLOAD refused while it stands (`queueSeries`);
/downloads' NOT ANSWERING band, dated by `notAnsweringSince`, drawn only when
the queue itself can't be read; MOVE's NOT ANSWERED SINCE; and the episodes
lane, where a source's failure is a wait when the mark was set during the
episode's try, so a page refused in the chapter lane counts for an episode in
the same tab: the same engine, the same outage. Only the next call through the
client that answers clears it; a page that comes, through `pageAt` or
`fetchProxied`, does not. In a tab that call is at the latest the chapter's
next try's page list, `DOWN_WAIT_MS` (30 s) after the wait, or, with the queue
paused or empty, the next call BROWSE or REFRESH makes: the lifetime a refused
call's mark already had.

The mark's time is set only once per outage (`unreachable` and
`markEngineDown`, `engine/client.ts`: only where none stands,
`if (downSince === null)`): an engine refused again while a mark stands keeps
the first mark's time and count. For a
page that hides nothing. Since no mark stands when the first page is asked, a
page asked while a mark stands belongs to the try that set it, whose count
has already moved, and the rule cannot tell one outage from two in the same
try, nor needs to. This rests on `chapterAtSource` asking for the page list
fresh on every try: a list kept between tries would let an old mark stand into
the page waits again. The rule is bounded by the try. A mark set and cleared
during the first attempt makes the second attempt's wait a wait as well,
though the engine answered between, because the count cannot tell when an
outage ended; the next try, `DOWN_WAIT_MS` (30 s) later, takes a reading of
its own, so a source that keeps hanging behind an engine that answers still
spends its tries and ends FAILED. The cases are `tests/worker-shell.spec.ts`'
(a page asked for directly, through `fetchPage`, either with a try's reading,
as a second attempt asks, or with the count read at its own ask) and
`tests/downloads-editions-db.spec.ts`' (the chapter's try through `runOnce`,
on a shorter limit only tests set, `pageWaitMs`).

One limit on the whole, not on a quiet spell: the port answers a call whole
or not at all (`web/engine-port.js`), and a download's call waits behind every
reader's page and up to twelve pictures or slices (`web/engine-queue.js`).
Longer than the port's own wait for an engine that is starting (120 s), so a
starting engine fails as not answering, with no try. A page given up is not
taken out of the engine's line, since neither the port nor the line reads a
signal: it is fetched when its turn comes and its answer dropped, one turn of
the line the lane loses behind its next try.

The 180 s was measured against the stand-in engine of
`web/tests/downloads.e2e.ts`' world (behind the real `web/engine-queue.js`),
not a real engine on a real source: 12 download pages of about 2 MB each, timed
from the tab's ask to the answer while a reader kept two (or four) asks of its
own pages in flight. With the stand-in answering at once the worst was 0.44 s;
with every page taking it 1 s the worst was 28.7 s and the median 27.6 s,
alike in Chromium (three runs) and Firefox. A tab keeps two download asks in
flight and each is passed by up to twelve pictures, so the worst is about 28
pages of the engine's own time however hard the reader pulls, and the limit
holds while the engine takes up to about 6 s a page. A real engine's page
time on a real source is not measured here. Measured on 2026-12-27 and 28, on
the commit after `86ec2d8c` (the down mark above), by a temporary case in
`web/tests/downloads.e2e.ts`, not kept, that wraps the tab's `__engineCall`
binding to time each call by its download mark, delays every `/image/` call of
the stand-in by `MEASURE_DELAY` ms, and keeps `MEASURE_READERS` reader fetches
in flight: `MEASURE_DELAY=1000 MEASURE_READERS=2 npx playwright test -c
playwright.web.config.ts web/tests/downloads.e2e.ts -g MEASURE --project=chromium
--workers=1 --repeat-each=3`.

#### What a stopped process left

Every writer writes beside its file as `.partial` (the episode's sprite as
`.partial.jpg`, since ffmpeg picks its encoder by the extension) and renames it
once whole. **One sweep at start-up** (`src/lib/server/partials.ts`, from
`init` in `hooks.server.ts`, before any writer starts) takes what a stopped
process left half-written:

- **In a tab and on THIS PHONE, every one.** The server is the only writer of
  a `.partial` there: one tab leads and serves (`web/boot.js`, `lead`), and the
  phone app's copiers write `.part`, which the sweep never touches.
- **On a computer, one whose writer is gone**: the pid its name carries is not
  running, or nothing has written to it for an hour. A second process may share
  the data folder (a second server on it, or the launcher's handover at an
  update), which is why the cover and book writers put their pid in the name.
  Every writer writes as it goes (a page, a piece, ffmpeg's output), and none
  is quiet for an hour while it lives; the comic cache already forgets a
  half-unpacked comic after an hour (`rar.ts`). A fresh one with no pid is left
  for the next start, and the next download of that file writes over it.
- **The phone's downloads folder waits for the app.** It is the app's, so the
  start-up sweep leaves it, and `settleDownloaded` sweeps it once the app's
  `refresh()` has answered (`run.ts`, `settle`); a tab's downloads folder goes
  the same way.

**The sweep never stops a start.** A file it may not remove (a read-only share,
one a container left as root, a share that answers busy) is left with a warning
naming the file and its writer, and the sweep goes on to the next; should the
sweep itself fail, `init` logs `[downloads] the start-up sweep failed` and
starts the fills and the keep lane all the same. What it leaves, the next start
takes once it can.

**Each path that takes a waiting episode out of the queue takes its `.partial`
itself.** The sweep looks for an episode's only beside one still queued, and on
a computer leaves a fresh one with no pid for the next start. So a process
stopped mid-episode, started again within the hour, and the episode then taken
out of the queue would leave it where no start looks again. Each of these
removes that episode's `<episode path>.partial` (and the
`<episode path>.body.partial` a keep with no ffmpeg writes first, in a tab and
on THIS PHONE, `media/keep.ts`), in every folder of its series
(`episodePartials`, `partials.ts`, which reads the folders as the sweep does and
never calls the writer's `episodePlace`, which may claim one):

- DEQUEUE (`dequeue`, `engine/queue.ts`), at once;
- a series' removal (`removeSeries`, through `Leftovers` and `dropLeftovers`,
  after the commit, for every path in doc/DELETING.md's "One way out" that drops
  its files);
- DELETE of one episode (`deleteBook`, `delete.ts`), after the commit;
- MOVE and MOVE BACK of a queued episode with no partner (`applyMove`,
  `applyMoveBack`, `move.ts`), once the move has committed. The names are read
  before the move's first write: the renumbering after its additions
  (`resequenceAnime`) moves a film part's name with its position (`filmFile`),
  and MOVE BACK deletes an episode the source it leaves had added, with no file,
  before its queue drop, which takes the row the name is read from.

No other path leaves one: the lanes delete their own row once the file is whole,
and the rest that delete a queue row or an entry (`noFile` and `settled` in
`downloaded.ts`, a server's book in `opds/keep.ts`, `prunePageless` and a cloud
folder's take-out in the importer) reach only a chapter, a server's book or an
entry with its file. REMOVE of an extension takes no episode out of the queue at
all (`queuedFrom`, `engine/manage.ts`, reads only `mihon:` keys).

The hour does not apply there: only a row that is not `downloading` is taken,
and no lane of this process is writing that row's file. On a computer another
process may be: at the launcher's handover the new process's lanes `recover` at
their first pass, which puts the old process's row back to `queued` while the
old process may still be writing it (a lane waits only for an old lane of its
own process, `engine/lane.ts`). A DEQUEUE, a removal or a MOVE in the new
process then takes that file all the same, which is what is meant: the episode
is no longer wanted. The old process's try finds no file to probe or rename, and
fails (`anime/download.ts`); with another server to try it tries that one, whose
file lands with the queue row already gone, or, should the old process end
first, is left where no start looks. A downloading row's file is its lane's,
which renames it whole or removes it when its try fails: DEQUEUE leaves the row
too, and MOVE takes the row out of the queue all the same. Both of the writer's
names are tried in each folder, a film's and a season's episode's, so a kind
changed since the file was begun still finds it; a name no file has costs an
unlink of nothing. In a tab and on THIS PHONE the start-up sweep takes every
`.partial` anyway, so there this only frees the room before the next start.

It walks the writers' folders only, never the library, which may be a NAS of a
hundred thousand files, or OPFS, where a walk costs, and in them it stats only
a `.partial`, reading which names are folders off the folder's own listing. The
list, each with its writer, is `places()` in `partials.ts`: the downloads
folder (chapters), the device's `autobackup` (its backup),
`devices/tsundoku/Library/Novels` (novels), the folders of each series with an
episode in the download queue, its own and its seasons' as `anime_series` and
`series_season_facts` name them (episodes: an episode's `.partial` lies only
beside one the lane was downloading, which the queue keeps across a stop, so
the rest of the library's anime is never walked), `OPDS/` (a server's books),
the covers folder and its `books`, `works`, `volumes`, `pages`, `episodes` (an
episode's picture and sprite), `seasons` and `comics` (an unpacked comic, a
folder taken whole), `cover-pictures`, `backups` (snapshots), and the engine's
store, its `icons` and the novel plugins'. A new writer is added there. Clips
write `.part` and sweep their own (`sweepClips`, which never takes a clip
`holdPart` holds), and a backup's mirror writes over its own `.partial` at its
next run.

**The device's backup carries the library's own keys and URLs**, never the
source's new ones, and a series' folder title is fixed at its first download
(`engine_series.title`), since the importer pairs a folder with its series by
it; it takes a mark only where it would share another series' folder ("Two
series of one title", above). Tested end to end on a series whose source moved its URLs
(`tests/engine-worker-db.spec.ts`). A chapter's number is its position, but a
grouped book's position is its slot in the group ([`BOOKS.md`](BOOKS.md)), so
its number is read from the source's own name for the chapter, as Mihon reads
one, and is unknown (-1) when the name has none or isn't kept.

### The screens' backend

`engine/backend.ts` answers every call the screens make, from tsundoku's
queue. On the engine a chapter is its entry, a source's manga an opaque id of
source and URL (`<source>~<url>`), and IMPORTING is a chapter written
(`engine_chapters.downloaded_at`) and not yet imported. The screens' shared
types live in `server/download-types.ts`, the library queries in
`library-sources.ts`, the live watcher in `downloads-watch.ts`.
`tests/engine-backend-db.spec.ts` covers it, and `tests/downloads-flow.e2e.ts`
drives the screens against a fake engine. A cover still being fetched when
UNDO removes its series is not written: the cover writer checks the series
still exists, since its id goes to the next series.

## Keys

A series stays `mihon:<source id>:<url>`, a chapter its URL, as Mihon keys
them. Two things sit under that:

- **Memos.** Some sources hang a memo off a URL as
  `<url>|mangayomi-memo|<json>`. The key is the part before the marker; the
  memo is kept beside it and sent back on every call.
- **A source's URLs can move.** An extension can switch every URL to a new
  scheme while the library's series are keyed by the old one. A details call
  on an old URL returns the new one: the new URL becomes an alias of the
  series' key, never a second series.

## The series screen

- **DOWNLOAD** sits under CONTINUE, shaped like the SOURCE row: what's missing,
  what's under way, then **NEXT 10** (accent) and **ALL N**. NEXT 10 queues at
  once: the next unread chapters with no file, in reading order. When nothing
  of the series is on disk yet, it reads **FIRST 10**. ALL N asks first: the
  span, the size at this series' own average chapter, the queue it joins, and
  that read chapters are left out. The confirmation is a URL
  (`?download=all`), so it opens without script too. Read chapters with no
  file are never in either.
- **ALL N counts what it can queue**, so its number can be smaller than the
  line's count of unread chapters not downloaded, which includes those already
  queued. **Ten or fewer to queue** shows one cell (`NEXT 7`) rather than NEXT
  and an ALL of the same chapters.
- The action (`?/download`, `queueSeries`) answers `{ queued, missing,
already }`: `already` counts the chapters it was asked for (every unread one
  for NEXT and ALL) that are queued, downloading or waiting to be imported, so
  a press that queues nothing because everything is under way can say so; the
  end page's DOWNLOAD FIRST 10 says `ALREADY QUEUED` from it. That cell posts
  `which=first`: the first ten unread chapters in reading order whatever their
  state (queue the file-less, retry the failed, count the rest as `already`),
  so a second press asks for the same ten, where NEXT 10 would move on to the
  next ten. The series screen's band reads `queued` and `missing` only.
- **A series a source serves reads online instead**
  ([`READING-ONLINE.md`](READING-ONLINE.md), "Manga online"): its rows open,
  and downloading is the ↓ cell at the end of each row (RETRY on a failed one).
  What follows is how a row behaves where nothing reads online.
- **The row is the button.** A tap on a chapter with no file queues it, and a
  tap on a failed one retries it. A long press still marks through. Each row
  says where it is in its status column: QUEUED, DOWNLOADING · 31 / 54 with an
  ink bar (accent stays reading's), FAILED · 3 TRIES with a 3px ink rule on its
  left edge, IMPORTING (written, not yet attached; rare, see "Attaching"), then
  the plain row.
- **A queued row its lane holds for room says so**, as `/downloads` does ("A
  full device waits"): `NO ROOM · WAITS FOR 1.2 GB` with the size its lane
  wrote, `NO ROOM` alone where none was written (a novel's, or a lane only a
  refused write holds), and QUEUED again once room comes (`roomCame`). The
  room is put on in `seriesDownloads` (`src/lib/server/downloads.ts`), where
  every family's states meet, from the queue's own rows by entry: a queued
  state whose row is `failure = 'full'` carries `room` (`roomWaitOf`), and no
  other state carries the key at all, so each downloader's answer keeps its
  shape. `downloadStatus` draws it through `queuedStatus`.
- **Its words follow the row's width, not the screen's.** `roomWords` gives
  the three lengths, `NO ROOM · WAITS FOR 1.2 GB`, `NO ROOM · 1.2 GB` and
  `NO ROOM`; both lists draw all three and show one. From 1024 px the series
  screen puts the list beside its 440 px panel, with the desktop's 248 px
  sidebar beside both (a fine pointer), and the TV (doc/TV.md, 960 px) beside
  a 352 px panel: there a wide screen's list is 336 px (desktop 1024) to
  592 px (1280), and the TV's 480, narrower than a phone's. So each row is a
  container (`container-type: inline-size` on the `li`, which holds nothing
  positioned) and the words switch on `@container`, the way the source
  screen's WAITS line does. From 600 px, where the episode row draws its
  picture, a row's other boxes take 248 px of an episode row and 184 px of a
  chapter row (whose scrub rail is beside the row, not in it); a form is kept
  while it leaves the title 100 px in Portuguese, the wider: the long words
  (216 px) down to a 564 px episode row and a 500 px chapter row, the size
  (152 px) down to 500 and 436, NO ROOM below. Below 600 px the rule is the
  screen's, as before: an episode's row says `NO ROOM · 1.2 GB`, as
  `/downloads`' phone does, and a chapter's row `NO ROOM` alone, its ↓ cell
  beside it. Every other state's words are untouched: the chapter row's
  `.long` / `.short` pair still switches at 599 px, and a room-waiting row
  has its own. Measured in `tests/downloads-flow.e2e.ts` (`Episode 1` and
  `Chapter 12`, title px with the marked row's words, English / Portuguese):

  | layout       | row (episode / chapter) | episode says     | episode title | chapter says     | chapter title |
  | ------------ | ----------------------- | ---------------- | ------------- | ---------------- | ------------- |
  | phone 360    | 360 / 260               | NO ROOM · 1.2 GB | 108 / 84      | NO ROOM          | 112 / 88      |
  | phone 412    | 412 / 312               | NO ROOM · 1.2 GB | 160 / 136     | NO ROOM          | 164 / 140     |
  | tablet 600   | 600 / 472               | the long words   | 144 / 136     | the long words   | 152 / 144     |
  | tablet 800   | 800 / 672               | the long words   | 344 / 336     | the long words   | 352 / 344     |
  | desktop 1024 | 336 / 208               | NO ROOM          | 32 / 8, cut   | NO ROOM          | 40 / 16, cut  |
  | desktop 1100 | 412 / 284               | NO ROOM          | 108 / 84      | NO ROOM          | 116 / 92      |
  | desktop 1200 | 512 / 384               | NO ROOM · 1.2 GB | 136 / 112     | NO ROOM · 1.2 GB | 144 / 120     |
  | desktop 1280 | 592 / 464               | the long words   | 136 / 128     | the long words   | 144 / 136     |
  | TV 960       | 478 / 350               | NO ROOM          | 167 / 140     | NO ROOM          | 191 / 164     |

  (The row is the button's box; a chapter's ↓ cell is beside it.) At desktop
  1024 even a plain QUEUED row's title is cut (40 px, 32 in Portuguese): the
  list is narrower than the two-column layout was drawn for. There the
  marked row says the shortest words there are, and its title gives up only
  what `NO ROOM` takes beyond `QUEUED` (8 px; `SEM ESPAÇO` beyond `NA FILA`,
  24). Before the rule followed the row, the long words cut the title to
  0 px at desktop 1024, 1100 and on the TV, and to 48-64 px at 1200, where
  the plain row kept 208-224. A film's one file is not a row: its DOWNLOAD
  row still says QUEUED (SeriesPanel's `filmDownloadRow`).

- **A failure says how often it was tried**, not why: `FAILED · 3 TRIES`. The
  queue keeps the reason in a word (`download_queue.failure`), and no screen
  shows it. The exception is an episode whose host turned the file away: its
  row says the host's part under FAILED, `THE HOST REFUSED THIS VIDEO` where
  the list is wide and `HOST REFUSED` elsewhere, the player's own short words.
  `/downloads` says it too, `FAILED · THE HOST REFUSED THIS VIDEO · 3 TRIES`
  ([`ANIME.md`](ANIME.md), "Downloading"), and says why an episode a tab
  doesn't keep yet failed, which this row does not ("The queue").
- **SELECT** puts DOWNLOAD first in the bulk bar, counted: the selected
  chapters it would queue or retry. On a phone the five actions wrap into two
  rows.
- **FILE** counts the queue: `393 OF 612 DOWNLOADED · 4 QUEUED · 1 FAILED`.
- **No extension for its source**: no DOWNLOAD row and no disabled button. The
  FILE line says it once, `BATO.TO · NO EXTENSION HERE`, named by the series'
  `source` tag: no extension installed here carries the source, so tsundoku
  cannot download it. A repository that lists an extension carrying the source
  (BROWSE, [`BROWSE.md`](BROWSE.md), "Extensions and repositories"), or MOVE to
  a source that has one, is the way out.
- **The engine not answering, or the device offline:** the row stays where it
  was, with its cells at 0.35, and the second line says why: `○ NOT ANSWERING
· THE EXTENSION ENGINE ON THE WORKSTATION · SINCE 14:02` or `○ OFFLINE ·
DOWNLOADING NEEDS THE WORKSTATION` (in a tab, `DOWNLOADING NEEDS THE INTERNET`).

## The queue

`/downloads`, reached from a **QUEUE** cell in the library's top bar (QUEUE
over its count, before SELECT, only while something is queued) and from
**DOWNLOADS** in the desktop sidebar's foot (always there, under HISTORY) and
in MORE. With no engine set up it is a server's books kept offline alone, and
404 while the viewer sees none ("Turning it on").

- A progress band names what's downloading now and links the last hour's
  arrivals to the NEW shelf: what's finished is the NEW shelf's business, not
  the queue's.
- **01 — FAILED** comes first, with RETRY ALL, and RETRY and ✕ on each. ✕
  takes it out of the queue, and the chapter stays NOT DOWNLOADED. Each is
  titled by its series and its number: `Lindenborough Heir · Chapter 14`, and
  an episode by its episode number, `Tidewait Show · Episode 9`, in the words
  an opened group's rows use (`failedTitle`, `src/lib/library/downloads.ts`;
  the failure carries the same `episodes` its group would). With no number it
  says its name; an episode with neither says its series alone.
- **02 — QUEUE** lists series in the queue's order, each with its count and
  span. MORE ↓ opens one (`?open=<series>`, so without script too): ↑ TO THE
  TOP, CANCEL N, and its next four chapters. After twenty series,
  `+ N MORE SERIES`.
- **An opened group's row says what it waits for.** QUEUED, or, for the row
  its lane marked for room (`failure = 'full'`, any lane's), `NO ROOM · WAITS
FOR 1.2 GB` with the size its lane wrote (`roomNeeded`; "A full device
  waits"), `NO ROOM · 1.2 GB` below 600 px, and `NO ROOM` alone where no size
  was written: a novel's row, or a lane only a refused write holds. The words
  are `queuedStatus` (`src/lib/library/downloads.ts`), read from the queue's
  own rows by entry, since the engine's items carry no failure.
- **FAILED says why where the row knows.** An episode whose host turned it
  away says the host's line; one sent in a way a tab doesn't keep yet
  (`failure = 'not-yet'`, final at once) says its reason, the episode lane's
  error with its `Not kept in a tab yet: ` taken off, upper-cased as the
  host's line is: `FAILED · AN HLS OF MPEG-TS SEGMENTS ISN’T KEPT IN A TAB YET
· 1 TRY`. It is decided by the row's failure, never by its words
  (`failedWhy`), wraps as the host's line does, and is the server's English in
  either language ([`I18N.md`](I18N.md)). A chapter's failure says no reason.
- **KEPT OFFLINE** comes after the queue's sections: a server's books kept
  offline, which wait in the same table in a lane of their own (`kind`
  `opds`). A group per series with KEEPING BOOK n OF m, MORE ↓ for its books'
  states, and CANCEL N as its one action (`?/keepCancel`); no ↑ TO THE TOP,
  RETRY or ✕. What it shows and why is in [`OPDS.md`](OPDS.md), "Kept
  offline". The QUEUE cell and the progress band count chapters, episodes
  and novels only, and NOTHING QUEUED is not drawn while a book is listed.
- **PAUSE / RESUME** in the top bar stops and starts the worker
  (`settings.downloads_paused_at`). It does not hold a server's book, whose
  lane PAUSE leaves alone. RESUME is the accent cell while paused, and
  the band says since when, by tsundoku's own clock.
- The library shows failures as a band, like POSSIBLE DUPLICATES:
  `05 DOWNLOADS FAILED`, the series, REVIEW →.

**Hidden means hidden.** With reveal off, a hidden series' chapters aren't
listed, named or counted: not in the queue, not in the QUEUE cell, not in the
failures band. A queue of hidden series alone reads as empty. Every action
re-reads the queue and acts only on what the viewer can see. A band that speaks
for the whole queue, NO ROOM LEFT, says what the viewer's own rows do: a hidden
series' chapter moving does not take it off for a viewer without reveal.

**Cost.** The queue is tsundoku's own table (`download_queue`), read on every
page load for the QUEUE cell; nothing goes over the network for it.

**A moved series' queue.** A move ([`MOVE.md`](MOVE.md)) keeps a queued
chapter whose number the new source has, and deletes one whose number it
doesn't (the comparison counts it as `HAS NO PARTNER · LEAVES THE QUEUE`). A
chapter kept from the old source downloads from that source, not the series'
new one: the queue row's lane is `entries.origin_source` when it is set.

## Finding a series, and adding it

The library's search keeps its own results, and after them **SEARCH THE
SOURCES** carries the same query to `/downloads/search`. With no titles found,
that row is all there is. There is no second search field. To browse a source
rather than search it, BROWSE ([`BROWSE.md`](BROWSE.md)).

- **Which sources are asked:** the installed extensions the library already
  reads from (MangaDex's English source, not its forty other languages), and
  every source BROWSE lists (its languages rule, [`BROWSE.md`](BROWSE.md)), so
  a new library that reads from nothing still asks a source just installed. A
  source with more than half of its series here hidden is asked only while
  reveal is on, and with reveal off it isn't counted either: its results would
  put adult covers on a screen that promised none. Novel plugins are asked the
  same way ([`NOVELS.md`](NOVELS.md), "Browsing and adding"). `?source=<id>`
  asks just one, and lists all it found.
- **Which of them a search asks first** (c1142, 2026-11-27; handoff
  `pinned-sources` in tsundoku-design). Asking every source of the kind was
  dozens of sites per search, and in the web edition seconds of Java each, one
  call at a time. So a search asks the **pinned** sources of its kind (PIN on
  BROWSE's rows and a source's page, below and [`BROWSE.md`](BROWSE.md)), and
  the rest only when asked to. `planAsks` (`src/lib/library/search-asks.ts`)
  decides, and `tests/search-asks.spec.ts` holds its cases:
  - **Pinned of the kind:** those, in their usual order. ASKS at the KIND
    band's end says `PINNED n · ALL SOURCES N`.
  - **None of the kind pinned:** its last browsed, up to four (BROWSE's
    RECENT, `browse_recent`), and with none browsed either, every one of its
    kind. The pair's first cell then says `LAST BROWSED n`, or `PINNED 0` with
    ALL SOURCES lit.
  - **A band says why** under the KIND band, with one press to pin:
    - _NOTHING PINNED · ASKED THE 4 LAST BROWSED_, offering PIN THE N YOU READ
      FROM (the sources the library holds series from, never pinned on their
      own: the owner's call), else the ones that found it.
    - _NO ANIME SOURCE PINNED · ASKED …_ when other kinds have pins.
    - _NOTHING PINNED OR BROWSED YET · ASKED ALL N_, offering PIN THE N THAT
      FOUND IT once their answers land. The web edition adds SLOW IN THE WEB
      EDITION.

    One source is named instead (PIN ANIMEPAHE). The press posts `?/pin` and
    the search asks those from then on.

  - **ASK THEM** (`?all=1`): one ruled row under 01's results, _38 MORE MANGA
    SOURCES NOT ASKED · WHAT IS HERE STAYS_, and ALL SOURCES in the pair, the
    same link. Asked, 01's results stay as they were (their answers are kept,
    c1141, so nothing is asked again), and **02 — THE OTHER 38** fills under
    them. It holds for that search's address, so back and reload keep it, and
    the next search starts at pinned. `?source=` still asks just the one named.
  - The library's own SEARCH THE SOURCES row says what it will ask: _4 PINNED
    MANGA SOURCES_, _THE 4 LAST BROWSED_, or the count of all.

  A pin is kept as a source's switches are, `source.pinned:<id>` = `1` in
  `settings` (`pinnedSources`, `setPinned` in
  `src/lib/server/engine/source-flags.ts`), so every device that reads the
  library agrees. It is not one of `SOURCE_FLAGS`, since EXTENSIONS' SELECT
  offers those in bulk and the design draws no PIN there. There is no limit:
  BROWSE's 01 — PINNED always counts them, and past 12 adds A SEARCH ASKS
  THEM ALL. `tests/browse-pinned.e2e.ts` holds the screens.

- **A KIND band over the sources' tabs**, in their idiom: `ALL`, the default
  and every source as above, then one tab per kind an installed source serves,
  in the registry's order (`MANGA`, `NOVELS`, `ANIME`; English, as
  `/downloads` is). A source's kind is its family's (`kindOfSource`,
  `src/routes/downloads/search/kinds.server.ts`: `sourceFamily`, then
  `SOURCE_KINDS[family]`), so a Mihon source of manhwa is a manga source and
  MANHWA is never a tab. `?kind=<kind>` asks only that kind's sources, in the
  load and in `/downloads/search/ask` both (a re-ask under a kind 404s for
  another kind's source), so an anime search does not wait on twenty manga
  extensions; the sources' tabs under it are that kind's ALL and its sources,
  and a source's tab keeps the kind. `?source=` still names one source under a
  kind, whatever its kind. A library kind no source family stores asks the
  kind serving its medium (`?kind=manhwa` or `doujin` is `MANGA`). A word that
  is no kind, or a kind whose medium no installed source serves, is ALL. Each
  kind tab counts the hits its sources found so far; a kind
  this search did not ask, and ALL under a kind, show `—`. With sources of one
  kind only the band is not drawn, since ALL already is that kind. The library
  hands its kind on: filtered to one, its search cell opens
  `/search?kind=<kind>`, which keeps it as the typing replaces the address,
  counts that kind's sources on SEARCH THE SOURCES →, and opens it with the
  kind. A TV draws the band as one more row of links above the sources'.
- **One search, asked once** (c1141, 2026-11-26). Each kind tab is its own
  load, and each used to ask its sources again, though ALL had just had their
  answers; in the web edition that is seconds of Java a source, one call at a
  time. Now a source's answer to a query is kept for ten minutes
  (`keptSearch`, `src/lib/server/search-kept.ts`, used by
  `engine.searchSource` and `novelSearch`), the promise itself, so a kind
  picked while ALL is still asking waits on ALL's call. What is kept is the
  source's own answer, not the hits: IN LIBRARY and SAME TITLE are worked out
  again on every load. A failure is not kept, so the next load asks again;
  TRY AGAIN (`/downloads/search/ask`, and MOVE's `series/[id]/move/ask`)
  asks afresh and keeps that answer; MOVE's listing shares the kept answers
  ([`MOVE.md`](MOVE.md), "Asked once, asked again"). A
  reload within the ten minutes is answered from what is kept. Nothing is
  written to the library, and a restart forgets it all.
  `tests/browse-search-kinds.e2e.ts` counts the engine's calls: ALL, ANIME, a
  reload and ALL again ask each source once in all.
- **Results fill in source by source.** Each source is asked at once, as a
  promise of its own that the page streams in, and the list is in MOVE's order
  ([`MOVE.md`](MOVE.md), "The candidates, and picking one"): the sources with
  results first, in the order they answered, each named with its language; the
  ones still asking as one line, `N STILL ASKING`, naming one passing its
  site's check (BROWSER CHECK · ASKED 18 S AGO; [`BROWSE.md`](BROWSE.md), "A
  site's check"), with two dashed rows until the first result; then
  `N FOUND NOTHING` and `N DID NOT ANSWER`, folded at the end. TRY AGAIN and
  TRY ALL AGAIN ask only the failed sources again (`/downloads/search/ask`). A
  source lists three results under ALL, then `+ N MORE FROM …`. Without script
  a streamed promise never resolves, so the server waits for every source and
  sends the answers whole, and TRY AGAIN opens that source's tab.
- **What a result says:** **IN LIBRARY** (the same source and URL as a series
  here, which it opens), **SAME TITLE IN LIBRARY · FROM …** (the same title
  from another source, to head off a twin; with reveal off a mostly-hidden
  source isn't named), or the source's author and status. A hidden series is
  dropped from the results with reveal off, not dimmed. Covers come through
  tsundoku (`/api/downloads/engine-image/<token>`), as the library's 400px
  WebP, since the browser can't reach the engine.
- **The preview** (`/downloads/source/<manga>`) fetches the manga and its
  chapters from the source, streamed in, and shows them in the series screen's
  layout, with **+ ADD TO LIBRARY** beside reading. A result tsundoku already
  has opens its series instead. Opened from BROWSE, its back cell says BROWSE
  and returns there. It shows no alternative titles, since sources don't hand
  them over separately, and its SOURCE row shows the source's site and OPEN ↗
  but no "updated" time, since a source doesn't say when it last changed.
- **DOWNLOAD on the preview**: the library series' row, under the bar, counted
  from the source's list less what a browsing record has read
  (`143 unread chapters not downloaded`, `ADDS IT TO YOUR LIBRARY FIRST · IT
ASKS`), with FIRST 10 and ALL N. A download lives in the library, so each
  cell asks first, in the app's own ConfirmSheet, never the browser's
  `confirm()`: **DOWNLOADING ADDS IT TO YOUR LIBRARY**, what it will download,
  that UNDO takes it back, and **ADD AND DOWNLOAD** / CANCEL. Confirmed, the
  `addDownload` action adds it, queues FIRST 10 or ALL through `queueSeries`
  (the series screen's own DOWNLOAD logic, shared so the two can't count
  differently), and lands on the series with the ADDED band saying
  `12 CHAPTERS · 10 DOWNLOADING` (`?queued=`). The add stands if the queue
  doesn't answer; the band then says `NOT QUEUED · DOWNLOADING ISN’T
ANSWERING` and the DOWNLOAD row says why. The row is there because ADD alone
  is too small a button to find downloading by. An anime's preview has no
  QUALITY choice here: it downloads at SETTINGS' default.
- **ADD TO LIBRARY** writes the series into tsundoku's library at once, every
  chapter NOT DOWNLOADED, through the Mihon importer's own plan (`planMihon`)
  and writer (`writeSeries`), keyed as the tablet's backup would key it. It
  lands on the new series with an **ADDED TO THE LIBRARY** band, whose second
  line puts it on a shelf ([`SERIES.md`](SERIES.md), "Shelves in the ADDED
  band"), and FIRST 10. START is dimmed until chapter 1 has a
  file. From a source that adds its series hidden, outside reveal, it lands on
  the source's page (or BROWSE) with ADDED TO THE LIBRARY, AND HIDDEN, whose
  second line puts it on a shelf too ([`BROWSE.md`](BROWSE.md), "Shelves in
  the ADD band").
- **Many at once** ([`BROWSE.md`](BROWSE.md), "The press"): SELECT in a
  source's catalog adds the ticked series one at a time per source, each
  through this same ADD (`addToLibrary`, ADDED HIDDEN watched the same way)
  and, for ADD + FIRST 10 EACH or ADD + ALL, this same `queueSeries` with
  `next` or `all`, so a press can't count or queue differently from one
  preview's ADD AND DOWNLOAD.
- **UNDO** takes it out again while nothing of it is downloaded or read, and
  goes back to the preview. After ADD AND DOWNLOAD, its queued chapters go with
  it (the queue's rows cascade). It isn't a delete: no tombstone, so it can be
  added again.

## Moving a series to another source

The series screen's SOURCE row offers **MOVE →** to `/series/[id]/move`, which
searches the sources, compares a candidate by number, and moves the series
itself, keeping its files, its reading and everything else done with it.
[`MOVE.md`](MOVE.md) has the rules. What matters here: a move queues nothing,
FOLLOW keeps doing what it did from the new source, and a queued chapter the
new source doesn't number at all leaves the queue.

## A group of one-offs

A series of books grouped from a source holds several sources' manga, and a
book's key is on the book ([`BOOKS.md`](BOOKS.md), "Where a book's origin
lives"). The DOWNLOAD row and the queue answer per book: `seriesDownloads`
reads each book's source, its `resolved_at` and its listing; a book queues under
its own key and in its own source's lane; the worker asks that book's source
(`resolveBook`) and writes into a folder named from what the source called it
(`entry_origins.engine_title`), so the importer pairs the file with its book by
its key. Six unasked books are asked in the background per look at a group; the
worker asks for itself when it needs to. FOLLOW isn't offered on a group, and
REFRESH asks each book's source and adds nothing. A queued book stays queued
through GROUP, UNGROUP, MOVE TO… and FOLD: its row moves with its entry
([`BOOKS.md`](BOOKS.md), "A queued book goes with its entry"). BROWSE's
per-source counts count a group once at each source its books' keys name, so
GROUP, a take-out, MOVE TO…, FOLD and UNFOLD have them asked again at once
(`forgetSourceUse`).

## FOLLOW

The last cell of the DOWNLOAD row, as FAV ends the RATING row. It turns accent
the same way: **FOLLOWING ✓**. It downloads chapters that appear from now on.
What's already missing stays ALL N's job.

- `series.followed_at` (migration 37) is when it was followed. Following asks
  the source at once, so the next check has a baseline.
- **The app queues what's new.** Every ten minutes the app runs FOLLOW's step
  (`followNew`, started beside the worker in `engine/run.ts`): each followed
  series' source is asked every six hours, a few a run, and a chapter it lists
  that no entry is becomes one and is queued unless read, at most fifty a
  series a run (`followQueue`). The same step forgets browsing records not
  opened for 30 days.
- Caught up and followed, FOLLOWING is the row's only cell, and the row says
  when the source was last asked: `CHECKED 2 H AGO`.
- **FOLLOWED** is a FILTER option (`?followed=1`, [`FILTERS.md`](FILTERS.md)),
  offered while something visible is followed. It isn't a badge: the cover's
  four corners are taken.

**Per season:** FOLLOW asks the last season's source, and each season keeps its
own download folder when it has one ([`ANIME.md`](ANIME.md), "FOLLOW and REFRESH"
and "Downloading"); a season with files stays where they are, so a MOVE never
splits one across two folders. A season's source and folder live in
`series_season_facts`, written when seasons are merged into one series, when
one is moved, and by `src/lib/server/season-facts.ts`; a season with no row
there is the series' own source and folder.

## REFRESH

The cell before FOLLOW, on any series in the library whose source can be asked
(engine manga, anime, novel plugin; `src/lib/server/refresh.ts`). A
folder-scanned series has nothing to ask and doesn't offer it.

- **It looks, it doesn't fetch.** REFRESH asks the source once (a merged
  anime's every season's source, once each: [`ANIME.md`](ANIME.md), "FOLLOW
  and REFRESH"), makes entries of
  the chapters or episodes it lists that no entry is, and **queues nothing**,
  not even on a series that is followed. FOLLOW is the only thing that
  downloads, on its own turn. The band it answers with says what arrived
  ("3 NEW CHAPTERS", "NOTHING NEW") and leaves NEXT or ALL to keep them.
- **The chapters it found are not new to FOLLOW**, so FOLLOW's next turn won't
  queue them either: on a followed series the band and NEXT/ALL are the way in.
- **It counts as the check.** The three checks record when they asked
  (`engine_series.resolved_at`, `anime_checks.checked_at`,
  `novel_checks.checked_at`), so FOLLOW doesn't ask that source again six hours
  from a look that just happened.
- The series' own rules hold: hidden means hidden (a hidden series' REFRESH is
  a 404 with reveal off), and a browsing record has no REFRESH, since it is not
  in the library.
- A refusal bands rather than errors: the source not answering is
  "… NOTHING CHANGED", as every refused action is.
- **A selection refreshes too.** SELECT on the library, a tag or a person page,
  then REFRESH in the bulk bar: every selected series that has a source is
  asked once, through the same `refreshSeries`, four at a time, and nothing is
  downloaded. One run asks 24 (`REFRESH_BATCH`), and the band above the bar
  says how many were asked, how many found something, which failed by name,
  which were skipped for having no source, and how many are left; ASK N MORE
  sends the rest. A source that throws or misses 30 s (`REFRESH_TIMEOUT_MS`) is
  one failure among the rest. Hidden series are left out in SQL, and a
  folder-scanned one is skipped, never refused ([`LIBRARY.md`](LIBRARY.md),
  "REFRESH a selection").

## Live

One watcher in the app (`src/lib/server/downloads-watch.ts`) reads the queue:
every three seconds while a screen is listening, every thirty when none is. A
poll of the queue table does what a push would, with no websocket client and no
reconnect logic. The series screen and the queue listen over server-sent events
(`/api/downloads/events`). Only the chapter being downloaded moves: its row's
bar and the queue's band. Anything else that changes (a chapter queued,
finished or failed) makes the screen read its data again, and a row turns
QUEUED → IMPORTING → plain without animation. So does a row the viewer sees
taking or losing its mark for room, or its size changing (`roomMarks`: the
rows' ids and sizes, added to the version only while one is marked, so an
unmarked queue's version is as it always was): no count moves then, yet an
opened group says NO ROOM, and so does the series screen's row, which reads its
states again on the same version. A server's books kept offline are in it too
(`keptBooks`: each visible book's id, state and failure, read from
`queueRows(db, 'opds')` and the series' visibility), so a book queued, started,
landed, failed or cancelled redraws KEPT OFFLINE; with none queued the version
is as it was. In a tab and on THIS PHONE it also carries what arrived since the
server started, the app's reason, and whether NO ROOM LEFT is said (`besides`),
so the band follows a lane that starts or stops, or a tab's network that goes,
when no count moves. States and sizes only, never a download's bytes,
since the series screen listens to the same version. What a viewer is sent is
worked out from what reveal lets them see, NO ROOM LEFT included. Without
script, a screen is as of its last load. So is `/downloads` with no engine set
up: the events answer 404 and the watcher starts nothing then
(`src/routes/api/downloads/events/+server.ts`, `ensureWatcher`), so its KEPT
OFFLINE is not live, as the engine-down screen's is not, and the page does not
listen without a queue to hear (it would reconnect to a 404 for as long as it
is open).

## Read progress is tsundoku's

Downloading is downloading here, not reading: nothing about read state is
written anywhere but tsundoku. What the tablet reads comes in through the
library's own backup (its `Mihon/autobackup`) and, as with every device,
**only moves forward**; another device's backup is not read.

## Where files go

Everything lands under the **one library root**, `$LIBRARY_ROOT`. Nothing is
deleted by downloading. Manga goes to `devices/tsundoku/Mihon/` (above). Video
goes to a folder per kind (`storage` in `src/lib/library/kinds.ts`, the
registry's), Jellyfin-shaped because it costs nothing, not because anything
depends on Jellyfin:

```
$LIBRARY_ROOT/Anime/<Series>/tvshow.nfo, poster.jpg
$LIBRARY_ROOT/Anime/<Series>/Season 01/<Series> S01E07 <Title>.mkv, and its .nfo
$LIBRARY_ROOT/Shows/<Series>/…                              the same, for a show
$LIBRARY_ROOT/Movies/<Title (Year)>/<Title (Year)>.mkv, <Title (Year)>.nfo, poster.jpg
$LIBRARY_ROOT/Anime (hidden)/…  Shows (hidden)/…  Movies (hidden)/…   the reveal rule
```

- **A film's folder** is TMDB's title and year when the film is linked, else the
  source's title with its release words taken off (`tmdbQuery`) and the year it
  names: `Lupin [Hindi-English] 1080p` becomes `Movies/Lupin/`. Its NFO is
  Jellyfin's `<movie>`, and carries what a show's two files carry between them:
  the series' key, the entry's address at the source and its position
  (`movieNfo`), so a rescan folds the file back onto both.
- **A show** is laid out as an anime is, its folder the series' own title; one
  source season is one series, so it is its own folder, and a merged show's
  seasons keep theirs (`series_season_facts.folder`).
- **The NFOs say the kind** (`<tsundokukind>`), so a rescan or a new install
  over the folder brings a film back as a film; a file without it is an
  anime's. A series already in the database keeps the kind it has. A linked
  film or show carries `<uniqueid type="tmdb">`, and a TMDB link, an UNLINK or
  an UNDO writes its NFOs again in place (`rewriteVideoNfos`); a download does
  too.
- **The importer has a source per video kind** (`Anime`, `Shows`, `Movies`),
  each rooted at its folder, so a file just written attaches under the root
  that holds it, and BROWSE's ADD roots a series by the kind it will have. An
  existing install's `Anime` root keeps its name and its identity.
- **The kind switch moves the files** (`src/lib/server/kind-switch.ts`): an
  anime, a film and a show, each to either of the others
  ([`FILMS-SHOWS.md`](FILMS-SHOWS.md), "Changing a video's kind").
  `planKindSwitch` says every path before anything moves, and refuses in place
  (`MOVIE · A MOVIE IS ONE ENTRY, THIS HAS 8`). `switchKind` moves the files,
  the NFOs and the poster first, and moves them back should one refuse; then
  the kind, the root, the folder and the entries' files in one transaction;
  then writes the new kind's NFOs. Every link, search and waiting send of the
  kind it was goes; progress, rating, shelves and the Work stay. UNDO is
  remembered per series by the
  workstation, and a restart forgets it (switching back still works).
- **One root on purpose:** `delete.ts`'s `isUnder(library)` guard, backups, the
  hidden folders and RESCAN all assume it. A second root would quietly skip
  deletes and leak hidden series.

## Limits

- **A folder whose chapters a backup shares none of** waits beside the
  backup's series. The same source and title are not enough on their own:
  folding them would list every chapter twice, so the pair stays two series
  until a backup names a chapter the folder has
  ([`IMPORT-MIHON.md`](IMPORT-MIHON.md), "Before the backup knows it").
- **A source no installed extension carries** can't be downloaded from, and a
  series from it gets no new chapters until a repository adds an extension for
  it or the series is moved to another source.
- **Hentoid's keys belong to no family**, so a Hentoid series has nothing to
  download.
- **A failure's reason** is kept (`download_queue.failure`) and shown only
  where the row knows it in words: an episode's host's line and a tab's
  not-yet reason on `/downloads` ("The queue"). A chapter's failure says how
  often it was tried, never why.
- **A browse press has no section of its own in the queue**: its chapters are
  listed as any others.
- **File names** use the entry's scanlator as Mihon does, so a chapter with
  scanlator "Unknown" is `Unknown_Ch. 165 - ….cbz`.
