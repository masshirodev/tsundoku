# GET STARTED: seven steps in two parts

What a friend's empty install shows instead of "Nothing imported yet". SET
UP's four steps get tsundoku ready; FIRST READ's three walk through what it's
for: find something, keep it, download it. People learn to add a repository
from guides elsewhere, but not how to search, add to the library and download,
so FIRST READ walks through those.

Its other half, the update modal, is [`UPDATES.md`](UPDATES.md), "Told on
entry"; HELP is [`HELP.md`](HELP.md). Its words are in English and
Portuguese ([`I18N.md`](I18N.md)).

## The steps

| #   | Part       | Step                             | Ticks itself when                                                | Its link (and trip)                         |
| --- | ---------- | -------------------------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| 01  | SET UP     | Add a repository                 | a repository of any kind is kept                                 | ASK: EXTENSIONS › REPOSITORIES, `?add=`     |
| 02  | SET UP     | Install an extension             | an extension or a novel plugin is installed                      | AVAILABLE EXTENSIONS →                      |
| 03  | SET UP     | Bring a library you already have | a series an import or a scan brought in is in the library        | OPEN A FILE →, and START SCAN, here         |
| 04  | SET UP     | Read on your phone               | a device pairs, or a phone, tablet or TV has checked in (below)  | SETTINGS › 08 — DEVICES →                   |
| 05  | FIRST READ | Find something to read           | a chapter or an episode is opened from a source (a record)       | the search, or a source's BROWSE →          |
| 06  | FIRST READ | Add it to your library           | a series from a source is in the library (ADD, ADD AND DOWNLOAD) | the last record's preview, OPEN →           |
| 07  | FIRST READ | Download chapters                | a chapter or an episode is queued or downloaded (07, below)      | the series 06 added (or the newest), OPEN → |

- **What's there decides, not a press** (`src/lib/server/start.ts`, a few
  COUNT(\*)s the layout asks on every page). The rules are pure,
  `src/lib/library/start.ts`. A hidden series ticks nothing for someone who
  can't see it.
- **04, exactly**: `phones` in `startFacts` is the number of
  `paired_devices` rows plus the `devices` rows whose kind is `phone`,
  `tablet` or `tv`. A row in `paired_devices` is written by the pairing
  itself, before the phone has loaded anything: `/pair/<code>` (a phone's
  scan of the WI-FI code) and `/pair/tv` (the app's six digits) both call
  `addPaired`. So a phone ticks 04 the moment its code is redeemed, whether
  or not its tab ever sends a request with the new cookie. A `devices` row
  is written by a browser's check-in (`POST /api/devices/sync`): a paired
  phone's first one, a browser that opened SETTINGS, or any browser with a
  setting to keep. Three things take a tick away again: SIGN OUT on a paired
  device's row (deletes its `paired_devices` row; its `devices` row, if it
  checked in as a phone, still counts); a pairing whose phone never checked
  in, once no request has carried it for 30 days (`pruneUnsynced`, run before
  the count); and a device unseen for 180 days (`FORGET_MS`, deleted at the
  next check-in).
- **07, exactly**: `queued` counts the `download_queue` rows of a chapter, an
  episode or a novel's chapter, of any series, and leaves out a book kept
  offline from a server of the reader's own (KEEP OFFLINE, doc/OPDS.md), which
  waits in the same queue: a server is the reader's library, not a source, and
  the chapters' queue leaves its books out the same way (`notOpdsSql`,
  `src/lib/server/engine/queue.ts`): its list and its count (`engineQueue`) and
  PAUSE, while the downloads screen lists the kept books in a section of their
  own, KEPT OFFLINE (doc/OPDS.md). `downloaded` counts `engine_chapters`,
  `novel_chapters` and `anime_episodes` only, so a kept book is out of it too.
