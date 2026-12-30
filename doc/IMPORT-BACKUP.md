# A phone app's backup

OPEN A FILE takes two kinds of file on one pick screen, told apart by what is
inside: tsundoku's own library file, whose preview, open and UNDO are
[`LIBRARY-FILE.md`](LIBRARY-FILE.md)'s ("Opening"), and a phone app's backup,
which is this document.

Bringing a library in from a phone's app by uploading its backup in the
browser. One page, `/import`, reached from every place that offers an import:
it reads the file before writing anything, says what it holds, and on IMPORT
brings it in through the same writer a scan uses. The IMPORT LOG keeps every
import and every scan.

Mihon's, Aniyomi's and LNReader's backups are read: Aniyomi's manga exactly
as Mihon's and its anime as anime series, and LNReader's novels as novels of
their plugins.

How a Mihon backup becomes series, chapters, reading and shelves is
[`IMPORT-MIHON.md`](IMPORT-MIHON.md), an Aniyomi backup's anime
[`IMPORT-ANIYOMI.md`](IMPORT-ANIYOMI.md), and an LNReader backup's novels
[`IMPORT-LNREADER.md`](IMPORT-LNREADER.md); this document is the page in front
of them, the upload and the log. [`IMPORT.md`](IMPORT.md) lists every
importer.

## The screens

| Screen      | Route          |
| ----------- | -------------- |
| Pick a file | `/import`      |
| Preview     | `/import/<id>` |
| Progress    | `/import/<id>` |
| Result      | `/import/<id>` |
| IMPORT LOG  | `/import/log`  |

`/import/<id>` follows the row's state: a file read and waiting shows its
preview; one running or waiting its turn shows its progress, asking the server
again every second; one done (or stopped) shows its result. A file that was
refused shows why, with CHOOSE ANOTHER.

On a phone (below 600 px wide, a media query) the pages are the same: the drop
box becomes one wide CHOOSE THE FILE button that opens the phone's own
picker, the numbers go two across, and the confirm bar stacks. The phone's
back cell on the pick screen goes to the library, not to SETTINGS, because the
page is reached from several places.

The progress page shows three steps: reading the file, writing the series,
and reading history and shelves with each series. The writer does history,
shelves and ratings per series, not as later steps, so they are not counted
apart.

## Where it is reached from

- **GET STARTED, step 03** (`src/lib/components/start/StartList.svelte`; on
  the empty library and on `/start`): a tsundoku library file with **OPEN A
  FILE →**, then Mihon backup, Aniyomi backup and LNReader backup, each with
  **IMPORT A BACKUP →**, all to the same pick screen, which start GET
  STARTED's trip (`← GET STARTED · 03 OF 07`, drawn on `/import` and
  `/import/<id>`; [`ONBOARDING.md`](ONBOARDING.md), "The way back"). Under
  them, FILES
  INSTEAD: the library folder and **START SCAN**, for EPUBs and downloaded
  chapters. The step ticks when an import or a scan brings in a series (its
  rule: any series in the library). Done by an import, its row on `/start`
  names it, `Done · Mihon backup · 382 series`, with IMPORT LOG → to its entry
  (`?open=backup:<id>`). The library's load hands its own list the same import
  (`tickingImport`, the import whose job brought the first series 03 counts),
  but the empty library never draws that row in practice: 03 done needs a
  visible series, and the list shows only with no tiles at all. So `/start` is
  where it is seen.
