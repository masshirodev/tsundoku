# A server of your own: OPDS catalogs

Comics already kept on a NAS or a home server (Komga, Kavita, Calibre-Web, or anything else that publishes an OPDS catalog) can be read in tsundoku without copying them over. The reader adds the server once, by its address. From then on it appears in BROWSE like a source: its libraries, its series, and a search when the server has one. A series can be read from the server page by page, added to the library, and kept offline.

This document covers the whole feature: adding a server, signing in, the server's page, a series, reading, keeping books offline, the library's series page, REMOVE, and GET STARTED. It covers each edition (the self-hosted app, the web edition and the phone's LOCAL). The design is the handoff `web-edition-opds` (25 boards, notes n1 to n6, and the owner's answers), in `~/projects/tsundoku-design/handoffs/web-edition-opds/`, with its brief at `~/projects/tsundoku-design/briefs/WEB-EDITION-OPDS.md`. Where this build departs from the boards, "Departures from the design" below says what differs and why.

## The owner's answers this follows

1. **A sign-in is asked for only on a 401.** It can be a name and password (HTTP Basic) or an API key. Kavita's address, which carries its key, needs no form at all.
2. **A series is read from the server each time.** KEEP OFFLINE downloads it. A book the server sends only as a whole file is downloaded to be read, and stays kept.
3. **The same series from another source stays apart.** Its page says SAME TITLE on the meta line. Nothing is merged.
4. **The first build sent nothing back to the server.** Reading progress stayed in tsundoku, and sending it was left to a card of its own (c1229). That card is built: Komga and Kavita are now told where the reader is (see "Progress sent back"). Two editions of a series are not joined (card c1228).
5. **The self-hosted app gets the same screens, without the fetcher's step.** Its FOUND says REACHED BY THIS COMPUTER.

## Where it lives in the code