- **What ticks a step without a reload**. A step is ticked by what
  is there, and much of it arrives from elsewhere: a phone pairing, a
  download finishing, another tab. The list is the layout's load, which a
  client-side navigation reruns only when something it depends on changes,
  and nothing it reads does. So the open list asks for itself again
  (`pollStart` in `src/lib/start-trail.svelte.ts`, the layout's
  `tsundoku:start` key): on `/start` and on the empty library, every 5 s
  while the page is in view and the list isn't finished, and once whenever
  the page comes back into view or the window regains focus; a hidden page
  asks nothing. The empty library asks exactly while its list is drawn: it stops when the library fills (the ask that brings the
  first series also brings the grid, and the next is not made), when the
  list finishes, and when the page is left, and a library with series never
  asks. A trip's band does the same on its screen (below), and SETTINGS
  reloads every load when the WI-FI panel's poll sees its code used.
- **03 and 06 tell a series apart by how it came.** One ADD made has the
  source's key (`origin_key`) and no scan (`scan_job_id` is NULL); anything a
  scan or a backup brought in has the scan's id, or no key at all. A backup
  or a library file chosen on OPEN A FILE runs as a scan job too
  ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), [`LIBRARY-FILE.md`](LIBRARY-FILE.md)),
  so its series carry its job's id and tick 03. So 06 never ticks 03, and an
  imported Mihon library never ticks 06.
- **03's done row names the import that ticked it** on `/start` and on the library's empty list: `Done · Mihon backup · 382
series` (`Done · library file · 212 series` for one) when the series that first ticked 03 came from an import's job,
  else the step's own `Done · 4 series` and LIBRARY → to `/`. **"The series
  that first ticked 03" is not recorded**, so it is derived: the lowest id
  among the visible series 03 counts (SQLite hands a new row the highest id
  plus one, so that is the first one still there), and its `scan_job_id`
  where an `imports` row has that job (`tickingImport`,
  `src/lib/server/import/log.ts`). A scan's job, a series with no job at all
  (written by hand, or before scans recorded their job), or none, keeps the scan's line. Only a
  finished import names it: one still running, or one that failed partway,
  has a partial count and has not ticked anything as done, so the row takes
  only an `imports` row whose `state = 'done'` (the rule `lastImport` holds)
  and keeps the scan's line until then. So a later import never takes the row over: a library scanned in first (300
  series) and a 2-series backup after it reads the scan's line, `Done · 302
series`, and only a backup that came first names itself. The count is the
  import's own, counted as the viewer may see it, so a backup whose series
  are all hidden later leaves the scan's line while reveal is off. When the
  import's line draws, its quiet link is **IMPORT LOG →**, which opens that
  import's entry in the log, already open (`/import/log?open=backup:<id>`).
- **03's body** is a tsundoku library file first, with OPEN A FILE →, because it brings
  everything at once. Then the three backups, Mihon backup, Aniyomi backup and LNReader backup,
  each with IMPORT A BACKUP → to `/import`. Under them, FILES INSTEAD · EPUBS, AND
  DOWNLOADED CHAPTERS: the library folder with START SCAN beside it, the way
  for files. Its tick line says an import or a scan.
- **05 counts browsing records**, written on the first chapter or episode
  opened from a source, never by the preview alone; forgotten ones still
  count (the row stays, [`READING-ONLINE.md`](READING-ONLINE.md)).
- **Done wins.** A later FIRST READ step ticks the ones before it: ADD AND
  DOWNLOAD on a preview ticks 05, 06 and 07 at once, and the earlier ones say
  `Done · with 06` (or 07). A step done after a skip is done.
- **02 waits on 01; FIRST READ waits on 02**: `After 02 · no source to search
yet`, its part's head `AFTER 02`. No SKIP while blocked: skipping the step
  it waits on is the way to say no.
- **SKIP on any step, UNDO brings it back.** Skipping 01 takes 02 and
  FIRST READ with it, skipping 02 takes FIRST READ (`Skipped with 01`, `3