- **SETTINGS › 05 — LIBRARY › OPEN A FILE**: when the last import came in
  (`LAST: MIHON BACKUP · 2 NOV · 382 SERIES`, `LAST: LIBRARY FILE · …`, or `NO IMPORT YET`), CHOOSE A
  FILE →, and IMPORT LOG → in the scope cell. On a TV the row says _From the
  computer or a phone_ with no button: **the TV never imports** (a CSS rule on
  the TV's media query, as every device rule is).
- **IMPORT LOG**: the desktop sidebar's row is a link, counting a running
  import or scan in accent (`42%`). On a tablet or phone it is MORE's last
  row, with when the last backup came in (`LAST 2 NOV`).

**The server refuses a TV too.** The TV app's user agent
(`TsundokuTV/<version>`, `isTvApp`, which pairing and device sync already
read, and which a tab's server takes from its own browser: `tvAsks`) gets `THE TV NEVER IMPORTS · CHOOSE THE FILE ON THE COMPUTER OR A PHONE ·
NOTHING CHANGED`, drawn on `/import` instead of the pick screen and on
`/import/<id>` before its row is read; the upload answers 403 with that
sentence before a byte is kept, and IMPORT answers 403 and starts nothing
(`src/lib/server/import/tv.ts`). The phone app (`TsundokuApp/<version>`,
[`ANDROID.md`](ANDROID.md)) and every browser may import. A TV's own browser
without the app sends no such signal and is not refused: the server has
nothing else to tell it by.

## The upload

The browser sends the file to `/import/upload` **in pieces of 256 KB**
(`CHUNK_BYTES`), each a plain POST of raw bytes with the file's name, size,
offset and where it was chosen (`desktop`, `tablet`, `phone`) in the query.
The first piece opens the upload and is answered with a token; each next one
must start where the last ended, or the upload is dropped with THE UPLOAD WAS
INTERRUPTED. CANCEL deletes what arrived. The last piece is read at once and
answered with what the file is.

**Why pieces, not one multipart body.** The release runs adapter-node through
`scripts/serve.ts`, and adapter-node refuses a body over `BODY_SIZE_LIMIT`
(512 KB unless set) with a bare `413 Payload Too Large`. Measured against
`scripts/serve.ts` in local mode: one 5 MB body and one 600 KB body were both
refused with 413; a 4.1 MB `.tachibk` in 16 pieces arrived whole and imported.
`vite preview`, which the e2e suite serves, enforces no such limit, so a spec
that only used it would pass while the release refused every real backup.
Pieces work under any server the app runs on, need no setting in the launcher
(`ops/release/launcher/plan.ts`) or in `scripts/serve.ts`, and give the pick
screen its progress and CANCEL for free. `tests/import-flow.e2e.ts` proves
both halves through `scripts/serve.ts` itself.

**The size limit is the app's own: 100 MB** (`MAX_BACKUP_BYTES`; a library file's
is 1 GB). A Mihon
library of 373 series makes a backup well under 1 MB; a larger sample is
2.4 MB. A file past the limit is refused on its first piece, before a byte is
kept, with a sentence (`HUGE.TACHIBK · 105 MB · OVER THE 100 MB A BACKUP MAY
BE · NOTHING CHANGED`), never a 413 page.

**Where the file is kept: the data folder's import area**,
`TSUNDOKU_HOME/imports` (`importArea()` in `src/lib/server/data-dirs.ts`;
`IMPORT_DIR` wins), **never the library**, so a backup is never scanned as a
book and never moves with the library. Pieces arrive as
`upload-<token>.part`; a file it reads is renamed `<id>-<name>` and kept,
because the log names it. A refused file is deleted at once (its row stays,
for the log). A preview nobody imported within a day is cleared, file and row,
at the next upload, as are pieces a restart left behind.

**The file is inflated asynchronously** (`gunzipTo`, `import/mihon.ts`), in every
edition, so other requests run while it is read. What may arrive meanwhile:

- **the last piece a second time** is refused, and the file the first one
  completed goes on to its one row;
- **CANCEL** drops the file, and no row is made of it;
- **a second IMPORT** of the same preview is refused (`NOT A PREVIEW WAITING`):
  the first took the row before it read the file;
- **another upload's clearing** leaves a file being read, and a preview being
  imported, alone.

## Reading the file

Nothing is written while a file is read. `readBackupFile`
(`src/lib/server/import/backup.ts`) answers, in this order:

| The file                             | The reason                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| empty                                | AN EMPTY FILE                                                                         |
| a zip (`PK`)                         | LNReader's: [`IMPORT-LNREADER.md`](IMPORT-LNREADER.md), "Reading the zip"             |
| not gzipped                          | NOT A LIBRARY FILE OR A BACKUP TSUNDOKU READS                                         |
| gzip that does not end               | A .tachibk THAT ISN'T WHOLE (CUT OFF IN THE COPY)                                     |
| gzip that unpacks past 1000 MB       | IT UNPACKS TO MORE THAN THE 1000 MB A BACKUP MAY HOLD                                 |
| gzip whose contents are not protobuf | ITS CONTENTS DON'T READ AS A BACKUP                                                   |
| Aniyomi's (see below), holding none  | NO LIBRARY IN IT: NOT AN ANIYOMI BACKUP                                               |
| Aniyomi's, nothing in its library    | NOTHING TO BRING IN · ANIYOMI BACKUP · 0 SERIES IN ITS LIBRARY · N ONLY BROWSED       |
| Aniyomi's, none of its series reads  | NOTHING TO BRING IN · ANIYOMI BACKUP · N SERIES IN IT DON'T READ AS ANIYOMI'S: titles |
| an Aniyomi backup                    | its preview                                                                           |
| no manga and no categories           | NO LIBRARY IN IT: NOT A MIHON BACKUP                                                  |
| nothing in the app's library         | NOTHING TO BRING IN · MIHON BACKUP · 0 SERIES IN ITS LIBRARY · N ONLY BROWSED         |
| none of its series reads             | NOTHING TO BRING IN · MIHON BACKUP · N SERIES IN IT DON'T READ AS MIHON'S: titles     |
| a Mihon backup                       | its preview                                                                           |

The server's sentence for every refusal but NOTHING TO BRING IN starts with the file's
name in capitals and ends NOTHING CHANGED (`NOTES.ZIP · A ZIP WITH NO LNREADER NOVEL IN IT · NOTHING CHANGED`); NOTHING TO BRING IN is a backup
none of whose library can come in, said as such (`nothingToBringIn`,
`backup-preview.ts`, one sentence for all three apps): an empty library, with
how many series were only browsed, or a file whose series didn't read, named
("Damaged series", below), as are an LNReader library's novels no key can
carry ([`IMPORT-LNREADER.md`](IMPORT-LNREADER.md), "A plugin id must parse"). The refused row on the pick screen
(`refusalLines`, `backup-preview.ts`) draws two lines, a heading (NOT A BACKUP
TSUNDOKU READS, TOO LARGE TO BE A BACKUP, THE FILE DID NOT ARRIVE, or NOTHING
TO BRING IN) and then that sentence, with a 3px ink rule, as a failed row is
everywhere.

The unpacked size is capped (`MAX_RAW_BYTES`, ten times the upload's 100 MB):
the upload is foreign input, and a small gzip of zeros would otherwise inflate
to gigabytes in the server's memory on every preview. A zip's members are
capped together by the sizes they claim, before any is inflated
([`IMPORT-LNREADER.md`](IMPORT-LNREADER.md), "Reading the zip").

### Which app

Mihon and Aniyomi both write `.tachibk`. `decodeBackup`
(`src/lib/import/mihon-backup.ts`) reads only the top-level fields 1 (manga),
2 (categories) and 101 (sources), so an Aniyomi backup read as Mihon's would
lose its anime silently. Aniyomi's `Backup` adds anime (3), anime categories
(4) and anime sources (102, 103); Mihon's schema has none of them (its 100 is
broken sources, 104-106 preferences and repositories). **A file with any of
3, 4, 102 or 103 at its top level is Aniyomi's** (`isAniyomi`,
`src/lib/import/aniyomi-backup.ts`), and is read by Aniyomi's importer
([`IMPORT-ANIYOMI.md`](IMPORT-ANIYOMI.md)): its manga as Mihon's are, its
anime beside them. The field numbers are the ones the repository already
named, not checked against a real Aniyomi backup or Aniyomi's source.

**LNReader writes a zip of JSON**, told from every other file by its first
two bytes (`PK`), and from any other zip by holding a novel member or
`Version.json` ([`IMPORT-LNREADER.md`](IMPORT-LNREADER.md)). A library file
(`.tsundoku`) never gets there: it is told apart on its first piece
(`isLibraryFile`).

**An Aniyomi backup with no anime in it at all** carries none of those fields,
reads as Mihon's, and its row, its job and its log entry say MIHON. That is
what its manga are, and nothing in such a file says otherwise: the importer
does not guess harder. Its sentences say ANIYOMI only once anime is in it,
and an Aniyomi file with anime and no manga is not refused as empty: the
empty-library checks count both lists.

### Damaged series

`readBackupLenient` decodes the file one series at a time: a series whose
bytes don't decode is refused by its title (or as untitled when even that is
unreadable), and the rest come in. The preview's 04 — LEFT OUT and the
result's 02 list them, REFUSED.

**When nothing else in the file can come in, the refusal names them**
instead of calling the library empty: `NOTHING TO BRING IN · MIHON BACKUP · 2
SERIES IN IT DON'T READ AS MIHON'S: A Title · UNTITLED` (NOVELS for
LNReader's), with `N ONLY BROWSED` before it when the file had any. A record
that didn't decode can't say whether it was in the library or only browsed, so
they are counted as in the file. It names the first five (`REFUSAL_TITLES`)
and counts the rest (`AND 412 MORE`): a field a real backup renamed fails
every series in it, and the refusal is one sentence, drawn under the pick
screen's heading and the log's WHY. That renamed field is the likeliest sign
that a format the importer was written from notes has changed, and this
sentence is what shows it. The sentence stays English, as every refusal the
server stores does: it is kept in the row and drawn again later, for whoever
looks.

## The preview

`previewBackup` (`src/lib/import/backup-preview.ts`, pure) from the file's
reading and the library's facts (`libraryFacts`). **One preview serves every
app**: each app's file is read into one shape (`BackupRead`, by `plannedOf`
in `src/lib/server/import/backup.ts`): its planned series, as an import plans
them (`planMihon` for Mihon's manga, `aniyomiRead` for Aniyomi's,
`lnreaderRead` for LNReader's), each
series' category names and the chips merged by name, the sources by the id a
key gives, and what it leaves out. The library's facts read the key families
the app's series are written in (`mihon:` for Mihon's; `mihon:` and `aniyomi:`
for Aniyomi's; `lnreader:` for LNReader's), so ALREADY HERE and the same
library hold for anime and novels too. A novel's source is its plugin, by
`ln:<plugin id>`: installed when `novel_plugins` has it, unfailed, and found
when an added repository lists it (`novel_listings`), whose INSTALL
EXTENSIONS' own action takes as `ln:<plugin id>`. **It counts the file, hidden series included**: the file is
in the hand of whoever chose it, and nothing on the preview says a series
would be hidden.

- **01 — WHAT IT HOLDS**: series and sources; up to three kinds, then WITH
  READING with what was read in each unit, asked of the kind (`kindUnit`):
  `12 CHAPTERS READ · 30 EPISODES WATCHED` for an Aniyomi file. Each series
  is counted as the kind IMPORT writes: its source's kind where one is set
  (`withSourceKinds`, the writer's own `sourceKindOfKey(key) ?? kind`), so a
  films source's anime is a MOVIE and a manhwa source's manga a MANHWA. A
  series already here keeps its own kind at IMPORT, and its row still shows
  its source's. A film has no unit, so it is in WITH READING's series count
  but in no unit's (a file of films alone says WITH READING and NO FILES with
  no count), and its row says WATCHED once seen, NOT STARTED before. Below, how many are already here (by origin
  key: a series' own, or a book's in a group, whose own key is on the book,
  [`BOOKS.md`](BOOKS.md), "Where a book's origin lives") and SEE ALL n →,
  which opens the list in place: a search, a tab per
  kind, 150 rows at a time (150 FURTHER ↓, `SEE_ALL_PAGE`), each marked
  ALREADY HERE or NO SOURCE. The list is for checking, not choosing: there are
  no per-series checkboxes.
- **The same library**, shown when an earlier import was the same library:
  `THE SAME MIHON LIBRARY CAME IN ON 28 OCT` (the app's name: THE SAME ANIYOMI
  LIBRARY…), with NEW, ALREADY HERE, WITH
  NEWER READING (here, with chapters the file has read that are unread here)
  and GONE FROM THE APP · STAY HERE.
- **02 — SOURCES IT NEEDS**: each source the file names that no installed
  extension provides, with its series; an anime's on EXTENSIONS' anime tab, and
  an LNReader file's plugins, said as plugins, on its novels tab. FOUND IN <repository> when an added
  repository lists it, with **INSTALL** and INSTALL ALL FOUND; otherwise NO
  REPOSITORY YOU'VE ADDED LISTS IT with ADD A REPOSITORY. A missing source
  never blocks IMPORT. The row says SKIP: NO NEW CHAPTERS rather than offering
  a skip per source: skipping would change nothing about what comes in (a
  source's series always come in), so INSTALL is the one choice. A missing
  source's row has no icon cell, since no extension provides one.
- **03 — CATEGORIES**: every category a chip, ticked, with its count. ADDS TO
  YOUR SHELF when a shelf of that name exists, RATES 8 for the importer's
  rating names (Amazing 10, Good 8, Okay 6). **Unticked**, a category is no
  shelf and no rating; its series still come in, and a "+" category **still
  hides** (`leftOutEffect`, `mihon-plan.ts`): unticking is a choice about
  shelves, never a way to show what a category hides. Its `mihon:` tag stays,
  as a record of where the series came from.
- **04 — LEFT OUT**: browsed only (never in the app's library), the app's
  local folder (its files stayed on the phone), and damaged series.
- **The confirm bar**: what it would bring, CANCEL, and IMPORT n SERIES →.
  While another job runs it says so; IMPORT still queues.

### Installing a missing source

INSTALL posts to EXTENSIONS' own `install` action
(`/browse/extensions?/install`, the form action BROWSE › EXTENSIONS posts), so
installing follows EXTENSIONS' rules unchanged: a repository's signature is
checked, and an untrusted one installs nothing. The row then says UNTRUSTED
and offers only **REVIEW…**, which opens EXTENSIONS. Nothing installs silently.
In a tab, a package whose INSTALL was lost with the tab that ran the server is
not called a failure (it may have installed): the line says the change is not
confirmed, the next package is posted all the same, and the rows, read again at
the end, show what is installed.

**ADD A REPOSITORY opens EXTENSIONS' repositories tab** rather than a paste
field in the row: adding a repository is `browse`'s `addRepo` action, which
redirects to its own page, and doing it in place would need that action to
answer without leaving.

### The same library

A backup carries no id of its own, so **a library is what it holds**: the
newest earlier finished import of the same app that shares at least half of
the series it brought with this file is the same library (`sameLibraryAs`). A
library that grew keeps all of the old one's series; a friend's other phone or
someone else's backup shares few. A different library is never called the
same (`tests/import-upload-db.spec.ts`). What is already here, and what the
earlier import brought, are read through reveal (`libraryFacts`): with it off,
a hidden series counts as neither ALREADY HERE nor GONE, so the preview never
says one exists.

## IMPORT

`startBackupImport` runs the stored file as **a scan job of one step**
(`runQueued`, `src/lib/server/import/index.ts`), through `writeSeries`, the
writer every importer uses. Its manga go into the `Mihon` root at
`<library>/Mihon` (whether that folder exists or not), so a backup later
dropped in `Mihon/autobackup` finds these series by their keys. **An anime
lands where BROWSE's ADD puts one**: in its kind's storage root, found by
name with ADD's own call (`ensureNamedRoot`), the source's kind first, so a
series from a source set to serve films lands in `Movies` as a film, and a
library whose `Anime` root sits elsewhere gets its anime there (`seriesRoot`
in `backup.ts`, as `Source.rootFor`; `writeAnime`,
`src/lib/server/engine/anime-source.ts`). **A novel lands in the `Library`
root at tsundoku's own device folder**, as `addNovel` puts one
(`novels/source.ts`). It is still one job, one Source and one `imports` row,
so the band counts the whole file.

- **One import or scan at a time.** An import chosen while a scan or another
  import runs waits (`waiting`), and says so on its page, on the confirm bar
  and in the log; it starts when the running one ends. A scan asked for while
  a backup's import runs or waits (START SCAN, RESCAN, `/api/scan`, the search
  `scan` command, a download's import) **waits its turn too**, then reads the
  library folder in a job of its own: START SCAN and RESCAN say `WAITING · THE
SCAN STARTS WHEN THE BACKUP’S IMPORT ENDS` (`SCAN_WAITS`), and `/api/scan`
  answers `waiting: true`. A refusal (nothing to import) is the action's
  answer. Only a running _scan_ is joined, by a second scan; a second scan
  asked for while one waits joins the waiting one. `runImport` keeps which
  kind of job runs (`runningScan`) for this.
- **RESCAN's waiting line in the sidebar is the queue's own state.** The
  layout's load hands it over (`scanWaitsLine`, as `scanWaits` on the layout's
  data) while a scan someone asked for is queued behind a backup's import
  (`scanQueued`: the queue is set when the scan queues and cleared just before
  it starts), the sidebar asks that load again every two seconds while it is
  (`invalidate('tsundoku:scan')`), and the line goes once the scan has
  started. A backup's import that nobody asked a scan of draws no line:
  `scanWaits()`, true for that import's whole run, answers only whether a scan
  asked for _now_ would wait (`startScan`'s `waiting`), and the sidebar does
  not read it. The line is not the action's answer, which would stay as a
  `role=status` line on every page after the scan had run.
- **An import whose process died is stopped.** Only this process's promise
  moves a row on from `running` or `waiting`, and the queue a `waiting` row
  waits in is in memory. So `backup.ts` keeps the ids it has queued or is
  running, and a row in either state that is not among them (left by a
  restart or a crash) is closed as `failed` with its `finished_at` wherever
  rows are read (`importRow`, `importLog`, `liveImport`; `closeDeadImports`):
  its page says STOPPED with what it wrote, and the log does not pin it.
  Never from `run()`'s `closeDeadJobs`, where a second import is rightly
  waiting while the first one's job opens. Its `scan_jobs` row is closed by
  `closeDeadJobs` as any dead job's is.
- **An IMPORT that throws before its run** (while it reads the file, or between
  the row's `running` and the queue, where `libraryFacts` parses every
  `engine_listings` row) fails where it stands: out of the live set, `failed`
  with its `finished_at`, and the action answers `COULD_NOT_START` (`THE
LIBRARY’S OWN RECORDS COULD NOT BE READ · SEE THE SERVER’S LOG`), drawn as
  `IT DID NOT START · …`. Its page does not poll a row that will never move.
- **A second backup merges** by the importer's rescan rule
  ([`IMPORT-MIHON.md`](IMPORT-MIHON.md), "Rescanning"): it adds and updates,
  removes nothing, read state only moves forward, and what was set here by
  hand is left alone. `tests/import-upload-db.spec.ts` checks it from a
  library that came in from a first backup: rating, FAV, a shelf, hidden and
  direction set through the app's own functions, and title and kind set by
  hand, all survive a second import; a series gone from the app stays. A
  title, a synopsis or a status set here is never written over; one that
  isn't follows the backup's when it says other words
  ([`SERIES.md`](SERIES.md), "Who speaks for the source"). A file chosen
  here says so to the writer (`Source.phoneApp`, `writeSeries`' `phoneApp`),
  so an Aniyomi anime, whose key is `aniyomi:`, and an LNReader novel, whose
  root is tsundoku's own device folder, speak as a Mihon manga does.
  A scan's series are told by the writer's own rule, which this never widens:
  the anime folders' NFOs carry `aniyomi:` keys too, and a file tsundoku wrote
  never speaks (`tests/import-backup-apps-db.spec.ts`). The writer never
  touches a kind: it changes only by SAVE on its edit page
  (`src/lib/server/series-edit.ts`) or by the plan that moves a video's files
  (`src/lib/server/kind-switch.ts`).
- **A source's ADDED HIDDEN applies** to the series it creates, as at a
  scan: a new series from a source with the switch on arrives hidden, and one
  already here is left as it is ([`BROWSE.md`](BROWSE.md), "A source's own
  switches").
- **The library's band** follows it: `IMPORTING · MIHON BACKUP` (each app's
  job is labelled with its app: `ANIYOMI BACKUP`, `LNREADER BACKUP`, `backupLabelOf`),
  `162 OF 384 SERIES`, the count of arrivals on NEW, and **LOG →** to the
  job's own entry in IMPORT LOG (the band knows the job:
  `/import/log?job=<id>`). A backup's job counts **series written** in
  `scan_jobs.bytes_done`/`bytes_total` (its label says so: the band, and
  RESCAN's last-scan time, which leaves a backup's import out, tell every
  app's label by `isBackupLabel` and `BACKUP_LABELS` in
  `backup-preview.ts`; `Source.counts`), because the file is read whole before
  anything is written and bytes would sit at 0 until the end. When it finishes with files refused,
  the band's `N FILES FAILED · SEE LOG` is the link to that entry too. The band
  and `Banner` are the library's own (`src/routes/+page.svelte`,
  `src/lib/components/chrome/Banner.svelte`).
- **What follows a scan follows an import** (`afterImport`): catalogue links
  ([`LINKS.md`](LINKS.md)), the tracking lists when signed in
  ([`TRACKING.md`](TRACKING.md)), Ranobe, the reading catalogue tsundoku keeps
  in step ([`RANOBE.md`](RANOBE.md)), and covers ([`COVERS.md`](COVERS.md)).
  `TSUNDOKU_IMPORT_COVERS=0` turns that off, for a spec that must not reach
  the internet.

### In the web edition

The same page, the same code, in the tab ([`WEB-EDITION.md`](WEB-EDITION.md)) and
in THIS PHONE: the file is picked in the browser and goes to the server in the
tab, the import area is a folder of the browser's files database, and gzip is
inflated by the browser (`web/zlib.js`). It needs no engine and no fetcher. What
differs:

- **The words** (`edition` in both loads). The file stays in this browser or on
  this phone; the progress page says to keep tsundoku open; the pick screen
  offers no pairing, and the result no folder to copy Mihon's downloads into.
  The result offers that folder for a Mihon backup alone in any edition: it
  reads Mihon's layout, and another app's chapters came in listed, read online.
- **Closing the tab stops it**, as a server's restart does: the next visit says
  STOPPED with what it wrote, and the same file imported again merges those and
  brings in the rest.
- **After it, links and covers** ask other sites through the fetcher. Without
  one, a site that refuses cross-site reads leaves its series uncovered until a
  pass asks with a fetcher: a tab's own refusal sets no week (`refusedByTab`,
  `covers.ts`; [`WEB-EDITION.md`](WEB-EDITION.md), "A cover the tab could not
  ask for is asked again").
- **Bytes after the gzip's end** make the file NOT WHOLE here, where Node skips
  zeros there and reads a second gzip on. Mihon writes one gzip with nothing
  after it, so its own backups read the same in both.

`web/tests/import.e2e.ts` picks, previews and imports one in Chromium and
Firefox, with every other site refused, and an Aniyomi and an LNReader one
the same way; closes the tab in the middle of 120
series; and refuses a file cut short.

The result page's merged row says READING ONLY MOVED FORWARD with no count:
how many series' reading moved is not measured by the writer.

The result page's row of series with no source names what they lack (the
log's `sourcesLacking`, below), and its **ADD A REPOSITORY opens EXTENSIONS'
repositories tab of each lacking source's family**: the anime tab for an
Aniyomi source's, the novels tab for an LNReader plugin, Mihon's own tab
otherwise. The tab is read from the keys of the series that still lack the
source when the page is drawn (`lackingSources`, `import/log.ts`, through the
preview's own `extensionsTabOf`), never stored: the stored id is a bare
number for a Mihon and an Aniyomi source alike, and one id can be both, so an
import stored before this opens the right tab too. When the lacking sources
are on more than one tab (an Aniyomi file lacking a manga source and an anime
one), the row draws one link per tab, each naming it (ADD A MANGA
REPOSITORY, ADD AN ANIME REPOSITORY), in EXTENSIONS' order; a source id both
families lack gives both. Like the names, a tab only a hidden series needs is
not drawn with reveal off.

Its **03 says what came in no files of, in its unit**: `0 CHAPTER FILES CAME
IN` for a Mihon backup, `0 VOLUME FILES CAME IN` for an LNReader one, and
`0 FILES CAME IN` where several units came in (an Aniyomi file's chapters and
episodes) or none (a file of films alone), by the preview's own rule for NO
FILES. The units are those of the series the import brought that the viewer
may see (`importUnits`, `import/log.ts`, through `kindUnit`), so with reveal
off a unit only hidden series have is not named.

### How long it takes

In a tab a commit is slow: the database is a file in the browser's own storage.
So the writer puts several series in one commit (`writeSome`, `import/index.ts`),
up to twenty or a quarter of a second, and lets other requests in between two.
Each series is still whole or absent, with its place in the count: one that
throws leaves those before it written, and a tab closed part-way has lost at most
the commit it was in. A commit that fails (a tab's storage refusing it, say)
leaves none of its series and none of their counts: not the band's `OF … SERIES`
or `SERIES SO FAR`, not the log's rated series or its shelves, and no line in the
server's log for a Work a fold in it dropped. Those are counted as each series is
written and put back when the commit throws, or, for the log's rated and shelves
(`committed`, `import/backup.ts`), counted only once the commit has returned; the
band's count is still written inside the commit, so it costs no commit of its own.

Two looks through the library were made for each new series, and cost more the
larger it was: one through every entry for each chapter, to find books grouped
since, and one through every series for a download folder to take over. The first
is now one query a series; the second is asked only where the library holds a
series made from a download folder (`holdsFolders`, `import/write.ts`), and then
of the key's index: both of the fold's lookups (`adoptFolder` for a backup's new
series, `adoptNamed` for a download folder's) read only the root's series whose
key starts `mihon-dir:` or `mihon:`, as a range over `series_origin`, not every
series of the root (`rowsIn`, `import/fold.ts`, whose plan `tests/fold-db.spec.ts`
asks). The `+` on `root_id` in that query is what lets the index answer: without
it SQLite takes the root's index for the equality and reads every series of the
root, a range or a LIKE alike, since nothing here runs `ANALYZE`. The same plan
was read on `@sqlite.org/sqlite-wasm` 3.54.1, the tab's SQLite.

Measured in the web edition with made-up backups, into an empty library:

| Backup                                          | Step               | Chromium, before | Chromium | Firefox, before | Firefox |
| ----------------------------------------------- | ------------------ | ---------------- | -------- | --------------- | ------- |
| 21 MB, 420 series of 40 chapters, long synopses | upload and preview | 3 s              | 3 s      | 2.6 s           | 2.6 s   |
| the same                                        | IMPORT             | 211 s            | 15 s     | 84 s            | 8 s     |
| 600 series of 2 chapters                        | IMPORT             | 45 s             | 6.5 s    | 62 s            | 5.7 s   |

The upload and the reading were never the slow part. A library that does hold
download folders' series still makes the second look for each new series, now
through the index and over that family's keys only; its time has not been
measured since.

## Hidden series

**An import takes everything, whatever the reveal mode.** Someone importing
for the first time can't be expected to know to turn reveal on first, and
sending them back to do it would be clumsy. Nothing on the way in reads
reveal: the import's action takes no cookie, `startBackupImport` has no such
argument, and the writer files a series by the file, a hidden root's
(Hentoid) included.

**Its report says so, and hidden still means hidden on the report**, as a
count, not titles. With reveal off, the entry's own counts and lines leave out
what belongs to hidden series, and a section of its own,
`src/routes/import/HiddenFold.svelte`, closed until opened, says how many
(`3 HIDDEN ITEMS`, or `1 HIDDEN ITEM`), new, merged and without a source, and
the WORKS lines kept off the list, and names no hidden series or Work. The
headline counts the hidden series and those WORKS lines together, so a hidden
series with one dropped Work counts 2; the opened section says which is
which. It sits at the end of a log entry and under the result page's WHAT
CAME IN. The titles appear only
with reveal on, where the section is absent and the lines are in their places;
with nothing hidden in the job it is absent too. A dropped Work's line with
no record of its fold is counted (nothing proves it shown); one about a
survivor and a Work that are both gone, whose record says the survivor was
shown, can't be said to be hidden and is neither drawn nor counted.

The series-so-far band on the library leaves hidden series out
(`seriesFound`, `import/index.ts`), since that band is on a screen anyone can
see and is not this report; SETTINGS' `LAST:` line likewise counts what the
viewer may see.

## The log

`/import/log`: every import of a file and every scan, newest first, an import
or scan running or waiting at the top with its bar; THIS WEEK, then EARLIER.
An entry opens in place: the file, its size and where it came from, the
extensions it lacks, the shelves it made and the categories left out, the
series refused. The extensions are the result page's (`sourcesLacking`): the
sources a series of it that the viewer may see still lacks, so one installed
since the import is no longer named, and with reveal off one only a hidden
series needs is not named at all (its name is that series' trail). The same
read gives each source the EXTENSIONS tabs those series' keys are on, which
the result page's ADD A REPOSITORY opens (above); the log draws the names
alone. The page
is not sent it either: the log's entry and the result page's row carry the
outcome filtered (`visibleRow`, `import/log.ts`), never the stored row. The
shelf names the file made go through `visibleRow` too (`visibleShelves`):
with reveal on they are drawn as stored; with reveal off a name stays only
while a series this import created, that the viewer may see, is on a shelf of
that name now, matched as the import found the shelf (`ensureShelf`'s
`name = ?`, so without regard to case). A shelf only hidden series are on is
not named, and neither, as with the sources, is one the visible series were
taken off since, or one renamed or deleted: it reads the present and fails
toward hiding. Only created series count, since only they put a name in the
outcome: a series it merged with, put on a shelf of that name by hand, does
not name it. The counts follow the names (the result page's `1 SHELF` and its
row), and nothing hidden is counted for them in the section. `RATED` counts the
visible series it created that have a rating now, never more than it rated
(`visibleRated`): less where a rating was taken off since. When no shelf is left
and categories were left out, the line reads `<CATEGORIES> LEFT OUT` alone.
A refused file is listed (NOT READ). A preview nobody
imported is not an import and is not listed. `?open=backup:<id>` (or
`scan:<id>`) opens that entry on arrival: GET STARTED's 03, done by an
import, links its entry so. `?job=<scan job id>` opens the entry of that job,
a scan's or a backup's, which is all the library's band knows of an import:
the importing band's LOG → and the finished band's SEE LOG both go through it.

### WORKS: what a fold dropped

When an import or a scan folds a download folder's series into the series a
backup names, and both were parts of different Works, the folder's Work loses
that part ([`IMPORT-MIHON.md`](IMPORT-MIHON.md), "Both exist"). The entry's
head counts them (`· 1 WORK DROPPED`) and, open, lists each under WORKS as the
summary prints it: `DROPPED FROM <WORK> · <survivor's title>`, with
`· THE WORK ENDED` when it was left with one series. The line opens the Work
while that Work still exists: the job keeps its id **with its `created_at`**,
because `works.id` is reused once the newest Work ends, and an id alone would
open whichever Work took it.

**Hidden means hidden**: with reveal off, a line is drawn only when both of
these hold.

- Its survivor is visible now. A line whose survivor is hidden, has since been
  deleted, or whose id another series took (kept with its `added_at` for that
  reason) is not drawn, since nothing kept says whether it was hidden.
- When the dropped Work still exists (by its id **and** `created_at`, and it
  did not end at the fold), it has a visible part now. A Work can be hidden
  after its fold: the line prints the Work's name, and a Work that kept three
  or more parts can be hidden with HIDE ALL later while the survivor stays
  shown.

A Work that ended, or whose id another Work now holds, can't be asked, so the
job's own record answers, and fails safe: the line is drawn only when the
record shows it was shown. Each line keeps `hiddenAtFold`, whether the
survivor was hidden the moment the fold finished (a fold hides the survivor
when the part folded in was hidden), and a line hidden then stays off the
list however the survivor is shown today, so unhiding the survivor alone
never prints the name of a Work whose other part is still hidden. Each also
keeps `parts`, the parts the Work still had after the fold (id and
`added_at`; none when the fold itself ended it): a Work of three or more that
was shown at its fold, hidden whole with HIDE ALL later and ended after that
is still hidden in its parts (a Work is hidden whole, never in part), so its
line is drawn only while every one of them is visible now, and a part
deleted since cannot say, so it keeps the line off. **A line with no record
is left out and counted**: jobs from before `hiddenAtFold` was kept, whose
public Works' lines are then counted with the hidden ones. That is the side
the owner's rule ("no hidden title or Work name on the page with reveal off")
says to err on. The record speaks only for the fold and for those parts: a
Work hidden after its fold whose parts were then deleted or given to
another Work is past what anything kept can tell. With reveal on, every line
is drawn. A run that throws part-way still records
the folds it made (each series before the throw was written); a job a dead process
left lists none.

### Storage

Migration 66 (`src/lib/server/db.ts`) adds:

- `imports`: one row per file chosen: when, which app, its name, size, when
  Mihon made it (from its name), where it is stored, where it was chosen,
  its state (`read`, `refused`, `waiting`, `running`, `done`, `failed`), the
  refusal, its job, series total and done, and `outcome` (JSON: categories
  left out, shelves, how many rated, browsed, local, refused titles, the
  sources it lacked).
- `import_series`: which series it brought, and whether each was new or
  merged; for a manga that is a book in a group, the group (`seriesHolding`),
  and an earlier import's keys are its series' own and its books' (the same
  library). A GROUP takes the singleton's row with it, as a delete does, so
  the import before a GROUP no longer names those books; the next IMPORT
  does. **Counts are read through `series` and its root, never stored**, so
  they follow reveal (a hidden series is counted apart, above, with reveal
  off) and a series deleted since stops counting. A series deleted takes its
  row with it; a job forgotten leaves the import unlinked.

A scan stays a `scan_jobs` row alone; the log reads both. Migration 71 adds
`scan_jobs.dropped` (JSON, `'[]'` by default): the Works its folds dropped,
written as the job finishes (`finishJob`). A job stored before that migration
has `'[]'`, which is right: nothing recorded its folds, and they cannot be read
back from anything kept. `hiddenAtFold` and `parts` are fields in that JSON,
so they needed no migration.

## Limits

- **No app's downloads but Mihon's** come in from a folder after an import:
  Aniyomi's episodes and LNReader's chapters come in NOT DOWNLOADED, and the
  result page offers no folder to copy them into.
- **Neither Aniyomi's backup nor LNReader's was ever measured.** Aniyomi's
  numbers are the ones the repository named and a mirror of Mihon's, and
  LNReader's names a recollection, not a real file
  ([`IMPORT-ANIYOMI.md`](IMPORT-ANIYOMI.md), "Where each number comes from";
  [`IMPORT-LNREADER.md`](IMPORT-LNREADER.md), "Where each name comes from").
- **ADD A REPOSITORY leaves the page** for EXTENSIONS' repositories tab, and
  there is no ADD AND INSTALL in one go.
- **There is no REPLACE**, by design: a second backup always merges.
- **Choosing which series come in** is not offered, by design: the list is for
  checking.