| Where                                           | What                                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/lib/opds/address.ts`                       | Reading what the reader typed; the places servers keep their catalog; masking a key to its last four   |
| `src/lib/opds/auth.ts`                          | The two ways to sign in, and the headers each sends                                                    |
| `src/lib/opds/check.ts`                         | CHECK: https then http, the usual catalog paths, OPDS 2.0 first, a 401 as the sign-in's cue            |
| `src/lib/opds/feed.ts`                          | Reading a 1.2 (Atom) or 2.0 (JSON) feed into one shape: navigation, books, groups                      |
| `src/lib/opds/formats.ts`                       | What a book's files are, and how tsundoku reads it (`howRead`)                                         |
| `src/lib/opds/tabs.ts`                          | The server page's tabs, from the root feed's well-known links                                          |
| `src/lib/server/opds/servers.ts`                | The servers kept (`opds_servers`), their sign-in, kept and live addresses                              |
| `src/lib/server/opds/client.ts`                 | Asking a server, with its sign-in sent to its own origin and nowhere else                              |
| `src/lib/server/opds/add.ts`                    | ADD A SERVER's server half: CHECK, the held FOUND, CHANGE SIGN-IN and CHANGE ADDRESS                   |
| `src/lib/server/opds/views.ts`                  | What BROWSE's server pages and SETTINGS' rows draw                                                     |
| `src/lib/server/opds/library.ts`                | ADD: the series in the library, one entry per book (`opds_books`); SAME TITLE; the library page's view |
| `src/lib/server/opds/read.ts`                   | Reading page by page (OPDS-PSE in 1.2, a page manifest in 2.0)                                         |
| `src/lib/server/opds/keep.ts`                   | Keeping a book offline, one at a time or a whole series                                                |
| `src/lib/server/opds/progress.ts`               | Telling Komga and Kavita where the reader is in their books                                            |
| `src/lib/server/opds/remove.ts`                 | REMOVE, keeping or taking out its series, and bringing them back                                       |
| `src/routes/browse/server/`                     | ADD A SERVER (`add/`), a server's page (`[id]/`), a series on it (`[id]/series/`), BROWSE's rows       |
| `src/routes/read/[entry]/download/`             | 00 — DOWNLOADING THE FILE, for a book sent whole                                                       |
| `src/routes/settings/ServerRows.svelte`         | SETTINGS › 05 — LIBRARY's servers, CHANGE SIGN-IN, REMOVE                                              |
| `src/routes/series/[id]/OpdsStrip.svelte`       | The library series page's READ FROM line and KEEP OFFLINE                                              |
| `src/lib/components/start/ConnectServer.svelte` | GET STARTED's "OR · Connect a server of your own"                                                      |
| `src/routes/api/opds/`                          | `where` (the address field's live line) and `[server]/image` (covers, asked with the sign-in)          |

Two tables hold it (migration 87, `src/lib/server/db.ts`):

- **`opds_servers`** holds one row per server: its name, its catalog address, the OPDS version, whether it streams pages, its sign-in (`none`, `basic` or `key`, with the secret), and when it last answered or failed.
- **`opds_books`** holds one row per entry of a server's series: how its pages come (`pse`, `manifest`, or none), its page address and count, and its files as JSON.

Migration 87 was the next free number when this branch was cut. Another branch that also takes 87 must be renumbered at integration.

## Adding a server

ADD A SERVER is `/browse/server/add`. It is reached from BROWSE's "+ ADD A SERVER" row, from SETTINGS' servers, and from GET STARTED (`?from=start`, which returns to `/start`).

**The address.** A host and a port are enough (`nas.lan:25600`). tsundoku tries https first, then http. It then asks the places servers keep their catalog, newest first: `/opds/v2/catalog`, `/opds/v1.2/catalog`, `/api/opds` and `/opds`. A whole address is tried as typed first. Kavita's address carries its API key in the path; that key is shown everywhere by its last four (`••••c0de`), including in every link the server's feeds give, because the key is replaced by `{key}` in every address that is kept or sent to the page. As the reader types, `/api/opds/where` says where the host is: on the reader's own network, or on the internet.

**The steps.** The web edition draws three steps:

1. **01 ALLOW.** Only when the host is on the reader's own network. The fetcher must let the browser reach it. This step is folded into the button as "ALLOW AND CHECK →": the page calls `askToAllow` (`$lib/web/own-network.svelte`), then submits.
2. **02 REACH.** The address.
3. **03 READ.** FOUND.

The self-hosted app and the phone's LOCAL reach the server themselves, so they draw two steps, without 01.

**Signing in.** A sign-in is asked for only when the server answers 401. Komga and Calibre-Web send a 401 with a Basic challenge. The form has two tabs: NAME AND PASSWORD (sent as `Authorization: Basic`) and API KEY (sent as `X-API-Key`, which Komga reads). A refused sign-in keeps nothing and says REFUSED THIS NAME AND PASSWORD.

**FOUND.** When the catalog answers, the page shows:

- the name, which can be changed before adding;
- REACHED BY THIS COMPUTER, in the self-hosted app;
- how it is signed in: SIGNED IN AS the name, or SIGNED IN BY THE KEY IN THE ADDRESS;
- the libraries, the series and SEARCH, as far as the feed says.

The password is never shown again. What CHECK found is held on the server for ten minutes under a random ticket, and ADD THE SERVER → sends only the ticket, never the password a second time. When the ticket has gone, CHECK must be run again.

**Adding a server already held once.** When a server whose series were taken out is added again, those series come back as they were (see "REMOVE").

## Through the fetcher

In the web edition, every request to a server goes through the fetcher, the browser extension that lets the page reach what a browser would refuse. This was checked before the screens were built: the fetcher passes `Authorization` and `X-API-Key` through to the server unchanged. A 401 with a Basic challenge reaches the page as a plain 401; it does not open the browser's own password dialog. No change to the fetcher was needed. `fetcher/test/browsers.e2e.ts` asserts both, in Chromium and Firefox.

## A server reads as a source

A server's page is `/browse/server/<id>`, and BROWSE lists the servers first, as **01 — YOUR SERVERS**. That section is always drawn, with "+ ADD A SERVER" as its last row, so the sections after it are numbered from 02.

- **The tabs.** They come from the root feed's well-known links, read by their titles: Komga's "Keep Reading", Kavita's "On Deck", Calibre-Web's "Latest books", "Recently Added", "All series" and "Series". A server with none of them has HOME alone. SEARCH appears when the server publishes OpenSearch or a search template. The bar's search box keeps a term typed before the page has run (a server's page is often reached by a whole load: ADD THE SERVER answers 303), since its value is bound, not drawn from the address: drawn, hydration reset it, and Enter searched for nothing. After that it follows the search the page is on.
- **HOME.** It draws the root's groups (OPDS 2.0) as cover grids with ALL →. A 1.2 server's first tab is drawn the same way. The root's other links follow as ruled rows with their counts.
- **A feed.** A feed of links is drawn as rows, and a feed of books as the cover grid. A feed of books only, reached from a row (one series in a library's list), goes straight to that series' page. MORE ↓ loads the feed's next page and counts what is loaded so far, never a total the feed doesn't give.
- **A tile.** It shows the cover (asked through `/api/opds/<id>/image` with the sign-in), the volume, the format, NOT READ YET where tsundoku can't read it, and IN LIBRARY for a series already added. Hidden series are left out in SQL outside reveal.

**A server away from home.** When it doesn't answer, its page waits with a band: "<name> ISN'T ANSWERING" and TRY AGAIN. When its sign-in is refused, the band offers CHANGE SIGN-IN instead. Nothing is marked gone, and its series stay in the library.

## A series from a server

The series page is `/browse/server/<id>/series?feed=…`. It has:

- the cover and the name, with A SERIES ON THE SERVER;
- the book count;
- SAME TITLE, when another source holds a series by this title;
- **+ ADD TO LIBRARY**, or IN LIBRARY → once it is there;
- **01 — BOOKS**: a row per book, with its format, its size and how it reads here.

How a book reads here (the handoff's note n4):

- **PAGES FROM THE SERVER.** The server streams pages (OPDS-PSE, or a 2.0 page manifest), so any comic reads page by page, whatever its file. A CBR or a PDF pictured page by page says so ("A CBR READS HERE").
- **DOWNLOADED FIRST.** The server only sends whole files, and the file is a CBZ, a CBR, a 7z or a PDF. When a book comes in several of them, the first in that order is the one read ("THE CBZ IS READ"), whatever order the feed lists them in: a CBZ is read in place in every edition, a CBR or a 7z is unpacked once to a cache, and a PDF with a page to draw is refused on a computer (`READ_WHOLE`, `src/lib/opds/formats.ts`).
- **NOT READ YET.** Only an EPUB sent whole, which the text reader does not take from a server yet (see Departures). The book is listed, never left out, and has no READ.

A CBR and a 7z sent whole open in every edition, as a comic of your own does ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A CBR" and "A 7z or a tar"): a CBR by `bsdtar` on a computer, else by the WebAssembly decoder, which holds up to 2 GB, in a tab and on THIS PHONE. A PDF sent whole opens in a tab and on THIS PHONE always, pdf.js drawing each page that is not one picture, and an encrypted one too when it asks no password; on a computer it opens only when every page is one JPEG and it is not encrypted ("A PDF" there). Nothing can tell which kind a PDF is before it is downloaded, so its READ is offered in every edition: on a computer one that doesn't open still downloads, opening it says why (`THIS PDF HAS PAGES THAT AREN’T ONE PICTURE EACH…`, `THIS PDF IS ENCRYPTED…`), and the kept file stays until REMOVE BOOKS KEPT OFFLINE (see "What is not done").

**ADD** keeps the series and its place on the server: one entry per book, nothing downloaded. Its key is `opds:<the feed's kept address>` and a book's is `<series key>#<book id>`, so the series is found again whichever server holding it is added. **READ** before ADD writes a browsing record, as a source's preview does, and ADD after it promotes the same series.