SKIPPED WITH 02`), with no UNDO of their own: the skipped step's UNDO
  brings them back. A FIRST READ step skipped on its own takes nothing with
  it. Skips are kept on the computer (the `start_skipped` setting), so the PC
  and a paired phone show the same list.
- **Which step opens by itself**: FIRST READ's first step to do, ahead of
  SET UP's (once a source is installed, reading is what tsundoku was
  installed for); otherwise the first step to do.
- **Finished** is all seven done or skipped: the list stops appearing by
  itself and the sidebar's row goes.
- **01 names no repository.** It says where one comes from (ask the friend
  who gave you tsundoku, or search), what each kind holds and its file name,
  and offers three search phrases to COPY, which copies over a plain-http
  Wi-Fi address too (`copyText`'s fallback, `src/lib/clipboard.ts`), and the
  words are there to type as well. tsundoku never points at a repository,
  but gives everything needed to find one.

## The two parts

- **Each part has a head**: `SET UP · 2 OF 4 DONE · ANY ORDER`, `FIRST READ ·
0 OF 3 · IN ORDER`, or what it waits on (`AFTER 02`, `3 SKIPPED WITH 02`),
  or `2 OF 3 DONE · 1 SKIPPED`.
- **A finished part folds to one row**, `✓ Set up · 3 done · 1 skipped ·
repository, extension, phone` (the phone drops the names), with SHOW ↓. A
  part gone wholly with another step's skip doesn't fold: its rows say why.
- **SET UP finished first turns the head to FIRST READ**: `00 — GET STARTED ·
FIRST READ`, `Set up. Now something to read.`
- **The open steps show what to do with**: 05 the search across the sources
  and each source with BROWSE →; 06 a replica of the preview's bar (drawn,
  not pressed) and WHAT YOU READ, the last browsing record, whose OPEN →
  starts the trip on its preview (with none, SEARCH →); 07 a replica of the
  DOWNLOAD row, what downloads for each kind, and IN YOUR LIBRARY, the series
  06 added or the library's newest, whose OPEN → starts the trip on its
  series screen. `firstReadExtras()` in `server/start.ts` gathers them.

## Where it shows

- **The empty library** is the list (`00 — GET STARTED`, `Nothing here
yet.`) until it's finished; then the first day: `Everything is
one search away.`, the sources' search, the sources with BROWSE →, and the
  library folder with START SCAN. With no sources at all, just the folder.
  The first day is only what an empty library shows once GET STARTED is
  finished, which takes skipping FIRST READ, or removing every series again; its search is 05's on the way in.
- **Once the library isn't empty** (06 puts a series in it), the list lives
  on at `/start`: the sidebar's row and the band lead there. Nothing new
  appears over the shelves.
- **`/start`**, a page of its own: the same list, on any install, finished or
  not, so an install that has been set up for a while still shows what a new
  one gets. HELP's first topic
  opens it; HELP's 03 opens it at FIRST READ (`/start#first-read`).
- **The sidebar's foot** starts with `GET STARTED 2 / 7` (accent count) until
  it's finished; on the tablet and phone, MORE's first row. The count is done
  and skipped together, both parts: how far through the whole list, as its
  head says done and skipped apart.

## The way back

A friend needs a way back to the list after a step sent them off. A step's link starts a **trip** (`src/lib/start-trail.svelte.ts`):
the screen it opens wears one band under its top bar
(`src/lib/components/start/StartTrail.svelte`): `← GET STARTED · 01 OF 07 ·
ADD A REPOSITORY · TICKS ITSELF WHEN ONE IS ADDED`, with ✕. When the step
ticks, `✓ 01 DONE · A REPOSITORY ADDED`, what's still open, and BACK TO GET
STARTED → in accent. While the trip waits on a step the band asks for the
list every 5 s (`invalidate('tsundoku:start')`), so a phone pairing or a
download ticks it without a reload.

- **A SET UP trip** lasts on its one screen, across its tabs and its own
  redirects. 03's is OPEN A FILE → or IMPORT A BACKUP →: the band is on the pick
  screen and on the file's own page, `/import/<id>` (its preview, its
  progress and its result, where the step ticks once the import brings a
  series in: `✓ 03 DONE · A SERIES FOUND`). The upload lands there, so the
  trip lasts across it. IMPORT LOG is not the trip's screen and draws no
  band, but a look at it does not end the trip (`through`).