## Reading

A book streamed by page opens in the ordinary reader. Its manifest version starts `online-`, so the page route never caches it, and each page passes through on its way (`src/lib/server/pages/online.ts` asks `opdsReadsOnline` first). Komga counts pages from 1, and tsundoku from 0; `read.ts` turns one into the other.

### A book sent whole

READ on a book the server sends only whole opens **00 — DOWNLOADING THE FILE** at `/read/<entry>/download`. It shows how far the download has got and a CANCEL button, and the reader opens by itself once the book is kept. It asks how far again half a second after each answer, only while the tab is shown, and never over its ← or the system's back on their way. The file comes in 8 MB `Range` pieces, so a large file never crosses the fetcher as one message (Chromium caps one at 64 MB). It is written beside the target as `.partial` and renamed when complete. A book bigger than the room downloads may use is refused before anything is written, and the page names that room as its edition has it. In a tab and on THIS PHONE it is the browser's share: the heading says _Too big for this browser's share · 1.2 GB_ and the line under it ABOUT 340 MB OF THE SHARE IS FREE · NOTHING KEPT HALF-WAY. On a computer it is the disk: _Too big for the room left on the disk · 1.2 GB_ and ABOUT 340 MB LEFT ON THE DISK · NOTHING KEPT HALF-WAY. The size is the book's file's, and the number is keep.ts' `free`: on a computer the disk's room read again at each ask, less the reserve (so ABOUT), and elsewhere the tab's last reading. With no number the line says NOTHING KEPT HALF-WAY alone. A server's series page says the same room on the book's row: TOO BIG FOR THIS BROWSER'S SHARE, or TOO BIG FOR THE ROOM LEFT ON THE DISK. Each load says which (`disk`, `hasDisk(edition())`, as the downloads screen's does), and the words are said once, beside `keptStatus` (`tooBigRow`, `tooBigHeading` and `tooBigFree` in `src/lib/library/downloads.ts`), so /downloads, a server's page and the book's page never disagree. A failed or cancelled download keeps nothing and offers DOWNLOAD AGAIN. The page and its CANCEL and DOWNLOAD AGAIN load the book through its series, as the reader does: with reveal off, a hidden series' book is the same 404 as a missing one, kept or not, so the page answers nothing that tells a hidden book's id from a missing one. Each half-second ask reads the guard (`seenEntryOr404`) and the book's own rows (its server record, one row for the title, its place in the queue), never the series page.

## Progress sent back

Reading a server's book is recorded in tsundoku, as any reading is, and then sent to the server it came from, so the server's own apps show where the reader is (`src/lib/server/opds/progress.ts`). It is always on, in every edition; there is no switch. A book kept offline sends too, for as long as its server is added.

| Server                     | What it is sent                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Komga                      | `PATCH /api/v1/books/{id}/read-progress`: `{ page, completed: false }`, the page counted from 1, or `{ completed: true }`. The book's id is in its addresses.                                                       |
| Kavita                     | `POST /api/Reader/progress`, with the library, series, volume and chapter ids from its page stream's address and `pageNum`. It wants a token, bought with the key in its address (`POST /api/Plugin/authenticate`). |
| Calibre-Web, any other one | Nothing: they have no API for it. OPDS-PSE's `lastRead` can only be read.                                                                                                                                           |

**When.** The reader's one progress call (`/api/reading`) records the event first and never waits for the server.

- **A page turned** is held for five seconds, and only the last one goes. Closing the book sends the held page at once.
- **A finished book** is sent as completed, in place of a held page. To Kavita that is the chapter's page count.
- One book's sends go one after the other, so a slow page never lands on top of a finish.

**What is not sent.**

- **Reading incognito.** It is never recorded, so it is never sent.
- **Pages of a book already finished here.** Both servers would un-read it. It stays finished, as it does in tsundoku, until it is marked unread.
- **A page read offline and sent late,** when the book has been read since.
- **MARK READ and MARK UNREAD.** Only the reader sends.

**Asking for a page is not reading it.** Kavita moves the reader's place to every page it is asked for, unless the address says `saveProgress=false`. tsundoku asks ahead, keeps whole books offline and reads incognito, so `pseAddress` (`src/lib/opds/feed.ts`) puts that on every one of Kavita's page addresses.

**When the server doesn't take it.** A server away, a refused sign-in or any other answer is written once to the log, by its cause and never with an address, since that may hold the key. The reading is saved here all the same. Nothing is asked again until the next event. The one exception is a Kavita token that ran out (they last three days): a new one is bought once, and the send tried once more.

The requests were written from the two servers' own source (Komga's `BookController`, Kavita's `ReaderController`, `PluginController` and `OPDSController`), read in December 2026. They have not been run against a real Komga or Kavita.

## Kept offline

Kept books are written to `<library>/OPDS/<series>/<entry>.<cbz|cbr|cb7|pdf>`, a folder no scan reads. The entry becomes available and is then read like any file, with or without the server: the reader opens it by the name its row keeps, and tells what it is by its first bytes, as it does any comic (`sourceOf`, `src/lib/server/pages/index.ts`).

- **A book sent whole** is the server's file, under its own format's extension (`keptName`, `src/lib/server/opds/keep.ts`).
- **A book streamed by page** is kept by fetching its pages and zipping them into a CBZ, whatever the server calls its file.
- **A copy kept before CBR, 7z and PDF were read whole** is a CBZ named `.cbz`, as it always was: only a CBZ was kept whole then, and a streamed book was zipped. It keeps its name, since the reader and REMOVE BOOKS KEPT OFFLINE read the name its row holds, never a pattern, so nothing is migrated. A `.cbz.partial` such a download left at a restart is written again from the start under the same name.
- **The half-written file** is that name and `.partial` (`<entry>.<format>.partial`), renamed once whole; CANCEL removes it by the same name. The start-up sweep takes a `.partial` under `OPDS/` by its own rule, whatever its extension ([`DOWNLOADS.md`](DOWNLOADS.md), "What a stopped process left").

**KEEP OFFLINE** on a series keeps every book the server serves that has no file here. It runs one book after another, so a long series never opens fifty downloads at once. A book that fails, or is too big, is passed over and the rest go on. While it runs, the page says KEEPING BOOK n OF m, with CANCEL. The strip asks again a second after each answer, only while the tab is shown, and never over a tap or the page's ← on its way (doc/NAVIGATION.md); so does a server's series page while a book downloads. SETTINGS shows how much is kept in all (KEPT OFFLINE · n BOOKS · size).

**Every book waits in the download queue** (`download_queue`, keyed by its entry, `src/lib/server/opds/keep.ts`), in a lane of its own in the downloads' one shell ([`DOWNLOADS.md`](DOWNLOADS.md), "The queue and the worker"). The lane starts with the server (`init` in `hooks.server.ts`, in every edition: it needs no engine), and the first KEEP starts it if it isn't running.