- **A FIRST READ trip is one band for the whole part**, lasting across the
  search, a source's BROWSE, the preview, the series screen and DOWNLOADS
  (`TRAIL` in `library/start.ts`). The reader shows no band, since it shows
  nothing else, and the trip goes on when it closes. The band moves on as
  each step ticks: `FIRST READ · 05 OF 07 · FIND SOMETHING TO READ`, then `✓
05 DONE · READ ONLINE` / `NOW 06 OF 07 · + ADD TO LIBRARY, BELOW`, then
  `✓ 07 DONE · 10 CHAPTERS QUEUED · FIRST READ DONE` with DOWNLOADS → and
  BACK TO GET STARTED →. A trip keeps which FIRST READ steps were done when
  it began (`before`), so a tick on the way is told from one done long ago.
- **The next control wears a 2px accent ring**: + ADD TO LIBRARY on the
  preview while 06 is next, the DOWNLOAD row (on the preview or the series)
  while 07 is; on a phone, while the series' DETAILS is folded, its DETAILS
  line (doc/SERIES.md, "DETAILS"); on a TV the block's DOWNLOAD cell
  (doc/TV.md, "The series screen").
- **On the series just added**, the band takes the place of ADDED TO THE
  LIBRARY: its chapters line ahead of the next step, and the same UNDO.
- **On the phone** the band narrows to `← · 06 OF 07 · ✕`, and BACK → in
  accent once a step ticks.
- It ends with ✕, with the way back, or when its screens are left any other
  way (the sidebar, the library, SETTINGS). Opening those screens on one's
  own never starts one.
- **Kept in the tab's sessionStorage, not the URL**: EXTENSIONS redirects to
  `?tab=repos` after adding a repository, which would drop a parameter, and
  the band with it, at the moment the step ticks.

## On the page