- **One book of a server at a time, three servers at once.** A server is told apart by its address's origin, which its series' key holds. KEEP OFFLINE on a series queues its books in order, so they download one after another; the lane takes the next as soon as one ends.
- **The queue's tries.** A failure is tried three times in all, from 15 s apart, then says FAILED with TRY AGAIN, which gives it its tries afresh. No network is a wait, with no try spent.
- **TOO BIG is final at once.** Before a book sent whole is asked for, its size is held against the room downloads may use, the same reader and reserve as every lane's (`roomFor`, `src/lib/web/room.ts`): the disk on a computer, the browser's share in a tab and on THIS PHONE. A book streamed by page is stopped once its pages pass that room. Either way nothing is kept, and no try makes it fit. Every screen that says TOO BIG names that same room: the book's own page, its row on a server's series page, and the downloads screen ("A book sent whole").
- **A restart resumes.** A book a stopped process left half-way goes back to the queue, its `.partial` written again from the start.
- **CANCEL** takes the book out of the queue at once, and the download under way stops at its next piece, keeping nothing.
- **KEEPING BOOK n OF m** is read from the queue's rows and the library alone: the books still waiting, the ones passed as failed, and the ones kept since the first of them was queued (by the book's `arrived_at`). So it holds across a restart. A kept book taken back out of the library (`forgetKept`, REMOVE BOOKS KEPT OFFLINE) loses its arrival with its file, so when KEEP OFFLINE keeps it again it arrives anew and is counted; an unread book that arrives again is new on the library's card too, as any arrival is ([`LIBRARY.md`](LIBRARY.md), "New chapters"). A book kept again with nothing taken out keeps its first arrival.
- **PAUSE doesn't hold a book.** It is the chapters' queue's: the downloads screen's PAUSE cell and its band leave the books out, and their lane goes on.
- **No chapter's lane takes one** (`queueKindOf` asks for the OPDS key first), and the chapters' recovery and the downloads screen's chapters, episodes and novels leave them out.
- **The downloads screen lists them in a section of their own**, KEPT OFFLINE, after the queue's (`keptQueue` in `keep.ts`, drawn by `keptView` and `keptStatus` in `src/lib/library/downloads.ts`). A group per series, in the order its first book waits, with its cover, title and KEEPING BOOK n OF m (the strip's own count; `n FAILED` once nothing is left to keep but the failed), after DOWNLOADING · while one of its books downloads. The cover opens the series when it is in the library; a browsing record's book has no series screen, so its cover is not a link. MORE ↓ (`?open=<series id>`) shows its books: QUEUED, the one downloading as `got OF total` (its bytes alone when the size is not known yet), FAILED · n TRIES, and TOO BIG, which names the room it was held against: the disk on a computer, the browser's share in a tab and on THIS PHONE, and TOO BIG alone on a phone's width (below 600 px, the switch every long and short form on the screen shares). Measured on a computer's row at 800, 600, 412 and 360 px, in both languages, it stays on one 44 px line inside the row with the title whole beside it: a 19-character title keeps 376, 176, 264 and 212 px in English and 336, 136, 216 and 164 px in Portuguese, whose GRANDE DEMAIS PARA O ESPAÇO LIVRE NO DISCO is the widest (384 px) and leaves a title 136 px at 600 px, where a longer one ends in an ellipsis, as every title there does. The one action is CANCEL N (`?/keepCancel`, the series page's CANCEL, `cancelSeriesKeep`); there is no ↑ TO THE TOP, RETRY or ✕, since a book's order is the series' and its TRY AGAIN is its own page's (see "What is not done"). A hidden series' books are left out unless hidden is revealed, in the query itself, and CANCEL N refuses one it would not list. The screen's live version carries each listed book's state ([`DOWNLOADS.md`](DOWNLOADS.md), "Live"), so a book that starts, lands or fails redraws it; its bytes mid-download are as of the last load. While a book is listed, NOTHING QUEUED is not drawn. With no engine set up the screen is there for the books alone: KEPT OFFLINE with no chapters' queue, PAUSE or band, as of its last load (nothing listens there without an engine), and a 404 once the viewer sees no book; CANCEL N on the last one goes back to the library ([`DOWNLOADS.md`](DOWNLOADS.md), "Turning it on").

## In the library

The library's series page (`/series/<id>`) treats a server's series as read from the server:

- Its rows without a file say ONLINE, and a tap reads them from the server.
- A book sent whole is the exception: a tap on its row starts its download and opens 00 — DOWNLOADING THE FILE.
- ▶ START or CONTINUE, and the top bar's ▶ once that cell has scrolled away, do what the row of the book they land on does: an unkept book reads from the server, and a book sent whole starts its download and opens 00 — DOWNLOADING THE FILE (`keepThenOpen`, the row's own). They read online while the server is still added and the device is online, so the downloads engine is not asked; offline, or with the server removed, they say NO FILE and open nothing. Both cells ask `continueCta`, which marks a book sent whole (`LibraryOpds.files`); its link is the download's page, which offers the download when no script runs, and it preloads nothing, since a preload taken before the download is asked would say it never started.
- A book nothing here reads yet (an EPUB the server sends only whole) says **NOT READ YET** in ink, as the server's own page does: listed, never dimmed as missing, with no ↓, and a tap opens nothing (in SELECT it still selects, so DELETE and the rest reach it). The verdict is the server's own (`readWayOf`, `howRead`), carried as `LibraryOpds.notYet`, the books whose way is none and that are not kept; a kept one is a file like any other. When ▶ START or CONTINUE lands on such a book, the cell names it (`… · NOT READ YET`) and opens nothing, as NO FILE does, rather than skip to a later book. The top bar's ▶, drawn once that cell has scrolled away, does the same (`▶ NOT READ YET`, dimmed, no link): both cells ask one rule, `notReadYet` in `src/lib/library/series.ts`, so they cannot disagree. A page held from before `notYet` (a device's copy, the service worker's) reads it as empty and draws those rows as it used to.
- A line above the list says READ FROM <server>, how many books are kept offline out of how many, and offers KEEP OFFLINE.
- When the server has been removed with its series kept, the line says so; what is kept still reads.
- KEEP OFFLINE, its CANCEL and a row's download go through the page's own series, like every other action there: with reveal off a hidden series is the same 404 as a missing one and starts nothing, and a row's download takes only a book of the series on screen.

The library page doesn't ask the server anything when it opens, so it has no away band. The reader says when the server doesn't answer.

## SETTINGS

SETTINGS › 05 — LIBRARY lists the servers after the folders, at `#servers`. Each row has:

- the name, the address (a key shown by its last four), when it last answered, and who it is signed in as (never a password);
- **CHANGE SIGN-IN**, or CHANGE ADDRESS for a server whose key is in its address. It opens a form inline, with CHECK AND SAVE. The server checks the new sign-in first, and nothing it refuses is kept.
- **REMOVE**, which opens a sheet, described below.

## REMOVE

REMOVE opens a sheet: "Remove <name> from tsundoku?". It offers two choices:

- **KEEP ITS n SERIES · THE DEFAULT.** The series stay, with what was read, the ratings and the shelves, as a folder's REMOVE keeps its series. Kept books still read. The others wait for a server holding them to be added again.
- **TAKE THEM OUT TOO.** The series are deleted, and their kept files go with them. Each series is first remembered in `remembered_series`, the same memory a source's take-out writes, with whether it was in the library or only a browsing record (READ without ADD).

The sign-in is deleted either way, and nothing on the server is touched. When a server is added again, every remembered `opds:` series it holds is written again and restored from that memory (`bringBack`), in the background after ADD THE SERVER. A browsing record comes back as a record, never into the library.

## GET STARTED

GET STARTED's 01 ("your library") offers, under the folder, **OR · Connect a server of your own**. It lists the kinds (KOMGA · KAVITA · CALIBRE-WEB · ANY OPDS) and CONNECT A SERVER →. In the web edition it also says which reach needs the fetcher. Either a folder or a server ticks 01: `StartFacts.servers` counts the servers added. A server's series counts as the library's own, never as a find on the web, so it ticks 01 and not 06. For the same reason a book kept offline from a server ticks no 07: it waits in the download queue, but `StartFacts.queued` leaves it out (`notOpdsSql`), as the chapters' queue does (its list and count, `engineQueue`, and PAUSE), and `downloaded` counts only chapters, episodes and novels' chapters. The downloads screen still lists it, under KEPT OFFLINE. The phone's LOCAL shows the same block under what it reads.

## Editions

- **The self-hosted app.** All of the above, without the fetcher's step. FOUND says REACHED BY THIS COMPUTER.
- **The web edition.** All of the above. A server on the reader's own network needs the fetcher's ALLOW, folded into "ALLOW AND CHECK →". Without the fetcher, the page says the fetcher is missing.
- **The phone's LOCAL edition.** It gets OPDS too, decided while building this. Its server is the phone itself, so it reaches a server on the home Wi-Fi directly, with no fetcher step, as the self-hosted app does. Its GET STARTED shows the block with the phone's own line.

BROWSE itself is still engine-only (it is a 404 without the engine, as before). The server pages (`/browse/server/…`) work in every edition, whatever backend serves downloads.

## Departures from the design

Where the boards and the repository disagree, the repository wins. These are the places this build departs, and why:

- **No PIN on a server's row in BROWSE.** BROWSE's pins are a source's: they are keyed by an extension's id and kept in the engine's settings. A server is not an extension, and pinning one would need a second pin store. The server rows sit at the top of BROWSE anyway.
- **RECENT doesn't list servers.** RECENT is built from the engine's history of sources opened. Opening a server writes no such row.
- **No A–Z letter strip on a server's HOME.** A feed gives no index of its titles, and building one would mean walking every page of the feed.
- **EPUB is NOT READ YET.** The boards read an EPUB sent whole in the text reader. Reading one kept from a server needs the text reader to take a downloaded book rather than a file from a scan, which is left for a follow-up. The book is listed, never hidden.
- **BROWSE stays engine-only.** A build without the engine still 404s on BROWSE, as it did. The server pages don't depend on the engine and can be reached from SETTINGS and GET STARTED.
- **GET THE FETCHER → links to nothing new.** There is no install page in the repo to link to, so the band only says the fetcher is missing.
- **The ADDED band sits on the server's series page,** not on the library's: ADD keeps the reader where they were, with OPEN →.
- **A library series' readable rows say ONLINE, not "ON <server>".** The row and its words are the series page's shared EntryList's, used by sources too. The server's name is on the READ FROM line above the list.
- **YOUR SERVERS is always drawn** and renumbers BROWSE's sections (PINNED is 02, RECENT and the kinds after it). The BROWSE and TV specs that named a section by number were updated.
- **The download page is `/read/<entry>/download`,** beside the reader it opens into, rather than a sheet over the series page. It survives a reload, and the reader's dark tokens are pinned on it as on the reader.
- **FOUND doesn't count BOOKS.** A catalog's root says how many libraries and series it has, at most. Counting books would mean walking every series.
- **The library's series page has no away band.** It never asks the server when it opens (see "In the library").

## What is not done

- **The fetcher's window for a server is not walked in a browser.** `web/tests/opds.e2e.ts` adds the fake Komga in a tab, but on 127.0.0.1, which the development fetcher may always reach, so ALLOW AND CHECK → answers without the window. Asking the reader is walked for a repository instead (`web/tests/own-network.e2e.ts`, Chromium only). See "Tests".
- **EPUB from a server** (see Departures).
- **A whole PDF a computer can't open.** On a computer, a PDF sent whole with a page to draw, or an encrypted one, is downloaded before anything can tell, and then refused when it opens; the kept file stays until REMOVE BOOKS KEPT OFFLINE. What a computer does with such a PDF waits on the owner's choice (c1751).
- **A book from a 1.2 list opens as a series of one.** Only Komga's OPDS 2.0 feed links a book to its series (`metadata.belongsTo.series`). Komga's 1.2 lists (On Deck, Keep Reading, Latest books) and Kavita's chapter entries carry no series link: the series is only in Komga's title (`<series> <n>: <title>`). Calibre-Web puts it only in the entry's content (`SERIES: <name> [<index>]`). A tile from such a list opens a page holding that one book. Reading the series from the title or content text would join them, which is left for a follow-up. Kavita's own lists are of series, so they are not affected.
- **GET STARTED's block has no end-to-end test of its own.** Its facts are tested (`tests/opds-flow-db.spec.ts`, `tests/start-domain.spec.ts`) and its way back (`?from=start` returns to `/start`) is walked in `tests/browse-opds.e2e.ts`.
- **TRY AGAIN for a failed book from the downloads screen.** KEPT OFFLINE lists a failed book as FAILED · n TRIES, but its TRY AGAIN is on its own page only. KEEP OFFLINE on the series again does not queue it afresh either: the book's failed row is already in the queue, and queueing passes a row that is there.
- **Joining editions** (card c1228), by the owner's answer 4.