- **04 ticks on any phone, tablet or TV that has paired or checked in**, not
  on "a second device signed in": which way a device came in isn't recorded.
  A paired device, or a phone, tablet or TV in DEVICES, ticks it ("04,
  exactly", above).
- **No "Wi-Fi needs a password first" state.** Wi-Fi pairing needs no
  password: with none, only a code signs in ([`WIFI.md`](WIFI.md)).
  Tailscale does need one, and its way says so.
- **The done row's meta** counts (`Done · 2 repositories`), without the
  repository's kind: a Mihon or Aniyomi repository's kind isn't kept.
- **02's open body** doesn't mention languages, and **02's done link is
  BROWSE →**.
- **`/start` on the desktop** has a heading: `Set up, then a first read.` (and
  FIRST READ's head once SET UP is through).
- **Every block is closed** (doc/design/README.md, "Close every block"): the
  steps' rows, the holds tables and the rows a step leads on from have all
  four sides. On the phone the list runs edge to edge, and the screen's sides
  close it.
- **No cover squares on the rows** a step leads on from (a source, the
  record, the series).
- **The replicas take real numbers**: 06's bar the record's own ▶ CONTINUE
  line, 07's DOWNLOAD row the series' own unread count (NEXT 10 once
  something's on disk). Without a record or a series, the replica goes.

## Limits

- 05's search field and source rows are the first day's; a source that never
  answers still lists.
- The phone's narrower 05 body and tick line are CSS swaps of two messages,
  not one.

## Tests

`tests/start-domain.spec.ts` (what ticks a step, done wins, SKIP and what it
takes with it, the parts and folding, which step opens, the FIRST READ band
as each step ticks, the words); `tests/start-db.spec.ts` (the facts: 03
against 06, records, the queue and downloads, hidden series);
`tests/i18n-domain.spec.ts` (the list in Portuguese, 03's import line
included). `tests/start-flow.e2e.ts`
on its own preview with an emptied database: the list in two parts, ASK and
the band, a pairing ticking a step (a row written by hand, on the trip's
band), leaving ending the trip, SKIP and UNDO
taking FIRST READ, the sidebar's and MORE's rows, the first day once
everything is skipped and the folded parts, and FIRST READ end to end (SET UP
done leading to it, the band from the search through a record, ADD and a
queued chapter to BACK TO GET STARTED), and 03's IMPORT A BACKUP → (the
band on `/import`, its tick when an import lands, the done row's import line
and IMPORT LOG → to the entry). `tests/friend-pair-firefox.e2e.ts` pairs a phone through the real
link on the friend install's Wi-Fi listener and watches 04 tick on the
computer's open `/start` with no reload; `tests/library-flow.e2e.ts`
("the empty library's GET STARTED asks again") watches the empty
library's list tick 04 with no reload, and counts its asks while the list is
drawn, after it is left, after the library fills and on a library with
series. Generated from the design's frames: `tests/start-frame.e2e.ts` (SET
UP's 01 open) and `tests/first-read-frame.e2e.ts` (the parts' heads and every
row), on `/start`.

## The web edition

The web edition ([`WEB-EDITION.md`](WEB-EDITION.md)) has no workstation, so
its GET STARTED is its own (the handoff `web-edition-folder`'s note n1;
`startView(facts, skipped, true)`, which `server/start.ts` asks with
`__WEB_EDITION__`; the self-hosted seven steps are exactly as above):

- **Part one, YOUR FILES**, is one step: **01 Open a folder** on a computer,
  **Open your own files** on a phone or tablet (by CSS: a coarse pointer and no
  hover). Its body is `OpenFolder.svelte`: what a folder can hold (a folder
  per series with CBZ, CBR, 7Z, CBT or PDF files or folders of images inside,
  Mihon's downloads, Hentoid's folder, EPUB at any depth: READ), or on a phone
  WHAT OPENS (CBZ · CBR · 7Z · CBT · PDF, EPUB: READ),
  that nothing is uploaded, and the
  one press, OPEN A FOLDER → or OPEN FILES →. Beside it, when the build
  offers a cloud service, **From your cloud storage** (`CloudStart.svelte`):
  Google Drive, Dropbox and OneDrive, each with what it lets tsundoku see and
  SIGN IN →, or, for a service the build has no client id for, its name
  dimmed and NOT OFFERED IN THIS BUILD with no button
  ([`WEB-CLOUD.md`](WEB-CLOUD.md), "Configuration"). Either way ticks the
  step (the handoff `web-edition-cloud`'s note n1). On a phone or tablet the
  cloud is 01 and the device's own files 02; on a computer the folder stays 01. The order is the device rule in CSS. The cloud way, its order and its
  numbers are there only when the build offers a service: with none, part
  one is the folder alone, unnumbered, as it was before the cloud. Under
  them, **OR · A LIBRARY YOU SAVED**: OPEN A FILE → to `/import`, the third
  way ([`LIBRARY-FILE.md`](LIBRARY-FILE.md)). The step ticks when a scan has brought a series in,
  `DONE · 212 SERIES FROM THE FOLDER` (the words say the folder even when the
  series came from the cloud; [`WEB-FOLDER.md`](WEB-FOLDER.md)).
- **Part two, ALSO: SOURCES ON THE WEB · OPTIONAL**, holds 02 Add a
  repository, 03 Install an extension, 04 Find something to read and 05 Add it
  to your library, in order, and folds by default to one row with `+`.
  Pairing a phone and DOWNLOAD are not here: the library lives in one
  browser, and nothing downloads yet.
- **The count is part one's**: `0 OF 1`, then `1 OF 1`, so the optional
  steps never read as unfinished. The sidebar and MORE say `0 / 1` and
  `1 / 1`, and GET STARTED stays there until part two is done or skipped too.
- The empty library's head says `Your own comics and books, read here.`, and
  that the folder is read in this tab: no account, nothing installed,
  nothing uploaded.

`tests/start-domain.spec.ts` ("the web edition's steps") and
`tests/i18n-domain.spec.ts` hold the variant, in English and Portuguese.

## A server of your own

01's body, in the self-hosted app and the web edition, ends with **OR · Connect
a server of your own** (`src/lib/components/start/ConnectServer.svelte`; the
handoff `web-edition-opds`, boards Main and Start-Phone; [`OPDS.md`](OPDS.md),
"GET STARTED"): the kinds (KOMGA · KAVITA · CALIBRE-WEB · ANY OPDS), a
sentence on what it does, and CONNECT A SERVER → to
`/browse/server/add?from=start`, which comes back here once the server is
added. The web edition adds two lines on reach: a server on your own network
needs the fetcher; one on the internet over https, the fetcher most often.

**Either way ticks 01.** `StartFacts.servers` counts the servers added, and
01 is done on `series > 0 || servers > 0`, its meta `DONE · 1 SERVER` when
only a server did it. A series ADD made from a server is the reader's own
library, not a find on the web: `fromSource` leaves `opds:` keys out, so it
counts toward 01's series and never ticks 06.

This phone's own library (below) shows the same block under what it reads,
with the phone's line: it reads the catalog page by page, with nothing copied
to the phone.

## This phone's own library

Inside the phone and tablet app, the web edition is LOCAL, THIS PHONE's own
library ([`ANDROID.md`](ANDROID.md), "This phone's own library"), and a new
install opens it. Its GET STARTED is its own again (the handoff
`android-local`, board 4 and call 05; c1196;
`src/lib/components/start/LocalStart.svelte`, `startView(facts, skipped,
'local')`):

- **How the server knows.** The build is the web edition's, so
  `__WEB_EDITION__` cannot tell a tab from the app. The tab that starts the
  server worker names it `tsundoku-local` when the app's native side
  (`tsundokuNative`) is there (`web/boot.js`), `web/process.js` turns the
  name into `TSUNDOKU_EDITION=local`, and `edition()`
  (`src/lib/server/edition.ts`) answers `local`. A self-hosted server never
  reads it.
- **`01 — GET STARTED`, `0 OF 2`**: `A library on this phone.` (`tablet` by
  the screen's short side, as LOCAL is named) and `Series you add are kept
here and read here, with no computer. Nothing is uploaded.` Then two
  steps, in a closed box: **01 Add a repository**, open, with one sentence
  and ADD A REPOSITORY →, the screen's one primary action (EXTENSIONS ›
  REPOSITORIES, starting the trip as 01's ASK does); **02 Install an
  extension**, `After 01 · no repository, so nothing to install` until a
  repository is kept, then open with AVAILABLE EXTENSIONS →. They tick as the
  computer's 01 and 02 do; a done row says so and keeps its quiet link
  (REPOSITORIES →, BROWSE →). The trip's band numbers them `01 OF 02`.
- **No folder, no READ ON YOUR PHONE, no FIRST READ.** There is no library
  folder to scan on a phone (a reader's own files are the web edition's
  PICK FILES, a later card), and the phone is what reads. A Mihon backup
  import belongs here eventually and is not drawn.
- **No SKIP, no folding.** The design draws neither; a phone that wants only
  a computer's library pairs one from the same screen. Skips kept on a
  computer are not read: `local` takes none.
- **WHAT READS HERE**, one closed box: MANGA · MANHWA · DOUJIN and NOVELS
  `READ`, ANIME · VIDEO `PLAYS`. The design drew a line under it for what was
  still to come; nothing in the box is.
- **`02 — A LIBRARY YOU SAVED`, `OPTIONAL`**: Open a library file, OPEN → to `/import`
  ([`LIBRARY-FILE.md`](LIBRARY-FILE.md), "Opening"). It brings its repositories, so 01
  ticks with it. No way-back band: the trip's steps here are 01 and 02 alone.
- **`03 — A COMPUTER’S LIBRARY`, `OPTIONAL`**: one row, `+`, Pair a
  computer, `TSUNDOKU ON A COMPUTER · HOME WI-FI OR TAILSCALE`, PAIR →, which
  asks the app for its own first screen (the bridge's `welcome`). Under it:
  `ITS LIBRARY OPENS IN THIS APP, BESIDE THIS ONE · MORE › SERVERS SWITCHES
BETWEEN THEM`.
- **For as long as LOCAL is empty**, the list stays, both steps done
  included: the first day's library folder and START SCAN are not a phone's,
  and BROWSE → on 02's done row is the way to a source. `/start` is the same
  component, and MORE's and the sidebar's GET STARTED count the two steps
  (`0 / 2`) until both are done.
- On a landscape tablet 02 and 03 stand beside 01.

`tests/start-domain.spec.ts` ("THIS PHONE’s steps") holds the rules,
`tests/server-edition.spec.ts` how a server knows, and
`web/tests/local-start.e2e.ts` the screen on the web build with the app
stood in for: a new install's list at 360 px, PAIR →, MORE's count and
`/start`, a repository added through it ticking 01, and a tab with no app
keeping the web edition's own list.