## Tests

- **`tests/opds-domain.spec.ts`**: the pure half. It covers reading an address, CHECK against the fake servers, both feed versions, formats, and the tabs.
- **`tests/opds-library-db.spec.ts`**: the servers kept; the sign-in sent to its own origin only; ADD; reading over PSE and a manifest; keeping a book (streamed, and sent whole in pieces); a CBR sent whole kept in pieces under `.cbr`, the server's file byte for byte, and its pages read back from it as the fake's own pictures; a PDF sent whole kept under `.pdf` and read on a computer, page by page; too big, CANCEL; SAME TITLE; covers; and the books named NOT READ YET for the library's series page, the real EPUB book from the fake Calibre-Web alone, besides a stored book whose file is rewritten into an EPUB.
- **`tests/opds-keep-db.spec.ts`**: the books in the queue. It covers one book of a server at a time and two servers side by side, a failure tried three times after the queue's backoff and then TRY AGAIN, TOO BIG refused at once short of the reserve with nothing asked, CANCEL mid-book leaving no row and no file, CANCEL of a CBR queued but not running leaving no row and no `.cbr.partial` a restart left, a restart resuming a book left half-way, the first KEEP starting the lane, PAUSE not holding a book, no chapter's lane or screen taking one, and KEEPING BOOK n OF m read from the rows alone, over the three books Calibre-Web's Quiet Orchard keeps (the CBR among them), a book kept again after REMOVE BOOKS KEPT OFFLINE counted in it. Then the downloads screen's books: read in the queue's order, grouped per series with the strip's count, a book downloading with its bytes against its size, FAILED with its tries and TOO BIG apart from FAILED, and only books (no chapter, episode or novel).
- **`tests/opds-flow-db.spec.ts`**: the screens' server half. It covers CHECK and the held ticket, the key masked in every address FOUND shows, CHANGE SIGN-IN refused, a server's page and a series (hidden kept out), REMOVE keeping or taking out and bringing back, KEEP OFFLINE on a series and CANCEL (Calibre-Web's three books sent whole, the CBR among them, counted as ones their rows download), and GET STARTED's facts.
- **`tests/hidden-routes-db.spec.ts`**: hidden means hidden on the download page (its load, kept or not, CANCEL and DOWNLOAD AGAIN) and on the series page's KEEP OFFLINE, CANCEL and a row's download, with reveal off and on; the downloads screen's KEPT OFFLINE section (a hidden series' books left out of the load and its CANCEL N refused with reveal off, both shown and cancelled with it on, MORE ↓ opening only the series asked for); a book of another series refused; a series made public out of a hidden root shown.
- **`tests/downloads-domain.spec.ts`** ('a server’s books kept offline'): the KEPT OFFLINE rows' words, and TOO BIG's words said once for every screen (`tooBigRow`, long and short, `tooBigHeading` with a size, `tooBigFree` with a number, 0 included, and with none) on a computer and elsewhere, in both languages, `keptStatus`' TOO BIG the same as the row's.
- **`tests/downloads-editions-db.spec.ts`** ('a screen listening to the queue, with a server’s books kept offline'): whether TOO BIG names the disk, the book's page's load and a server's series page's (its answer with the books, and its trouble) saying `disk` on a computer and not in a tab or on THIS PHONE, over a book the keep lane found too big; the downloads screen's load beside the chapters' queue, the live version moving with a book, and the screen with no engine set up: 404 with no book (a chapter queued or not), KEPT OFFLINE alone with `view` and `down` null for one book, a hidden series' book a 404 with reveal off and listed with it on, and CANCEL N on the last book the viewer sees a 303 to the library, where one left, or an engine set up, answers as ever.
- **`tests/downloads-flow.e2e.ts`** ('a server’s book too big names the disk…'): in the self-hosted build, a book too big beside one queued. /downloads' row says TOO BIG FOR THE ROOM LEFT ON THE DISK from 600 px up and TOO BIG below, at 800, 600, 412 and 360 px in both languages, on one 44 px line with the title whole (its `measured` line prints each width); the book's own page says _Too big for the room left on the disk · 1.2 GB_, the disk's free line and SEE WHAT’S KEPT →, in both languages. A server's series row has no e2e of its own here: its page asks a live server's feed, which that world has none of, and `browse-opds.e2e.ts` walks the page without a book too big.
- **`tests/opds-progress-db.spec.ts`**: progress sent back, through the reader's own call. It covers what Komga and Kavita are each sent, pages held and the last one sent, a page still on its way let land before the finish, a finished book paged through again, a late offline event, a server away or refusing, Kavita's token bought once and again when it runs out, `saveProgress=false` on every Kavita page read or kept, and nothing for Calibre-Web, incognito or a book of no server. The fakes have none of these routes, so the requests are read where they leave.
- **`tests/browse-opds.e2e.ts`** (the `browse` project): the screens in the self-hosted build. KEEP OFFLINE's poll, its download held by a Calibre-Web fake of the case's own (`hold`, released at the end), lets the series page's ← and the system's back reach a screen that takes three seconds to load. It covers adding Komga with the sign-in asked only after the 401, a term typed into a server's search while its app script is held is kept through hydration and is what Enter searches for, Kavita's key never in the page or a link, ADD and READ page by page with the sign-in on every page request, Calibre-Web's whole file downloaded and then read (its server page saying DOWNLOADED FIRST, THEN READ for the CBR, with its READ, and NOT READ YET with no READ for the EPUB alone), a server away with TRY AGAIN, and SETTINGS' row and REMOVE. Then, from the library's series page: READ FROM the server, its rows ONLINE, KEEP OFFLINE keeping all three books, and a whole-file book's row downloading it before the reader opens, after an ADD from GET STARTED that returns to `/start`. The same page pins NOT READ YET on the one book nothing reads yet, an EPUB sent whole (Calibre-Web's Quiet Orchard Vol. 4), and on no other row: in ink, and a tap that asks nothing of `/read/` and stays put for a whole second, not just until the network is quiet (a navigation started late would pass that), followed by Vol. 1 opening, so the watch is shown to see a row that does open. That no such row draws a ↓ is not asked: a server's series downloads nothing on that page, so no row of it has one. Then the CBR sent whole (Vol. 2): its row opens the download's page, the fake is asked for `/books/b32/file/cbr` every time with the sign-in, and the reader draws a page of it (a picture with a width, and no `THIS CBR…` refusal). CONTINUE on a book sent whole comes next, after Vol. 2 is marked read through, and then CONTINUE on the EPUB, after Vol. 3 is: the file runs in order, and a mark read through is never undone, so the two take the books in that order. The top bar's ▶, once CONTINUE has scrolled away, refuses such a book too; that refusal is pinned on the EPUB, the book CONTINUE lands on. Its last step resets the fake engine, because SETTINGS asks the engine what it can do, and the next file reads the engine's calls as its own. The downloads screen's KEPT OFFLINE is walked with a held Calibre-Web of its own too: KEEP OFFLINE on its Quiet Orchard (three books, Vol. 1, the CBR Vol. 2 and Vol. 3, kept), then `/downloads` lists the series with DOWNLOADING · KEEPING BOOK 1 OF 3, MORE ↓ shows Vol. 1 at `got OF total` and Vol. 2 and Vol. 3 QUEUED with CANCEL 3 its only button, and CANCEL 3 takes the group away and the series page's count with it. NOTHING QUEUED kept away while a book is listed is not asked there, since the world it shares has chapters queued already: `tests/downloads-flow.e2e.ts` holds it, with one book queued and nothing else, then the book gone and the block drawn. Both held cases take their series' books out of the queue as they end (`cancelKeep`, the screen's own CANCEL N), passed or failed: a closed fake's books end FAILED and would stay listed under KEPT OFFLINE for the world's later cases, `browse-flow.e2e.ts`' reading of `/downloads`' words among them.
- **`tests/browse-server-add-frame.e2e.ts`, `browse-server-frame.e2e.ts`, `browse-server-series-frame.e2e.ts`**: generated by `gen-conformance` from the boards Add-Address, Server-Landscape and Series-Tablet (maps in `temp/design/`, untracked). They pin the frame and the measurements of ADD A SERVER, a server's page and a series on it. The server pages are measured against **Frame Shelf**, a fake Kavita that `tests/browse-setup.ts` starts and adds as server 900 before any spec runs; `browse-opds.e2e.ts` removes every server but that one. Regions a self-hosted page doesn't draw (step 01, the fetcher's) or that need a typed address (the live WHERE line) are left out of the maps.
- **`fetcher/test/browsers.e2e.ts`**: the fetcher passes `Authorization` and `X-API-Key`, and a 401 Basic challenge reaches the page without a browser dialog.
- **`web/tests/opds.e2e.ts`** (the web suite, Chromium and Firefox): the web edition's own walk, through the real development fetcher. ADD A SERVER's three steps, ALLOW AND CHECK → on the fake Komga, the sign-in asked after its 401, FOUND and ADD THE SERVER, its page, a series and ADD, then READ turned page by page to the fourth, each page its own request with the sign-in and the book's whole file never asked. Then the server is told of it: Komga's `PATCH` leaves through the fetcher, with the sign-in.

The fake servers (`tests/helpers/opds-server.ts`) speak as Komga (OPDS 2.0, Basic sign-in), Kavita (1.2 with PSE, its key in the address) and Calibre-Web (1.2, whole files only, Basic sign-in, a search template), with invented titles only. One book, Quiet Orchard Vol. 4, is listed only as an EPUB: Calibre-Web sends it whole, so it is NOT READ YET there, while Komga and Kavita stream it page by page, as they stream every book. The whole files are real, made of invented bytes (`wholeBytes`): a CBZ, a RAR 5 of the book's own pages for a CBR, and the scan-shaped `tide-charts.pdf` of `tests/fixtures/formats/` for a PDF; only the EPUB, which nothing downloads, is not one. Every file route answers `Range`, whatever the file, and each acquisition link says the length of the bytes it serves. They record every request with its headers, and can be taken down (`setDown`) to test a server away. One started with `hold` keeps every request with a `Range` header (a book's download) unanswered until `release()`, answering the rest as ever; a case that holds starts a server of its own, since a hold on a fake the file's other cases use would hold their downloads too.
