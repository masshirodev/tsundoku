# Offline

The tablet keeps the chapters it is about to read, so reading goes on when the
workstation can't be reached: on the train, with the Wi-Fi down, or with the
workstation asleep. It's Mihon's download-ahead and delete-after-read, done in
the browser. All of it needs a secure context, so it needs HTTPS or localhost
([`SERVING.md`](SERVING.md)).

## Two questions

"Offline" is two questions, and `src/lib/offline.svelte.ts` answers them apart:

- **Is there a network?** `offline.online`, the browser's own word. A source, a
  site, a catalogue and a download ask it, in every edition.
- **Is the server out of reach?** `offline.serverOut`. On a computer's app the two
  are the same, since the network is how a device reaches the workstation. In the
  web edition and on THIS PHONE the server runs in the browser that asks, so it is
  never out of reach: with the network off the library scrolls on and opens its
  series, a rating and a setting are saved, LISTS and KIND can be changed, a
  passage is kept at once, and a word is looked up. In Firefox that takes the page's
  fetch sending its own `no-store` writes, every form's, with the default cache
  mode, since Firefox refuses `no-store` offline before the service worker is asked
  ([`WEB-EDITION.md`](WEB-EDITION.md), "No `no-store` on a write to the app's
  own address either"). The offline shelf, the dimmed
  tiles and `○ OFFLINE · CACHED STILL OPENS` are the self-hosted app's alone.

What is below is the self-hosted app's, unless a section names another edition.

## What is kept

**While a chapter is open,** the reader keeps it and the next two available
chapters of the series (`keepFor` in `src/lib/cache/policy.ts`):

- a chapter already read is let go, and so is anything of the series that no
  longer belongs in that window: delete-after-read;
- chapters that aren't downloaded (`available = 0`) are skipped;
- the whole cache stays under **2 GB**, and the oldest-cached entries go first,
  never the ones being read now (`evict`).

A kept chapter keeps its OCR'd text too (`/api/entries/<id>/text`), fetched
again on every visit, so a Japanese chapter's lookups work offline
([`JAPANESE.md`](JAPANESE.md)).

**By hand,** the series screen's SELECT has **↓ CACHE** and **REMOVE CACHE**,
each showing how many of the selection it would change.

**Never cached:** a hidden series (hidden directly or by its root), anything
while reveal is on, and anything while incognito. The cache is something left
on the tablet, and those modes leave nothing behind. The cache refuses them
itself: every keep (`keepAhead`, `cacheBook`, `cacheMany`,
`keepEpisodesAhead`) is given the facts (`{ hidden, reveal, incognito }`) by
its caller and, when one is set, asks the workstation nothing and puts
nothing (`mayLeave`, `src/lib/cache/privacy.ts`). The outbox asks the same
rule of the same facts (`mayQueue`, "Writes that wait").

## How an entry is cached

### One module per bucket

The device keeps three buckets apart on purpose (their budgets, writers and
lifetimes differ), and each is one module under `src/lib/cache/buckets/`
that owns its name, its "already kept" test and the check an answer passes
before it is put. The service worker imports them, so they reach no `$app`,
no runes and not `src/lib/offline.svelte.ts`, which imports the names from
them instead.

| Bucket              | Module        | Written by              | May be put                                                | Already kept (`kept`)                                                                              |
| ------------------- | ------------- | ----------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `tsundoku-entries`  | `entries.ts`  | the readers and ↓ CACHE | a reader copy by `readerCopy`; an API answer by `apiCopy` | a chapter's marker at the manifest's version; a novel's entry's marker naming this book (its `v=`) |
| `tsundoku-episodes` | `episodes.ts` | the player and ↓ CACHE  | the same two checks                                       | the episode's marker, and a one-byte probe saying the workstation's file is the same               |
| `tsundoku-screens`  | `screens.ts`  | the service worker only | `storable`: `ok`, this origin, not `no-store`             | a copy under the screen's path, whatever its query (the library's CONTINUE offline)                |

`readerCopy` and `apiCopy` sit in `buckets/base.ts` with what the buckets
share (opening one, reading and writing a marker). The screens bucket's check
is not `readerCopy`: that one reads a reader's `__data.json` and keeps it,
and judges a page a keep pass asked for by name, while a screen is whatever
was navigated to, kept as it passes through the worker, and its
`__data.json` is never kept (SvelteKit sends each one `no-store`). The
worker writes nothing into the other two buckets: it only reads them.

`src/lib/cache/device.ts` fills and empties the first two, and is where the
refusal sits (below, "Never cached"). It writes into `tsundoku-entries`, in
this order:

- its OCR text (`/api/entries/<id>/text`), when OCR has read it;
- every page image, then the manifest (`/api/entries/<id>/pages`);
- the reader's page and its data (`/read/<id>`, `/read/<id>/__data.json`);
- **last, a marker** at `/__cache/series/<series>/entries/<entry>`, carrying
  the size and manifest version, and `chapter: true`: a chapter whose manifest
  lists no page (a folder with no picture, a CBZ with none, a source listing
  none) is kept as 0 bytes and `pages: 0`, the very shape of a marker kept
  before markers named their book (below, "Novels are kept whole"), and the
  field says which it is.

The screens count markers, so an entry cut off half-way (offline mid-copy, the
page closed) is never counted as cached, and the next open finishes it. A
chapter kept for the first time gets its reader copies only after its pages,
just before the marker: the service worker serves a kept reader page whenever
the workstation can't be reached, so a copy written before a pass that was then
cut off would open a reader whose pages fail instead of the offline fallback,
and a copy with no marker is one no drop names and the budget never counts.
Since those copies are the pass's last asks, a first keep is marked only once it
has kept both: one whose reader asks go unanswered (the workstation gone after
the last page, or a 5xx), meet reveal turned on since the pass began (the page
comes `no-store`, below), or are refused (a copy `readerCopy` will not keep,
below: a redirect, the load's own 404 or its error) is not marked either.
Whatever copy it put goes, the pass fails, and such a chapter is not listed or
counted; SELECT's ↓ CACHE, which runs the same pass, leaves its row without ↓. A
cut or reveal leaves the rest of what the pass put: one cut at a page leaves its
OCR text and the pages before the cut, and no manifest, which is put after the
last page; one cut at its reader asks, or met by reveal, leaves its OCR text,
every page and the manifest (`/api/entries/<id>/pages`). None of it opens the
chapter offline, which has no reader copy (the worker serves the text only to a
reader, a page only when that page of that chapter is asked for, and the
manifest network-first, so the kept one only when the workstation does not
answer: the image reader asks for it to show the next chapter's first pages or
lay that chapter on its strip, with no network only for a chapter with a marker,
so with a network and the workstation asleep the strip can still draw such a
chapter's pages): the next pass asks for the chapter whole again and, finishing,
keeps them, and the hide sweep lets them go by the entry's id. A refusal leaves
nothing of the entry: its pages, manifest and OCR text go too, by the names the
pass put them under, since a refusal may not change and nothing unmarked is
counted, listed, or reached by the budget, a drop or REMOVE CACHE. One that does
not change costs that much on every pass: a folded book's own entry, open while
another edition is the one it opens in, redirects there for good, so its pages
are fetched and let go each time it is opened and it is never marked (a shadowed
chapter is never asked: `keepFor` chooses among the series' entries, which leave
those out). One chapter's pass runs in one tab at a time, by a Web Lock named
for the entry (`tsundoku-keep-<id>`) and held through the whole pass, its
failure included: another tab's pass of the chapter meanwhile answers false at
once and asks nothing, as a second one in the same tab does. A browser with no
Web Locks (one that has Cache Storage but is older than them: both need a secure
context) runs two tabs' passes side by side, and for it the marker is read again
before anything goes: a chapter another tab's pass finished meanwhile keeps what
its marker stands for. That narrows the race to one read without closing it: a
drop that reads no marker just after the other tab put its copies, and before it
put its marker, takes those copies, and that tab then marks a chapter that opens
the fallback offline. Read again once a refusal's pages have gone, a marker
another tab wrote meanwhile goes too, with its copies: it would name pages no
longer there, which a kept chapter never asks for again, and the next pass keeps
the chapter whole. An entry that already has a marker is the other way round: at
the same version it keeps its pages, but **its OCR text and the reader's page
and data are fetched again on every pass**, before the version check: the pages
keep their version, while what the reader is given changes with a release
(migration 83 turned `ocr: { japanese }` into `ocr: { pack }`) and OCR reads a
chapter after it is kept. The marker is read again after that refresh: a drop
may have let the chapter go while its copies were asked for (a keep pass letting
go what is behind it or over the budget, REMOVE CACHE, the hide sweep: none
takes the lock, so on any browser a drop can land mid-pass), and what the
refresh put after the drop would be copies with no marker. Then those copies go
and the chapter is kept as a first keep, whole. Kept at an older version, it
reads its marker once more before its new one goes in: gone, a drop landed
during its pages and took the copies with it, and a new marker would list a
chapter with no copy, so it is not marked, and its new pages wait unmarked for
the next pass. And no reader copy is left without a marker: a pass that fails
after asking for its copies (storage full at the data or the marker) reads the
marker once more and takes them off unless one stands, a kept chapter let go
during its refresh whose refresh then fails included. One whose marker stands
keeps them (a kept chapter's, refreshed or not), and so does a pass that fails
before it asks for them (an OCR text whose body breaks off, storage full at the
text, a manifest that is not JSON, a first keep's page that cannot be put): any
copy held then is a kept chapter's, or another tab's. A copy is replaced only by
this chapter's own reader (`readerCopy` in `src/lib/cache/buckets/base.ts`), so
a failed pass never costs the device what it had: the page must be `ok` and not
redirected (`fetch` follows a sign-in, or the load sending a folded book or a
shadowed chapter on, to another page's 200), and `__data.json`, for which
SvelteKit answers a redirect as a 200 `{ type: 'redirect' }` that is not
followed and a load's error as a 200 whose node says `{ type: 'error' }`, must
be `{ type: 'data' }` with no error node. Nor is either kept when the page was
rendered while reveal is on: the hook marks it `no-store` then, and only the
page can tell, since SvelteKit marks every `__data.json` `private, no-store`
itself. **That one check passes every reader copy the device keeps**: a
chapter's, a novel's (`cacheBook`) and an episode's (`cacheEpisode`). Signed
out, the manifest asked first answers 401 and the pass stops before either.
Every API answer (a chapter's manifest, page images and text; an episode's file,
its subtitles and the answer naming them) is kept only `ok` and not redirected
(`apiCopy`): `/api/` answers a 401 signed out, never a redirect.

**Where an entry's copies sit is one list** (`idsInPath`,
`src/lib/cache/policy.ts`): the reader's drop (`dropEntry`), the player's
(`dropEpisode`), the budget's and the hide sweep (`src/lib/cache/sweep.ts`)
all read it, so none can leave a copy another one knows. A drop of many
entries (the reader's keep pass, REMOVE CACHE, a book's new version) reads
the entries bucket once, its keys and each marker, and deletes the batch in
one pass over those keys (`dropAll`), leaving what letting each go in turn
would. The keep pass reads it twice, before its keeps and after them, so the
budget weighs what the pass just kept.

**A copy kept before a release is brought up to date once per build.** A
keep pass runs only for the series open in the reader (`keepAhead`), or for
the chapters the series screen is asked to keep (`cacheMany`), so a chapter
kept from another series would keep its old reader data until that series is
read, or kept again, online. Migration 83 is the case in point: it turned the
reader's `ocr: { japanese }` into `ocr: { pack }`, and a copy of the old shape
opens offline with no blocks and no LOOK UP.

So the layout's sweep (`sweep`, `src/lib/cache/sweep.ts`), after it has let go
of what was hidden since, runs `refreshOldReaders` (`src/lib/cache/device.ts`)
once per build:

1. it reads every kept `/read/<id>` and `__data.json` off the entries bucket,
   with no request, and finds the ones of the old shape (`oldReader`,
   `buckets/entries.ts`);
2. it asks the workstation for those only, three at a time, through the same
   `readerCopy` a keep pass uses;
3. a copy the workstation answered but would not give again (the chapter
   deleted, its load now redirecting) is **let go: its reader page and data
   only**, never its pages or its marker. The chapter opens online, and the
   next keep pass writes both again. Until then its ↓ mark stays and it does
   not open offline: a kept chapter that does not open is honest, where one
   that opens with no blocks is the bug.

A `localStorage` mark (`tsundoku.reader-copies`) holds the build, and is set
only when nothing old is left. A pass cut short leaves no mark, and the next
sweep runs it again. That covers the device going offline, the workstation
not answering or answering a 5xx, or the page closing. With reveal on the pass
does not run: nothing rendered then is kept. Hidden series never come into it,
because the hide sweep has let them go first, and the pass runs only once the
workstation answered that.

The series screen needs no such pass. SvelteKit sends every `__data.json`
`no-store`, and the service worker has never stored one (`storable`), so the
screens bucket holds documents only. A kept document runs its own build's
scripts ("A screen kept under an older build"), which read the data written
into it in the shape they were built for.

The offline state (`src/lib/offline.svelte.ts`) reads the markers. From them
come the library's CACHED shelf and dimmed uncached tiles, CONTINUE's "N OF M
CACHED", the series screen's `↓` column and "↓ N CACHED" on FILE, and the
reader's "↓ CACHED" on the next chapter.

## Novels are kept whole

A novel's EPUB is the unit, not its chapters ([`TEXT-READER.md`](TEXT-READER.md)).
The reader downloads the whole book in the background on first open (it reads the first chapter file by file meanwhile, doc/TEXT-READER.md, "Opening"), and `cacheBook` puts that
same download in `tsundoku-entries`, with the open entry's reader page and data
and a marker for every entry. Each marker names its book (the EPUB's URL), and
the book's size goes on the first, so **a book is let go whole**: dropping any
entry of it (delete after read, REMOVE CACHE, the 2 GB budget) takes its EPUB
and every entry's marker with it, and the budget weighs and lets go a book as
one item. A novel grouped from several EPUBs is several books, one per file.
**A newer version of a book replaces the older one** when it is kept: the old
EPUB, and the markers that named it. A marker kept before markers named their
book (`pages: 0`, no book, and not a chapter's) can't tell which of its
series' EPUBs it was, so dropping it lets go every EPUB of its series and
every book marker of it; the reader keeps the book again on its next open
online. A chapter with no pages is never one: one kept since markers say so
carries `chapter: true`, and one kept before (the same shape, with no field)
has its manifest kept beside it, which only a chapter's keep ever puts, while
a book never had one. Both are read off the bucket with no request and no
rewrite (`bookOf`, `src/lib/cache/device.ts`), so a chapter with no pages is
let go alone, and an old book's marker dropped beside one leaves it. A build
from before the field, still running in a tab open across the update, reads
the new marker as it always did. The service worker answers
`/api/series/<id>/epub?v=…` from the cache first, but never writes it: only
the reader does, and it doesn't while a series is hidden, during reveal or in
incognito.

## Anime's episodes are a bucket of their own

A downloaded episode is kept in `tsundoku-episodes`, with its own **3 GB**
beside the chapters' 2 GB, so anime never pushes chapters out
([`ANIME.md`](ANIME.md), "Offline"). While an episode plays, the next one
downloaded on the workstation is kept, and this series' watched ones are let
go; ↓ CACHE in SELECT keeps more. The file streams into the cache, never into
memory, and the service worker slices it for the player's Range requests.
Never for a hidden series, while reveal is on, or incognito.

**A kept episode is fetched again when its file changes.** The file's answer
carries an `etag` from its size and time (and `last-modified`), kept on the
episode's marker; each pass asks one byte of the workstation's file
(`Range: bytes=0-0`) and keeps it again when the `etag` differs. Since the
service worker answers the file's own address from the kept copy, the device
asks it under a query (`?fresh=1`) the copy is never kept under. **An episode
is weighed by what was stored**, counted as it streams in, so an answer
without `content-length` still counts against the 3 GB.

**An episode kept before markers carried a version is not fetched again for
it.** Its marker has no version, and its size is the file answer's
`content-length` as it was then. When the one-byte probe's whole size (the
total of its `content-range`) equals that size, the episode is kept as it is:
the probe's `etag` is written on its marker, its time and size unchanged, and
every later pass compares versions (`adoptable`,
`src/lib/cache/buckets/episodes.ts`). The version is written only on a marker
still there, with no version yet, when the probe answers, and only while the
episode's file is kept: its marker is read again right before the write, so a
drop landing meanwhile (REMOVE CACHE, a keep pass's, the hide sweep) stands,
and one with no file is fetched again whole. One kept with no size (0, an answer that
came through a proxy with no length) is fetched again once. The one case this
cannot tell: a file downloaded again on the workstation at the very same size
before this update keeps its old copy until it is let go.

## The service worker

`src/service-worker.ts` answers from four caches, the last three named by
their modules (above, "One module per bucket"):

| Cache                    | What                                                                                           | How                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `tsundoku-shell-<build>` | this build's scripts, styles, fonts, statics                                                   | cache first; an old build's shell stays while a kept screen names it (below; the web edition: while an open tab runs it, c1138) |
| `tsundoku-entries`       | cached chapters and novels                                                                     | page images and an EPUB **cache first**; manifests, text and the reader's page network first, the cache when offline            |
| `tsundoku-episodes`      | an anime's kept episodes                                                                       | the file cache first, sliced for its ranges; its subtitles and answer network first                                             |
| `tsundoku-screens`       | the last copy of each screen's document (`__data.json` is `no-store`, so its data is not kept) | network first, kept by `storable` (`buckets/screens.ts`); used only when the network fails                                      |

Offline, a screen never seen falls back to the library's last copy where
that copy can run: one level down (`/search`, `/settings`). Its files are
named relative to the page (`./_app/…`), so under `/series/<id>` they would be
`/series/_app/…`, which nothing serves, and the answer there is `503 offline`.
Writes (POSTs) always go to the network. The reader reads `?p` from the URL
itself, because a cached reader page was rendered for whatever page it was
cached at.

**Nothing rendered while reveal is on is kept.** The server marks those
responses `cache-control: no-store` (`src/hooks.server.ts`), and the service
worker never stores a `no-store` response. So the offline library can't show a
hidden title, even when reveal was on the last time the library loaded.

### A screen kept under an older build

A kept screen, and a chapter's reader page in `tsundoku-entries`, are HTML
naming the files of the build that drew them: its stylesheets and SvelteKit's
`start` and `app` entries, which the page's inline boot imports (the rest of
the build is named in the page's `<link rel="modulepreload">` tags, which
`src/hooks.server.ts` moves out of the `Link` header, and in those entries'
own imports). After an update the server no longer has them. Served then,
such a copy draws, its scripts 404, and SvelteKit's client stands on its bare
`500 | Internal Error`: seen after 2026.12.14, when a navigation's request
failed and the worker answered with a screen kept by the build before
(c1386). So (`src/lib/cache/kept-shells.ts`):

- **Which build a copy needs is read from the copy**, not stamped on it: a
  stamp would miss every copy already on a device. The names are
  content-hashed, so any cache holding them runs the page, whatever build
  wrote it. Every file the page names is asked for, its modulepreload tags
  too, not only the entries: a shell is filled a hundred files at a time
  (`precache`), and an install cut part-way leaves the batches it added in
  a shell the worker still asks, so a shell may hold a page's entries and
  not a chunk they import. Answered then, the page would draw and stand on
  the bare 500 once that import failed. The boot's imports are read only in
  the double quotes SvelteKit writes: the screen's data in the boot escapes
  a double quote but not a single one, so a title or a description saying
  `import('./_app/immutable/…')` names no file, and its screen is not refused
  offline for it.
- **A copy is answered only when its files are at hand.** When the network
  fails, each kept document in the caches the request falls back to, then the
  library's copy, is checked in turn: one whose files are in no shell is
  passed over, and with none left the answer is `503 offline`. A screen's
  data (`__data.json`) and a chapter's pages name no file and are answered as
  before.
- **An update keeps an old shell while a kept document names it.** The
  self-hosted worker's `activate` reads every document in `tsundoku-screens`
  and every reader page in `tsundoku-entries`, keeps each older
  `tsundoku-shell-<build>` holding a file one of them needs, and deletes the
  rest. A file is taken from the new build's shell where it has it, so a
  file two builds share holds no old shell back. Files under
  `/_app/immutable/` are answered from whichever cache has them, then the
  network, so an old screen runs offline with its own old scripts, and a tab
  left open across the update can still load a route it had not opened.
- **A screen that can never run again is deleted** from `tsundoku-screens`
  (its files are in no shell: the copies kept before this fix, whose shells
  that worker had already deleted), so the library's CONTINUE row offers no
  band to it. A reader page is the device cache's: it stays, and the cache's
  own pass replaces it the next time the chapter opens online.
- **When an old shell goes.** At the next `activate` after no kept document
  names it: an old screen is replaced the next time it is seen online, and a
  reader page the next time its chapter opens, so a shell lasts until then,
  for a chapter kept and never opened again until it is hidden or
  un-cached. There is no count or age bound: one build's shell is about
  16 MB (1,335 files in `build/client/_app`), and the alternative, an old copy
  treated as missing, would open no kept chapter offline after an update
  until it was read online again.
- **One line in the worker's console** says, at each update, which shells
  were kept, how many dropped, how many kept documents were read and how many
  could not run, and how long it took; another, for each navigation whose
  fetch failed, what was answered (doc/SERVING.md, "A deploy reaches the
  tablet", says where to read them). An `activate` whose check fails keeps
  every old shell, and says so.

A copy kept under an older build that runs is the old client against the new
server once the network is back: its next navigation reads the new build's
data. The deploy check (doc/SERVING.md) asks once when such a page mounts
online, so the first tap after the network is back loads the next screen
whole from the new build; started offline, it asks at its five-minute poll or
when the app comes back to the front. A page that cannot load its own scripts
reloads once, from the network (`src/app.html`).

## Hiding takes it off the device

"Never cached" covers what is written after a series is hidden, not what was
kept before. The service worker serves page images and a novel's EPUB cache
first, and the last copy of a screen whenever the workstation can't be
reached, so a series hidden after it was read would still open from the
tablet, offline, with reveal off.

So the device sweeps (`src/lib/cache/sweep.ts`). It reads the series and
entry ids off every key in `tsundoku-entries`, `tsundoku-episodes` and
`tsundoku-screens` (markers, pages, manifests, text, reader pages, EPUBs,
episode files and subtitles, `/series/<id>` copies) and posts them to
`/api/cache/gone`, which answers those a viewer **without reveal** can't see:
hidden directly or by the root, or deleted (`src/lib/server/device-cache.ts`).
Reveal is ignored on purpose, since the cache never holds a hidden series
whatever the mode, and hidden and deleted get the same answer, so the device
learns nothing a 404 wouldn't tell it. Everything of what it names goes, a
half-kept entry with no marker included, and so does the whole
`tsundoku-screens` bucket: the library, CONTINUE, HISTORY and search copies
name series too, and nothing in a copy says which. Those are only the offline
fallback; the next screen opened online is kept again.

The root layout runs it on opening, on coming back online, and after every
screen change or reload of a screen's data, debounced to one ask per burst.
Every HIDE ends in one of those (the series screen's sends the library, a
SELECT's reloads its data), and so does opening the app on a device after the
series was hidden from another one. Offline, nothing is asked and nothing
goes: nothing can have been hidden from there. `tests/cache-sweep.spec.ts`
and `tests/device-cache-db.spec.ts` hold the rules; `tests/offline-flow.e2e.ts`
caches two chapters, hides the series and sees them go, on a preview of its
own.

## Reading offline doesn't lose stats

Reading progress is the reading kind of the device's outbox ("Writes that
wait", below), which owns the store, the sender, its lock, the timer and what
each answer means. What is reading's own:

Every progress event is kept on the device, with the time it happened,
**before it is sent**, on every edition, and let go once the workstation has
it. It is written first to `localStorage` (`tsundoku.pending`, **the
doorstep**), synchronously, and the outbox takes what waits there into its
store at its next pass ("The doorstep", below). A workstation that stalls
mid-answer (asleep, a tunnel that dropped the connection without closing it)
costs nothing: the send gives up after `ANSWER_MS` (20 s, `send`'s limit) and
the event stays, and a page closed meanwhile leaves it kept, not lost. On a
computer the reader's close on the way out is a beacon, which outlives the
page, and is kept only when the beacon can't go.

The image reader, the text reader and the player send through one function,
`sendProgress`, which builds the event and adds its moment and its id. Only
**the page itself going** (`pagehide`, or a navigation that unloads it) goes by
the beacon; a close on a move inside the app is posted and kept like any other
event until the workstation has it.

**Each event carries an id made on the device** (`eventId`, 32 hex digits,
from `crypto.getRandomValues`, since `crypto.randomUUID` is missing on plain
http), and the workstation records an id it already has once
(doc/READING-LOG.md). That is what makes a resend safe where the outbox's lock
is missing (a plain-http address, a phone reading a computer's app) and when a
tab of an older build, still open through an update, sends from the doorstep
by its own lock. The doorstep is the one place such a tab still reaches: the
outbox's store is closed to it (below). A repeat answers `saved` like any other, so the device lets go
of it, with `repeat` so the outbox doesn't refresh the screen for it. Only an
event the workstation took that it didn't have refreshes the screen
(`flushPending`'s count).

An event is dropped only when the workstation refuses that event for good, a
4xx about it (an entry since removed, a series hidden again); everything else
keeps it and the ones behind it for the next try, since the first pass after a
reconnection often meets a workstation still starting
(`tests/pending-queue.spec.ts`). A 2xx that is not JSON is a page served in
the answer's place (a request that missed the service worker), and keeps it
too. `/api/reading` logs it at its own time (clamped to the last 30 days,
never in the future), so history puts it on the day it was read. Replayed
events **never move progress backwards**: position and last-opened only
advance in time, so an old event arriving late can't undo something read
since.

## Writes that wait

**Every write that can't reach the workstation waits on the device's one
outbox** (`src/lib/cache/outbox.ts`), survives the app being closed, and is
sent at the next connection with no further press. It carries **reading
progress** (`src/lib/cache/pending.ts`, above), **highlights**
(`src/lib/cache/pending-highlights.ts`, below) and, on the self-hosted app,
**saves**: a rating, FAV, a chosen cover, a shelf, HIDE, a list's STATUS and
a setting kept on the workstation (`src/lib/cache/pending-saves.ts`, "Saves
on it", below). Each kind adds only
what is its own; everything below is the outbox's, for every kind alike.

**Offline here is what the top of this page says: the workstation can't be
reached.** The device may still report that it's online (the workstation
asleep, the tunnel down), so a write also waits when its request comes back
with no answer at all, not only when the device says offline. An answer of any
status is the workstation speaking, and keeps its own band. **No answer in
time is no answer**: every request the outbox and the screens that feed it
make goes through `send` (`src/lib/net/send.ts`, [`WAITING.md`](WAITING.md),
"Not answering"), which gives up after `ANSWER_MS` (20 s), so a workstation
that took the connection and stopped leaves the write waiting on the device
rather than pressed for good, and cannot hold the outbox's one sender. The
one exception is a save form posted by `use:enhance`, whose POST is
SvelteKit's own fetch: it takes the same `ANSWER_MS` through enhance's
controller ("Saves on it", below). One given up may have landed after all;
sent again it is the same one write (below).

### An item, and the store

An item names its own **key**, **kind** (`reading`, `highlight`, `save`), **address**
and **body**, as the online write would have sent it, the moment it was made
(`at`), and its tries. **One item per key**: two presses of one page are one
item, a reading event is `reading:<its id>`. The store is this browser's
IndexedDB (`tsundoku.highlights-queue`, store `items`). It keeps the name it
had when only highlights waited in it, so a device updated with highlights
waiting finds them where they were, and an item kept before items had kinds is
a highlight.

**An older build can't open it.** The outbox opens the database at version 2;
every build from before it opened version 1 and read every item as a
highlight, so it would post a reading event or a save in a highlight's shape,
have it refused, and wipe it. Once a new build has opened the outbox, an old
build's `open(…, 1)` fails (`VersionError`). Its scripts still run on the
device (a tab left open through an update, a screen or reader kept under an
older build: "A screen kept under an older build", above), but they can't list
or send anything there and never see a reading event or a save. A highlight
pressed in such a tab can't be kept on the device, and it says so, as for any
store that won't open. The upgrade keeps the store and every highlight
waiting in it; an old tab's connection holds the upgrade only until its
transaction ends. `tests/highlights-queue-flow.e2e.ts` pins all three: an
older build's `open(…, 1)` refused with `VersionError` once this build has
opened it, the database read at version 2 (from `indexedDB.databases()`,
which opens nothing, so the reading cannot upgrade it itself), and a
highlight an older build left at version 1 still in the store after that
upgrade, then sent.

**Each kind lists only its own.** The readers and `/highlights` draw what
`waitingHighlights` lists, and a reading event waiting beside a highlight is
no waiting page.

### What an answer means

One classifier, `arrival`, for every kind:

| Answer                              | Means     | The item, and the ones behind it                                                        |
| ----------------------------------- | --------- | --------------------------------------------------------------------------------------- |
| 2xx                                 | `sent`    | removed; the rest go on                                                                 |
| no answer, none in time, a redirect | `stop`    | kept; on a computer the pass ends and everything waits for the next one                 |
| 401, 403, 408, 429                  | `stop`    | kept, as above: signed out, incognito on now, a proxy's limit, slow down                |
| 5xx                                 | `stop`    | kept, as above: the workstation isn't ready                                             |
| 502, for a highlight                | `later`   | waits five minutes, the rest go on; told after three tries (its source failed)          |
| 404, 410                            | `refused` | gone (the series or chapter deleted, or hidden since): told or dropped, by kind (below) |
| any other 4xx                       | `refused` | refused for good: told or dropped, by kind (below)                                      |

408 and 429 say something of this moment and nothing of the item. Before the
outbox a highlight read them as refused, so a proxy's 429 lost a quote's
words; now they wait like a 503. A redirect is a page answering for the
address (the sign-in, a captive portal), not the workstation answering for the
write. A kind may read a 2xx closer: reading takes only one that is JSON
(above). A refused reading event is dropped, untold, since nothing on screen
waits for it; a refused save is told on its band and kept, marked refused,
until the band's OK forgets it ("Saves on it", below); a refused highlight is
kept, stripped, until the reader has been told. Each is told (the event never
is) and never sent again once the device has recorded the refusal (the event
taken off, the save or the highlight marked refused); one the device will not
record as refused (storage full) waits as it was and is sent again at the next
pass, untold (HIGHLIGHTS.md, "A quote waits on the device"; a save's band
reads the device, which still holds it waiting).

### One sender, and when it tries

**One pass sends everything, oldest first by when each write was made, every
kind in one list** (`flushOutbox`; `flushPending` and `flushHighlights` are its
two old names, kept). It runs one at a time in a tab by a flag, and across the
tabs of the app by a lock (`navigator.locks`, named as the database) where the
browser has one. A plain-http address (a phone reading a computer's app) has
no lock, since it needs a secure context; there the workstation's own repeat
rules hold (one highlight per page, one reading per id), and the lock spares
the traffic, and decides one thing more: a quote's POST carries its press's id
only where the lock is (below, "It sends once"). A write being sent by its own
press right now is left to it.

**When it tries**, with no press: when the app opens and whenever the device's
connection comes back (`+layout.svelte`, one flush for every kind), every 15
seconds while anything waits (`RETRY_MS`), and on coming back to the app. The
timer and the return-to-app listener exist only while something waits, and end
with the outbox; a computer that says it's offline is asked nothing. A flush
asked for during a pass (a press, the connection back) gets one more pass after
it; the timer coming due during a pass doesn't, since the pass starts it again
as it ends, so a silent workstation is asked once per pass, not twice.

**Where the server is in the browser** (a tab, THIS PHONE: "Two questions"), a
pass runs with the network off too, and a `stop` stops only its own item: one
item the server fails on says nothing of the rest. A highlight's page still
waits for the network, since it may have to come from its source.

### Every tab hears it

The outbox is the device's, so a write made in one tab is often sent by
another. A pass tells the other tabs of the app over a `BroadcastChannel`
named as the database: each sent or refused item by its key (and a
highlight's entry), with what the other tabs may draw of the workstation's
answer. Only a pass's sends and refusals cross: a newer press's take-back,
PUT BACK, a new item and a read of what waits tell no tab anything. So a tab
reads the screen again, and lets its own waiting bands go, only when a pass
names the key, its own or another tab's (`#changed` in `saves.svelte.ts`),
or, for a band, when a newer press of the field is made in this tab; never
because a read finds the key missing. The dashed mark and a band rebuilt
from what waits follow every read, since they are what waits ("Saves on
it", "The screen"). Another tab's take-back, made while its newer POST is
out, empties the key for a moment, and a read this tab makes then for a
reason of its own (a press, its open) would otherwise take it for a send
and read the screen again, loading it whole when the workstation answers no
read. A
browser with no `BroadcastChannel` re-reads what waits at each of its own
passes instead, which its timer runs every 15 seconds while its write waits;
it cannot tell which keys another tab sent, so at its pass's end any key
that left is read as gone, as before, and the race above stays on such a
browser.

### The doorstep

Reading's events are written first to `localStorage` (`tsundoku.pending`),
because a page going away (`pagehide`) can write nothing else in time: an
IndexedDB write started there is not promised to finish, and `localStorage` is
written before the call returns. At each pass, under the lock and before it
lists the store, the outbox takes what is on the doorstep in: read, put, then
remove. An event put twice (a pass cut off between its put and its remove) is
the one item, by its key. So every event goes in by the doorstep and none is
ever only in memory, and one sent and answered at once never reaches the store
at all. A device updated with events already on the doorstep loses none: the
first pass takes them in. Where the store can't be opened (storage refused),
the events are sent from the doorstep itself, as they were before the outbox,
and are never lost to it.

The doorstep holds what no pass has taken in yet, up to 2000 events. At that
bound a new event is not kept, except a FINISH, which takes the place of the
newest event that isn't one. The store itself sets no count: it is bounded by
the browser's storage, and a put it refuses leaves the event on the doorstep.

### What never waits

A hidden series, reveal on and incognito queue nothing: the outbox is
something left on the tablet, and those leave nothing (`mayQueue`, which the
device cache's keep asks too). No item holds a series' title, only ids and a
label such as `P. 5`, because a 404 can't say whether a series is gone or
hidden since. A press of theirs that got no answer is not stored and never
sent; the EDIT sheet's STATUS and a SETTINGS row say so beside the control,
NOT SAVED · THE WORKSTATION DID NOT ANSWER, and so does the series screen's
LISTS line for the season of the STATUS tapped, offline too, where that line
offers OPEN ↗ instead of EDIT (`saves.lost`; [`WAITING.md`](WAITING.md),
"Writes that fail").

It sends once by two things together: one item per key on the device, and the
workstation answering the same write asked again with the one it already made
(a resend after a reload, a tab that died between the POST and the removal,
two tabs without a lock). So **a new kind needs an endpoint that answers a
repeat with what it already made**, or sets a value rather than adding one.

The answer also says whether that write made it (`made`), and an item taken
back while its POST was out has what that POST made set aside (below). A
quote's repeat is told `made: true` when its body carries the press's id and
the row is that press's, so a quote taken back during the repeat of a POST
whose answer was lost is set aside too. That holds with one sender only: the
pass reads an item gone as taken back, and two tabs without a lock can both
send one item, the second answer read finding it landed by the other tab.
Told `made: true`, that tab would DELETE the highlight just kept. So the pass
sends the id only where the browser has the lock (`postBody` in
`pending-highlights.ts`); on a plain-http address the repeat is told
`made: false`, as before the id, and a quote taken back during the repeat of a
POST whose answer was lost keeps its row. One narrower case stays there,
older than the id: two tabs without a lock sending one item, the inserting
POST's answer (`made: true`) read after the other tab landed the item, still
DELETEs what it made.

So these never wait, on purpose, and keep their failure offline:

- **UNHIDE**, anywhere (the series screen, EndPage, the bulk bar): the series
  is hidden until it answers, and a hidden series leaves nothing. The bulk
  bar's UNHIDE nobody answered, the plain cell and a Work's `?/showAll`
  alike, says so over the bar, **NOT SHOWN · THE WORKSTATION DID NOT ANSWER
  · TRY AGAIN**, with SELECT still on, rather than letting its host `update`
  into SvelteKit's error page; so does the bar's RATE, FAV or plain HIDE
  that could not wait (reveal, incognito), with `lostWords`' **NOT SAVED ·
  THE WORKSTATION DID NOT ANSWER** (`waitThenSubmit` in
  `src/routes/search/SelectionBar.svelte`, for the library and `/search`
  alike). The next press clears the line, so its own answer is the one
  read.
- **+ NEW SHELF**, at each of its doors (the series screen's EDIT sheet,
  opened from its band or its own + NEW SHELF; the library's sheet; the
  library's NEW SHELF sheet and BROWSE's ADDED band, `?/newShelf` and
  `?/newShelfAdded`): it creates a shelf, and sent twice, or made offline on
  two devices, it would make two (`createsShelf`). It keeps its failure as it
  always did.
- **What depends on what the workstation holds at the time**: SETTINGS' CLEAR
  of the series that differ (the list is the workstation's), and START FROM
  another device (it copies what that device holds when it arrives).
- **Secrets and asks**: a sign-in, a token, the TMDB key, NEW CODE, TRY AGAIN:
  each is a question for the workstation or a catalogue, not a value to set.

### Highlights on it

A highlight that can't be kept waits on the outbox: a page's
(`/api/highlights/pages`) or a passage's (`/api/highlights/quotes`), each
under its own key (`keepKey`, `quoteKey`). A quote's item holds the book's words, so a hidden series' reader and reveal never
queue one, and a refused one is stripped to its key and label. Each reader tells
only its own: a quote refused is the text reader's to say, a page's the image
reader's, by the `quote:` key prefix.

**What the other tabs hear of a highlight:** a sent page goes with the
workstation's answer and a sent passage with none.
A page's answer is the kept row (`{ highlight }`), the same in every tab, so the
tab that pressed it draws it kept, ✓ HIGHLIGHTED and its tick, without a reload,
though another tab sent it. Every tab hears it, whatever chapter it reads, and
an image reader draws it only into a chapter it holds: the one it shows, one it
has shown or whose list it has written since it loaded, or one whose list it has
read for the strip, above or below the one shown. One reader serves every
chapter it moves to. A list it holds stands over that chapter's next load only
when that load is the device's kept copy (the workstation out of reach), which
may be older; a load from the workstation replaces it, with this reader's
changes since that load was asked made again on top. So a heard row written into
a chapter it holds no list of would stand, offline, as that chapter's whole list
and hide the rest. A chapter it does not hold takes its list from its own load,
the sent page included. The same holds for the
answer to its own press that lands after it has moved to another chapter, and
for a note, a DELETE or an UNDO that answers late (`changeKept` in
`ImageReader.svelte`). A passage's answer is written for the
press it settles in the sending tab (its `folded` names marks only that tab
drew), so the other tabs get none: a text reader there whose waiting quote
another tab sent keeps drawing it as waiting until reopened. Every tab that
hears a send re-reads what waits, so its KEEPING… ends.

An item can change while it waits (`reviseHighlight`, which names the fields it
changed in `revised`) and while its POST is out. So the sender reads the row again
just before the POST, and again after: what was revised during it, and a colour
chosen for a row that turned out to exist already, goes to the row the answer
named by PATCH, beside the endpoint (`/api/highlights/<id>`). An item taken back during
its POST has what that POST **made** set aside by DELETE, and only that: an answer
of a row already there leaves the row. A quote's POST carries its press's id
where the outbox has its lock, so when an earlier try of the same item made
the row and lost its answer, the repeat is answered with that row as **made**
too, and set aside the same way (doc/HIGHLIGHTS.md, "One per place"; without a
lock the id is left off, "It sends once" above); a page's POST carries none,
and its repeat is still an answer of a row already there. Taken back because a later press covers it
(a selection joining a waiting quote), and only once that press is kept, written
on the device or answered by the workstation, the item is **superseded** instead
(a press kept nowhere leaves it waiting): the
workstation folds what that POST made into the covering row and keeps its id, so
no DELETE is sent. That record is the tab's own (`supersedeHighlight`) and
only the page running `landed` reads it: a reload ends that page, so no DELETE is
sent and the row is left for the join to fold; a second tab sending the queue
cannot see it, and there the DELETE goes. A join that itself waits carries the
quotes it covered on its own item (`covers`), so a refusal of that join puts them
back with their notes; `takeBackHighlight` hands the removed item back, so UNDO
restores all of that rather than a body rebuilt from the page. Each item
is told the moment it lands.

A highlight's own answers: a 502 waits five minutes between tries, so its
three tries aren't spent in the first minute by the timer, and is then told; a
refused one is told at the next image reader opened (or in the one open, when
a pass refuses it), until it dismisses it. A refused page pressed again is a
fresh item, and kept online it is forgotten; one still waiting is left exactly
as it is.

### Saves on it

**A save that got no answer waits on the device**, on the self-hosted app
only. In a tab and on THIS PHONE the server is the browser itself, so it is
never out of reach: a failure there is the server speaking, and keeps its
NOT SAVED band ([`WAITING.md`](WAITING.md), "Writes that fail").

| Save                                          | Where                                                                                                   | Action                                                    | Key                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------- |
| the rating                                    | the series screen, the library tile, the library's sheet, the readers (the end page, the READING sheet) | `?/rate`, `/?/rate`                                       | `rating:<series>`                                           |
| FAV                                           | the series screen, the library tile, the library's sheet, the readers (the end page, the top bar)       | `?/favourite`, `/?/favourite`                             | `fav:<series>`                                              |
| a book's rating, its FAV                      | a series of books: the book's sheet, the readers (the end page, the READING sheet, the top bar)         | `?/bookRate`, `?/bookFavourite`                           | `book-rating:<series>:<entry>`, `book-fav:<series>:<entry>` |
| a Work's RATING and FAV                       | the Work screen (`work/[id]`), with the Work's moment of making                                         | `/work/<id>?/rate`, `/work/<id>?/favourite`               | `work-rating:<work>`, `work-fav:<work>`                     |
| a TAG and its ✕                               | the series screen's EDIT sheet, a book's TAGS sheet                                                     | `?/tag`, `?/untag`, `?/bookTag`, `?/bookUntag`            | `tag:<series>:<tag>`, `book-tag:<series>:<entry>:<tag>`     |
| a chosen cover (and its UNDO)                 | the series screen's pages, the reader's page menu                                                       | `/api/covers`                                             | `cover:book\|series\|both:<entry>`                          |
| + SHELF, a chip of a shelf that exists        | the series screen's band after an ADD, the library's sheet                                              | `?/shelf`, `/?/shelf`                                     | `shelf:<series>:<shelf>`                                    |
| a SHELVES row                                 | the series screen's EDIT sheet                                                                          | `?/shelf`                                                 | `shelf:<series>:<shelf>`                                    |
| + SHELF over a selection                      | the bulk bar                                                                                            | `/?/shelf`, one item per series                           | `shelf:<series>:<shelf>`                                    |
| a list's STATUS                               | the series screen's TRACKING sheet, one season at a time                                                | `?/tracking`                                              | `tracking:<series>:<season\|all>`                           |
| a setting kept on the workstation             | SETTINGS: an ALL DEVICES or DEFAULT row, RESET (SECTION)                                                | `/settings?/set`, one item per value                      | `setting:<id>`                                              |
| another device's setting                      | SETTINGS with that device shown                                                                         | `/settings?/device`                                       | `setting:<device>:<key>`                                    |
| HIDE                                          | the series screen (a series in no Work), the library's sheet                                            | `?/hide`, `/?/hide`                                       | `hide:<series>`                                             |
| HIDE ALL n and TAKE OUT on a Work's part      | the series screen's HIDE sheet                                                                          | `?/hideWork`, `?/hidePart`                                | `hide:<series>`                                             |
| HIDE ALL and TAKE OUT over a selection        | the bulk bar's HIDE sheet                                                                               | `/?/hideAll`, `/?/hideParts`, one item per series         | `hide:<series>`                                             |
| RATE, FAV and the plain HIDE over a selection | the bulk bar (`?/bulk`)                                                                                 | `/?/rate`, `/?/favourite`, `/?/hide`, one item per series | `rating:<series>`, `fav:<series>`, `hide:<series>`          |
| REMEMBER on DIRECTION or LAYOUT               | the readers' READING sheet                                                                              | `?/direction`                                             | `direction:<series>`                                        |
| REMEMBER on a book's DIRECTION                | the text reader's READING sheet                                                                         | `/read/<entry>?/textDirection`                            | `text-direction:<series>`                                   |

Each item is the request the online save posts, kept as it was posted: a form
action's fields, or a cover's JSON to `/api/covers`. Every one of those **sets
a value** rather than adding one, so a save sent twice (a pass cut off after
the workstation took it) stores the same thing. A press over a selection is
split into one item per series only when nobody answered; split, its sends end
where the one press ends, and sent twice they end there too:
`tests/saves-bulk-db.spec.ts` pins that for HIDE ALL and TAKE OUT over two
parts of a Work, over a part of a Work of three (whose second take-out ends
it), and beside a series in no Work; and for the bulk bar's RATE, FAV and
plain HIDE (`?/bulk`), whose split posts the tile's own `/?/rate`,
`/?/favourite` and `/?/hide`, over two series in no Work and a Work's part.

- **What waits: no answer only.** Offline, `send`'s time limit, or a page
  answering for the address. One the workstation answered with a failure (an
  action's `fail()`, a 5xx) keeps its NOT SAVED band, RETRY and PUT BACK, as
  it always did. A form posted by `use:enhance` reads the same through
  `formSave` (`saves.svelte.ts`): its result with no status is no answer.
  Every enhanced form in the table settles through it, or `formSaves` for a
  press over several, before SvelteKit's `update`, which would put the error
  page up. SvelteKit's fetch has no time limit, so these give it `send`'s:
  they abort enhance's controller `ANSWER_MS` after the press (`answerLimit`),
  and a workstation that takes the POST and never answers leaves the save
  waiting rather than pressed for good. The abort's reason is a
  `TimeoutError` of its own, because `enhance` returns without calling back
  when its fetch fails with an `AbortError` (what a plain `abort()` gives):
  the save would be neither settled nor waiting, only silent. Given up with
  that reason, the result is an error with no status, no answer like a
  dropped connection. The limit starts on the self-hosted app only, where a
  save can wait, and not on an engine whose `AbortSignal` has no `reason`
  ([`WAITING.md`](WAITING.md), "One request: `send`"). **Not yet for a
  workstation that sends its headers and then stalls the body**: the abort
  then rejects enhance's read of the body, not its fetch, and Chromium
  (153, measured) rejects that read with an `AbortError` whatever the
  reason, so `enhance` drops it and the press is given up with nothing
  waiting and nothing told. Only the door's own callback knows what to
  queue, and it is never called; the fix moves what each door queues into
  its submit function (a card of its own). The answer can then
  come up to 20 s after the press, with the reader gone elsewhere by a link
  or the selection changed. The save still waits, and the device's part of
  the answer (a HIDE forgetting what the device keeps of the series,
  unnaming it on the library's bands, the phone letting go of what it kept)
  works on the series and the selection taken at the press: a link to a
  Work's next part reuses the series screen, and SELECT can be changed while
  the POST is out, so what is shown by then is another series. That part
  runs on any answer that went through, a success or a redirect alike: with
  reveal off the series screen's HIDE ALL n and TAKE OUT answer a redirect to
  the library (with its band), and the phone lets go of the part pressed on
  it as on a success, whatever screen is shown by then. The screen's own
  effects (leaving for the library or following that redirect, reading the
  screen again, the error page) run only while the screen that pressed is
  still the one shown (`stillShown`). On another screen those effects would
  show only as the URL moving (a redirect followed) or as the error page
  (an error applied): SvelteKit's `enhance` only reads the page again on a
  success, and applies no failure of another page's action. So a late
  answer's screen effect is what the guard holds back, in each door and in
  the bulk bar (`SelectionBar`'s `if (waits && !shown()) return;`, before
  the library's or the search's `bulkAnswer`).
- **One item per field.** A later change replaces the one waiting, so FAV on
  then off sends one save, the last. The tap's own POST leaves at once; the
  item waiting for its field is held from any pass and taken back beside it,
  so the older value is never sent after the newer one. That take-back is
  never read as a send, in any door that saves a field (`saveRequest`,
  `formSave`, `formSaveOrUndo`, `formSaves`, `saveActions`): the screen
  stops drawing the older value at the press (`saves.replacing`), and a
  waiting value leaves the screen only when a pass names its key as sent or
  refused ("Every tab hears it"), never because a read of what waits finds
  it missing, since any read, this tab's or another's, can fall between a
  take-back and the newer value's put. Of two reads out at once only the
  newest begun is drawn, so an older one landing late never puts back a
  value a newer read saw go. An item that goes
  back to the value the workstation has is still sent: it stores what is
  already there. **A TAG is the one exception**: the screen holds the stored
  list for that very field, so it knows at the press that a tag it takes off
  is drawn only because its add waits (the stored list lacks it), or that a
  tag it adds back is stored and only its removal waits. That press takes
  the waiting item back and, if nobody answers, leaves nothing in its place
  (`formSaveOrUndo`): a tag added then taken off offline sends nothing. A
  rating or FAV has no such list on every screen, so it keeps the rule. A
  field is the key, not the control: the series screen's
  chip of a shelf in the band after an ADD and that shelf's row in the EDIT
  sheet are one `shelf:<series>:<shelf>`, so the row draws what the chip left
  waiting, dashed, and a tap on either replaces the other's item.
- **A press over several** (several series at once, or several values of
  SETTINGS) still posts once, as it always did. Only when it got no answer
  does it become **one item per key**, each the one-series or one-value
  request to the same action (`formSaves` and `saveActions` in
  `saves.svelte.ts`, `queueSaves` in `pending-saves.ts`). It waits whole or
  not at all: if one of them may not wait (a hidden series among them), or
  the device would not keep one, the ones already put are taken back and the
  press keeps its failure. An item never holds a repeated field: it is the
  shape every build that opens the store sends.
- **Never queued:** a hidden series, reveal and incognito (`mayQueue`); and
  **+ NEW SHELF**, which creates a shelf and would make two if sent twice, or
  one on each device that made it offline (`queueSave` refuses a `?/shelf`
  with a `name`, and anything posted to `?/newShelf` or `?/newShelfAdded`), so
  it keeps its failure. A door that is live offline only because its press
  waits asks `mayLeave` before it draws: with reveal or incognito on, LISTS'
  EDIT turns into OPEN ↗, the TRACKING sheet's STATUS is off, and SETTINGS'
  ALL DEVICES and DEFAULT rows dim, as before anything could wait. A press
  nobody answered that could not wait is not read again (that read would put
  the error page up): the stored value stays drawn.
- **The screen.** The value stays drawn dashed, Index's "not stored yet": it
  is still not stored (the one mark, `src/lib/styles/waiting.css`;
  [`WAITING.md`](WAITING.md), "One mark"). The library's tile and a series of
  books' tile in the books grid mark a waiting rating and FAV alike: the
  bars, or the FAV corner, a ghost ☆ where a FAV turned off has no badge. Its band, one per key, says it **WAITS ON THIS DEVICE ·
  SENT WHEN THE WORKSTATION ANSWERS**; RETRY sends now, and PUT BACK takes the
  item off the device before it puts the value back. What waits is read from
  the device (`saves.waiting`), so after a reload, and in every tab, the mark
  comes back and the band is rebuilt from the item: its words come from the
  key and the fields (`RATING 7 NOT SAVED`, `ON A SHELF · NOT SAVED`), never a
  title. Two things follow any read of what waits, named or not: the dashed
  mark, and a band rebuilt from an item with no band of this tab's (another
  tab's, or one from before a reload); they go once a read finds the key
  missing. Two wait for a pass to name the key as sent or refused, in this
  tab or another: the screen read again, and this tab's own waiting bands,
  which go after it, their control letting go of the value it held (the
  band's `done`). A pass naming a key this tab never drew reads the screen
  again too, since what another tab sent may be drawn here. A take-back, PUT
  BACK or a new item names nothing, so it never reads the screen. So a newer
  press of a field, from any door, lets go of this tab's waiting band for it
  itself, at the press (`saves.replacing`, which every save's way passes):
  the band goes and its control stops drawing the older value at once,
  whether the press is that control's own or another door's (the library
  sheet's over the tile, the book sheet's over the reader, the bulk bar's).
  If the newer press waits in its turn, its band is the one rebuilt from the
  newer item. A NOT SAVED band, answered with a failure, is not let go at
  another door's press (its own RETRY takes the same way and cannot be told
  from a newer one); its control's own press lets it go, as BOOK COVER and
  its UNDO do on the PAGES grid and in the image reader (the reader's UNDO,
  pressed while the choice was still out, once it is stored). The series
  screen's rating label
  reads **WAITING TO SEND** in place of NOT SAVED while its item waits, with
  its blocks still drawn inside the dashed outline: a waiting value is a
  value, as the dashed shelf chips draw theirs. The readers' READING sheet
  draws a REMEMBER that is not stored (waiting, or failed in this tab) in its
  SERIES DEFAULT note, the value it waits with under the dashed underline of
  the one mark's text tag; the text reader's DIRECTION row marks only that
  note, never PAGED ONLY. Pressed, REMEMBER goes, as it does once stored.
- **HIDE offline** takes the series off the device at once, as a HIDE that
  answered does ("Hiding takes it off the device"): `forget` drops its kept
  copies and every screen copy, a band about it no longer says its name, and
  the screen leaves for the library, as a hidden series' does with reveal
  off. A HIDE that waited and is answered 404 went: the series is hidden
  already (one the workstation took, whose answer was lost, sent again) or
  deleted, and there is nothing to tell. Every HIDE is keyed `hide:<series>`,
  HIDE ALL n and TAKE OUT too, so the rule holds for each: `?/hidePart` sent
  again after the workstation took it meets the 404 of a hidden series. The
  library's sheet and the bulk bar take the series off the same way: the
  sheet or the bar's sheet closes, and the library and the search draw the
  series no more (`notHiding`), nor the other parts of a Work a HIDE takes
  whole ([`LIBRARY.md`](LIBRARY.md), "The sheet and the bulk bar, with nobody
  answering"). Their kept copies go at once the same way: the sheet's HIDE
  and the bar's HIDE ALL forget every part of each Work the page draws
  (`partsKnown` over the press, read from the page's cards at the press,
  since `/?/hideAll` hides each Work it touches whole), TAKE OUT forgets the
  parts pressed alone, as it leaves the rest a Work, shown, and the bar's
  plain HIDE, sent only for a selection the bar knows in no Work, forgets the
  selection. Neither screen is read again then: with nobody answering, that
  read would put SvelteKit's error page up.
- **Refused** (404 or 410: the series deleted, or hidden since; any other
  4xx): a band says how many, with no title, and its OK forgets them. There
  is one band per kind of key, each in words true of what its keys name, and
  one rule decides a key's band for the count and the OK alike
  (`refusedBand`, `src/lib/saves.svelte.ts`), so each OK forgets only what
  its own band told: a series' save is told as **1 CHANGE NOT SAVED · THE
  SERIES IS GONE OR HIDDEN**, a Work's RATING or FAV, a book's and a setting
  on bands of their own (below). The screen is read
  again, so the value is the workstation's. The readers draw no band: a
  refusal of a save made in one is counted on the device and told by the band
  on the next screen out of the reader. A REMEMBER's two keys
  (`direction:`, `text-direction:`) are the series' own, told on the series'
  band: `?/direction` answers 404 for a series deleted or hidden since, and
  `?/textDirection` for its chapter deleted, or the series hidden or gone
  (two rarer answers make those words false: "Limits"). **The library's actions refuse a
  series gone, as the series screen's do**: `/?/rate`, `/?/favourite`,
  `/?/shelf`, `/?/hide`, `/?/hideAll`, `/?/hideParts` and the bar's `/?/bulk`
  leave out each series deleted since (and a merge's placeholder) and answer
  404 when none of the press's series is left (`seenIds`,
  `src/routes/+page.server.ts`), so a save from the library's sheet or bulk
  bar sent for a series deleted since is refused and told on this band.
  RATING and FAV refuse a series hidden since too, while reveal is off, as
  the series screen's do. A HIDE and a shelf refuse only a series gone: a HIDE
  for a series hidden since already holds (and a HIDE refused as gone is
  taken as sent, with nothing to tell), and BROWSE's ADDED band shelves the
  series its ADD hid with reveal off. UNHIDE and the UNDOs are not guarded:
  they never wait. Online, a press over several saves the series still there,
  and one whose every series is gone says THE SERIES IS GONE OR HIDDEN in the
  bar's refusal line (a `fail(404)`, so the library is never covered by
  SvelteKit's error page). **HIDE ALL n on the series screen posts the
  Work's moment of making**, so one that waited and meets a Work made again
  since answers `fail(400, { stale })`: it is refused and told, since hiding
  whatever Work holds the series now is not what was pressed. Its key is the
  series' own (`hide:<series>`), so it is told on the series' band. **The Work
  screen's RATING and FAV post it too**, and the workstation checks again
  that the parts agree: one waiting behind a part's own rating or FAV, which
  the outbox sends first (oldest first), finds them differing and is refused
  (`WorkError`, a 400), and one for a Work made again since is refused as
  stale, as is one for a Work ended since, or hidden since while reveal is
  off (`idOf`). Each is told once, on the Work's own band (its keys are
  `work-rating:` and `work-fav:`), **1 CHANGE NOT SAVED · THE WORK ENDED,
  WAS HIDDEN OR CHANGED**, whose OK forgets only the Work's, and the part's
  value is kept ([`WORKS.md`](WORKS.md), "A Work's rating and FAV"). **A
  book's rating, FAV or TAG** (`book-rating:`, `book-fav:`, `book-tag:`) is
  refused for its series gone or hidden since (the series' 404), or for the
  book deleted or moved to another series since (`?/bookRate`,
  `?/bookFavourite` and `?/bookTag` answer a 400 for a book that is not the
  series'), and told on the book's own band, **1 CHANGE NOT SAVED · THE BOOK
  IS GONE, HIDDEN OR MOVED**, whose OK forgets only the books'
  ([`BOOKS.md`](BOOKS.md)). A refused **setting** is not about
  a series (a value the workstation won't take, a device gone), so it is
  counted apart and told on a band of its own, **1 SETTING NOT SAVED · THE
  WORKSTATION REFUSED IT**, whose OK forgets only the settings.

## Kept on the phone

The phone and tablet app (doc/ANDROID.md, the `mobile` flavour) can do what
a browser cannot: **KEEP ON PHONE** copies a computer's chapters, books and
episodes into the app's own storage as real files, and they stay until they
are removed. That is the line between the two kinds of offline here:

|                  | Cached (above)                     | Kept                                   |
| ---------------- | ---------------------------------- | -------------------------------------- |
| Where            | the WebView's Cache Storage        | files under the app's `filesDir/kept/` |
| Who decides      | the reader, ahead of where you are | you, by pressing                       |
| How long         | until read, or pushed out at 2 GB  | until you remove it                    |
| On a full device | the oldest go                      | nothing goes; the queue waits          |
| Mark             | plain ↓                            | filled ↓ on the accent                 |

Reading what is kept is the next slice (K2); this one copies, shows and
removes. The app's own library (LOCAL, doc/ANDROID.md, "This phone's own
library") downloads chapters from its own sources into the same storage, through
the same queue, and reads them: "Downloaded on this phone", below.

### Where it is pressed

- **The series screen's PHONE row** (TABLET on a tablet), under FILE; on a
  phone it is inside DETAILS, whose folded line names it and carries its
  progress while it copies. Nothing
  kept offers **NEXT 10** (2 for episodes) from your place, **ALL N** and
  **SELECT**, each with its size before anything is pressed; a book is one
  cell, **KEEP THE BOOK**. While it copies, the row is the progress with PAUSE
  and STOP AND REMOVE; once kept, the count and size with **REMOVE READ** and
  **REMOVE ALL**; some failed, **TRY AGAIN n**. Built by `phoneRow`
  (`src/lib/app/keep-row.ts`); FILE's meta counts both (↓ 24 KEPT · 1 CACHED).
- **ALL N asks first** (`KeepSheet`): all or unread only, and where the pick
  does not fit, the part that fits or all with the rest waiting, with RAISE
  THE LIMIT. Nothing kept is ever removed to make room.
- **SELECT's bar** has KEEP ON PHONE and REMOVE FROM PHONE in the app (the
  browser keeps ↓ CACHE), with the line saying what KEEP adds and what is
  left under the limit.
- **Each entry's ↓ cell**: filled when kept, a percentage while copying, `·`
  waiting, `✕` failed, and the meta line says which.
- **The library**: a **KEPT** shelf after ALL whenever anything is kept,
  online or not (a device shelf like CACHED: the server lists everything
  unpaged and the page narrows it); tiles carry **↓N** on the accent; and the
  queue's band (`queueBand`): ↓ KEEPING 3 SERIES · 14 OF 40, or why it waits,
  with the one press that moves it (RESUME, COPY NOW ON DATA, RAISE THE LIMIT,
  FREE SPACE, TRY AGAIN).
- **SETTINGS › 09 — THIS PHONE**, drawn only where the app answers: KEPT (with
  ON THIS PHONE →), **LIMIT** 4, 8, 16 or 32 GB or NONE (16 by default),
  **DATA** NO, CHAPTERS or ALL, and REMOVE ALL, which asks.
- **ON THIS PHONE** (`/settings/phone`, also LOCAL's FREE SPACE → in MORE):
  the meter (kept, the limit, the device's free space), COPYING with PAUSE
  ALL, then every kept series of every computer, largest first, with SELECT
  to remove several and REMOVE READ and REMOVE ALL pinned at the bottom. A
  row opens its series when it is this computer's.

Sizes are decimal everywhere (1 GB is 10⁹ bytes), the limits included, so
the 16 GB the meter draws is the 16 GB the limit means.

### The queue

One queue for every computer, in the order things were picked, kept by the
app in `keep.json` beside the files, so it survives the app being closed and
the device restarting. Its rules are `KeepQueue.kt`'s, held by
`KeepQueueTest.kt`:

- An item is kept only once it is whole: a chapter's manifest and pages, a
  book's EPUB, an episode's file, written into a `.part` folder, each file
  synced to the disk with the item's record last, then renamed
  ([`ANDROID.md`](ANDROID.md), "On the disk before it is named").
- **Out of room is a wait, not a failure.** The queue stops before the first
  item that would pass the LIMIT or eat into the **2 GB** the app always
  leaves free, and waits; removing anything lets it go on by itself.
- **A failure is tried three times in all** (again after 30 s, then 2 min), and
  again whenever its computer answers after being away; the rest move on
  meanwhile. Gone from the computer (a 404) is not tried again.
- **THE FILE CHANGED is a routine re-copy**: a kept item whose computer has a
  newer version is queued again; the old copy stays, and counts, until the
  new one is whole. A re-copy is weighed against the free space only, not the
  limit, since it replaces what is already counted.
- **PAUSE holds through a restart.** MOBILE DATA NO waits for Wi-Fi; CHAPTERS
  lets pages and books go and holds episodes; COPY NOW ON DATA lets the queue
  run once.
- **STOP AND REMOVE** takes the series' waiting items and what was kept
  since its last pick.

The page side asks through the bridge's `keep*` calls (doc/ANDROID.md, "The
bridge and its guard"); each read is null where nothing keeps (a browser,
the TV, an older APK), and the screens then draw nothing of KEEP. The
computer's side is two routes: `GET /api/keep/series/<id>` (the plan: each
item, its files, its size and whether it was read; a hidden series is a 404,
whatever the reveal) and `POST /api/keep/hidden` (which of the ids it now
hides), both `src/lib/server/keep.ts`.

### The copy runs as a foreground service, and Android 15 bounds it

`KeepService` is a foreground service of type **`dataSync`**, with an ongoing
notification (the queue, PAUSE and OPEN) and a quiet one when it ends ("Kept
N on this phone", or how many did not copy). The app targets SDK 36, so
Android 15's rules apply; checked against Android's documentation
([foreground service timeouts](https://developer.android.com/develop/background-work/services/fgs/timeout),
[Android 15's behaviour changes](https://developer.android.com/about/versions/15/behavior-changes-15)):

- **Six hours in any 24**, shared by every `dataSync` service of the app; the
  clock resets when the user brings the app to the front. At the limit
  Android calls `Service.onTimeout(int, int)` (API 35), and the service must
  `stopSelf()` within seconds or the app is killed with "A foreground service
  of type dataSync did not stop within its timeout". It stops, and what is
  left waits for the app to be opened.
- **A `BOOT_COMPLETED` receiver may not start a `dataSync` service**: it
  throws `ForegroundServiceStartNotAllowedException`. So a restart does not
  resume the copy by itself; `KeepBoot` only posts a notice that something
  waits, and the queue goes on when the app is next opened (`wake()` in
  `onResume`).
- **User-initiated data transfer jobs** were the alternative and are not
  used: they can only be scheduled while the app is in front, which buys
  nothing over a service started from a press.

The service is started only from the app in front (a press, the app
opened), which Android 12's background-start rules require too. Notifications
need Android 13's permission; the app asks at a KEEP until it is granted
(Android itself stops asking after two refusals), and without it the copy
still runs, unseen.

### Downloaded on this phone

THIS PHONE's own series (LOCAL, [`ANDROID.md`](ANDROID.md), "This phone's own
library") download from their own sources, manga first
([`DOWNLOADS.md`](DOWNLOADS.md), "Where each edition downloads"). The screens are
the ones every edition has: DOWNLOAD, DOWNLOADS, SELECT's DOWNLOAD and REMOVE
FILE. The work is the app's, in the queue above, so it goes on with LOCAL
closed, under the same LIMIT, MOBILE DATA, 2 GB, tries and six hours, behind the
same notification, which names no title.

**A chapter is handed over as the call that lists its pages**, not as a list of
addresses: a page's address is a token of the engine's, gone with its process.
The app asks its engine (`getPageList`, the very frame LOCAL would have sent),
then fetches each page and writes the CBZ the server writes on a computer, page
by page, as `.part`, synced to the disk once whole and then renamed
(`LocalCopier`); a `.cbz` of 0 bytes is never listed as a chapter (`LocalFiles`).
A page is judged by its bytes.
The call carries the source's settings, which can hold a password: it is kept in
the app's private storage, never logged, and gone with the item. LOCAL hands over
the first 200 of its queue; the rest follow as those land, while it is open. One that
FAILED holds none of those places.

**The files** are real ones, `filesDir/kept/local/<Source>/<Series>/<Chapter>.cbz`,
beside the computers' folders and never touched by their rules: a start's tidying
and REMOVE ALL pass LOCAL's folder by. Every path is the page's word, so it has to
be three plain names that stay inside that folder once links are followed
(`LocalFiles`). The server sees them through a mount
(`web/phone-files.js`) at the folder its own downloader writes to on a computer,
so the importer, the reader and REMOVE FILE work unchanged. The mount's list comes
from the app at the start; until it has, the folder **can't be read**, which is
not the same as empty: a start that took it for empty would mark every chapter
gone. The server waits for that first list, up to five seconds, before it answers
anything, or the app opened straight on a chapter would say it isn't downloaded.

**Two records, and who owns what.** `download_queue` in LOCAL's database is what
the screens read and the reader orders; `keep.json` is what the app works from.
They meet in a _round_ (`phoneRound`, `engine/worker.ts`): LOCAL says its whole
order, the app answers its queue as it stands. One runs at the start, after every
press, and every three seconds while a screen listens.

| Fact                       | Whose              | If the other side was not there                                                                                                                                                                                             |
| -------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Picked                     | LOCAL              | the app's record was lost: it answers that it doesn't know the chapter, and is told again                                                                                                                                   |
| Cancelled, deleted         | LOCAL              | it is no longer in the order said, so it leaves the app's queue at the next round                                                                                                                                           |
| ↑ TO THE TOP               | LOCAL              | the order said is the order taken, among LOCAL's own: a computer's items keep their places                                                                                                                                  |
| PAUSE, RESUME              | the app            | it is the one queue's, the computers' part too. Pressed on the notification, DOWNLOADS says PAUSED at the next round                                                                                                        |
| RETRY                      | the app, when told | the press fails, and says so, if the app doesn't answer                                                                                                                                                                     |
| Tries, FAILED              | the app            | LOCAL counts none of these: its rows are written from the answer                                                                                                                                                            |
| Not handed over yet        | LOCAL              | handing one over can ask its source. Refused, it spends LOCAL's own tries with the waits of [`DOWNLOADS.md`](DOWNLOADS.md), and once FAILED is asked for again at RETRY alone; with no engine it waits 30 s and spends none |
| Why it waits               | the app            | DOWNLOADS says it in KEEP's words: the limit reached, no room, waiting for Wi-Fi                                                                                                                                            |
| A finished file            | the disk           | the chapter is in neither queue and its file is there: attached at the next round. Said twice, it changes nothing                                                                                                           |
| A file gone                | the disk           | the start's list doesn't have it: the chapter is NOT DOWNLOADED again                                                                                                                                                       |
| The extension's APK        | LOCAL              | the engine answers 409: the chapter waits for LOCAL to send it, with no try spent, and the ones after it go on                                                                                                              |
| The engine's process ended | the app            | the chapter being copied fails with one try spent; the next asks the new engine for its pages again, and the extension is loaded from the APK the old one kept                                                              |
| A site's check             | the app            | the site wants a person ([`ANDROID.md`](ANDROID.md), "A site's browser check"): its source's chapters wait until the app is in front, with no try spent                                                                     |

A chapter handed over carries a stamp of its extension and settings. After an UPDATE
or a change of settings LOCAL finds the stamp old and hands it over again, its
failed tries forgotten. If its source can't be asked then, the app goes on with the
call it has, and LOCAL asks again after a wait that grows.

A queue that stopped for want of room looks again when LOCAL's word changes
something (`KeepQueue.local`): the chapter that didn't fit may be cancelled, or no
longer first. The same word, said every few seconds, wakes nothing.

Two series of one title at one source share a folder, as they do in Mihon, so one's
chapter takes the place of the other's of the same name. The first to land is the
one attached; the other leaves the queue and stays ONLINE.

A file that landed as its series was deleted is no chapter's, so the next start
erases it. LOCAL's hidden series download as any other, and nothing outside LOCAL
says so: the app cannot know which they are, so **ON THIS PHONE doesn't list
LOCAL's downloads**. They count in its meter and against the LIMIT, and its
REMOVE ALL leaves them alone; they are removed in LOCAL.

An older APK installed over this one reads the rest of `keep.json` and passes
LOCAL's items by: each is a plan with no files, which it already skips. It also
deletes LOCAL's folder at its next start, as a folder its queue doesn't name.

### Hidden series leave nothing

The same rule as the cache: a hidden series (directly or by its root) is
never kept, and reveal and incognito leave nothing on the device.

- The plan of a hidden series is a 404, so nothing of it can be queued.
- In reveal or incognito the series has no PHONE row and SELECT's KEEP is
  off, with a line saying why; REMOVE stays live, since removing leaves less.
- **Hiding removes what was kept.** HIDE on a series with kept chapters asks
  first and says how many go; the page then removes them. So do the series
  screen's HIDE ALL n and TAKE OUT for the part pressed, once the workstation
  took it, on its success or on the redirect it answers with reveal off, or
  once it waits on the device. Every other path (the other parts of a Work
  hidden whole, a bulk HIDE, a hide on another device) is the **sweep**: after
  every screen, as the cache's sweep is, the page asks the app to ask this
  computer which kept series it now hides (`keepSweep`, one request a
  computer), and those go. The first sweep of a page's life, and ON THIS
  PHONE's, are deep: they also read the plans of what stays, so a series kept
  whole picks up its new chapters and a newer copy is queued.
- A series **deleted** on the computer is never named by `/api/keep/hidden`,
  so what was kept of it outlasts it.

Android's own buttons: **Clear cache** leaves the kept files (they are not
cache); **Clear storage** and uninstalling remove them. SETTINGS › 09 says so.

## Tests

- `tests/cache-policy.spec.ts`: the policy.
- `tests/device-cache.spec.ts`: the device cache's writes and drops, each
  bucket's "already kept", the screens bucket's `storable`, and every keep
  asking nothing and putting nothing for a hidden series, reveal or
  incognito. An episode kept before markers carried a version is kept as it
  is, its marker given the probe's version and nothing else, when the probe's
  size is the size it kept; fetched again when the size differs or was never
  kept; and fetched again once its file changes after that (`adoptable`'s own
  case too). One REMOVE CACHE lets go while its probe is out stays let go (and
  is kept whole by the next pass), one another pass keeps meanwhile keeps that
  pass's marker, and one whose file is not kept is fetched again whole. The old-copy pass: only old copies asked, a few at a time,
  brought to today's shape, one that can't be refreshed losing its reader copy only,
  and a pass that stops when nobody answers, a 5xx, or reveal. A chapter's keep
  pass: a first keep cut off at a page leaves no reader copy, no marker and no
  manifest, and one that finishes puts its copies after its pages and manifest,
  then the marker; a kept chapter has its copies replaced on every pass, at its
  version (asking no page) or at an older one (even when the pass is cut, its
  marker kept), and asked for once. A kept chapter another pass lets go while
  its copies are asked for is kept again whole, or, cut at a page, left with no
  copy, or, its marker unable to be put, left with none either; a first keep
  whose marker can't be put (storage full) leaves no copy either. A kept chapter
  whose pass fails before its marker is read (its OCR text breaking off or
  unable to be put, a manifest that is not JSON) keeps its copies, and so does
  one whose new marker can't be put after its refresh. A first keep cut off at
  its reader page (its pages and manifest kept), or at its data after the page
  copy was put, is not marked or listed and keeps no copy; so is one whose
  reader page answers a 5xx or meets reveal (its pages, manifest and OCR text
  kept for the pass that finishes them), one whose reader page redirects with
  its data or is the load's 404, or whose data is a load error (the copy it put
  of the other goes, and, refused, so does every page, the manifest and the OCR
  text it put: nothing under `/api/entries/<id>/` stays after the redirect or
  the 404), and a kept chapter let go during its refresh and then cut off at its
  reader asks or refused its data. With no lock, one another tab keeps whole
  while its reader asks are refused keeps that tab's marker, copies and pages;
  one another tab marks while a refusal's pages go loses that marker and its
  copies, so it is not kept. A kept chapter whose refresh is cut off at its
  reader page, meets reveal or is refused stays kept with its copies as they
  were. A kept chapter let go while its refresh asks, whose data then cannot be
  put, is not marked and keeps no copy: the page put after the drop goes. Where
  the browser has a lock (`tsundoku-keep-<id>`, asked `ifAvailable`), another
  tab's pass of a chapter whose first keep is out answers false and asks
  nothing, while the pass asks and in its catch alike, and keeps the chapter
  whole once it has ended; a lock the browser refuses answers false and asks
  nothing. With no lock, a first keep whose reader page answers a 5xx, or whose
  marker cannot be put, after another tab kept the chapter whole leaves that
  tab's marker and copies; a second keep in the same tab answers false and asks
  nothing; and a first keep that fails before it asks for its copies leaves
  another tab's, put just before that tab's marker. A kept chapter at an older
  version let go while its new pages are asked for is not marked over no copy.
  Every case that neither takes the lock away nor puts a stand-in for it runs on
  Node's own Web Locks. A chapter with no pages beside its series' books is let
  go alone, by a drop or REMOVE CACHE, and listed with no book, whether its
  marker says it is a chapter's or was kept before markers did (told by its
  manifest), or its manifest has gone since; an old book's marker still takes
  every EPUB of its series and leaves such a chapter; a marker whose body is not
  an object is a chapter's. A drop of many entries leaves exactly what letting
  each go in turn leaves (a chapter, a book's two entries, an old book's marker,
  an entry never kept); REMOVE CACHE reads the bucket's keys once and each
  marker once; the reader's keep pass reads them twice and lets go what the
  budget says; and a chapter REMOVE CACHE lets go while its copies are asked for
  is kept again whole.
- `tests/series-db.spec.ts`: the forward-only replay rule.
- `tests/outbox.spec.ts`: the outbox's one table of answers, every kind sent
  in order under one lock, the doorstep taken in once, and each kind listing
  only its own. `tests/send.spec.ts`: the one request and its time limit.
- `tests/pending-queue.spec.ts`: which answers keep the reading queue.
- `tests/cache-sweep.spec.ts`, `tests/device-cache-db.spec.ts`: hiding takes a
  series off the device; the old-copy pass runs after it, once per build,
  and again after a pass cut short.
- `tests/service-worker-builds.spec.ts`: the rules of a screen kept under an
  older build (`kept-shells.ts`), on pages taken from a real build: the files
  a page names, read past a title that looks like one, its modulepreload
  tags included; a copy passed over for the library's, or for the 503, and
  so is one whose shell an install cut part-way left holding its entries
  but not its preloaded chunks; which shells an update keeps, and which
  copies it deletes.
- `tests/offline-flow.e2e.ts`: the production service worker end to end. It
  caches ahead, reads the next chapter with the network cut, queues the
  events, replays them when back online, and checks ↓ CACHE / REMOVE CACHE
  and the `no-store` rule. On a seeded preview of its own, it caches two
  chapters, hides the series and sees what was kept of it go. A chapter whose kept reader page and data are
  rewritten to the shape before migration 83 is brought to today's by the
  sweep of the next online open, at the library, and then opens offline with
  its blocks and LOOK UP (by a link, from `__data.json`, and by a load, from
  the page); a keep pass online replaces both copies too. With the service
  worker blocked, a keep pass answered for `__data.json` with a redirect, or
  with a load's error, leaves the kept copy as it was, and an old copy the
  workstation will not give again is let go, its pages and marker kept. A
  first keep cut off at a page leaves no reader page or data for the worker
  to serve offline, while the chapter after it is kept whole. A kept screen rewritten to
  name a `start` no cache has (every mention of it, its boot's import as well
  as its head's modulepreload tag) is not the answer offline (the 503 under
  `/series/<id>`; the library's copy at `/search`, which runs), and the worker
  installed again keeps the old shell a kept screen names, drops the one
  nothing names, answers the kept one's file offline, and deletes the screen
  that can never run. On a seeded preview of its own, with the service worker
  blocked and the book's whole download never answered, the text reader in
  SCROLL crosses offline into a chapter whose next one can't be read: nothing
  stands under END, scrolling to the bottom crosses nowhere, and a one-line
  chapter crossed into keeps its line where the crossing put it; back online,
  the bottom of the page asks for that chapter again, it comes under END with
  its band and its start in view, and the ordinary crossing takes it; a
  chapter left before its next one came, whose ask then fails, leaves the
  next of the chapter opened since (doc/TEXT-READER.md, "Failure").
- `tests/keep-plan.spec.ts`: the computer's plan and which kept series it
  hides. `tests/keep-app.spec.ts`: reading the app's answers, the sums, the
  queue's band and the PHONE row's words. `tests/phone-app-keep.e2e.ts`: the
  PHONE row, ALL's sheet, the ↓ marks, HIDE's line, the KEPT shelf and band,
  SETTINGS › 09 and ON THIS PHONE, against a stand-in bridge.
  `android/.../KeepQueueTest.kt`: the queue's rules, LOCAL's items among them.
- Downloaded on this phone: `LocalFilesTest.kt` (what no path may reach),
  `LocalCopierTest.kt` (a chapter fetched from a made-up engine),
  `tests/web/phone-files.spec.ts` (the mount, with answers late, refused and
  never), `tests/downloads-editions-db.spec.ts` (the round, and each row of the
  table above), `web/tests/phone-downloads.e2e.ts` (LOCAL with a made-up app:
  finished with the page closed, read with no network).
- `tests/outbox.spec.ts` ("saves on the outbox"), `tests/saves-domain.spec.ts`
  ("saves that wait on the device"): one item per field, taken back never
  sent, NEW SHELF at every door and the three privacy facts never waiting,
  what each answer means (HIDE's 404 included), PUT BACK taking the item off
  first, and an enhanced form waiting only on no answer. A newer press's
  take-back never read as a send, in each of the five doors, with a read of
  the first press's change landing after the second press took the key
  back; a waiting band going only when a pass names its key, and a named key
  going though a read saw it leave first; a pass's end with no
  BroadcastChannel naming nothing, in this tab only; an older read
  landing after a newer one drawing nothing; another door's press of the
  field (`formSave`, `formSaveOrUndo` undoing, `formSaves`, `saveActions`)
  letting go of this tab's waiting band and its control's value at the
  press, with nothing left once stored and no reload; and such a press that
  waits in its turn drawing the band rebuilt from the newer item, gone with
  one reload when a pass names it. A press over several
  waiting whole or not at all (one that may not wait, or a store that fails
  half way, takes back the ones put); the key builders; the waiting values
  each screen draws (`shelvesShown`, `waits`, the series a waiting HIDE takes
  off and the Work tile a TAKE OUT leaves); `formSaves` and `saveActions`; and
  a refused setting, a refused Work's RATING and FAV, and a refused book's
  rating, FAV and TAG, each counted on a band of its own and forgotten apart
  from the rest, with each band's words
  (`refusedBand`, `refusedWords`) in English and Portuguese. REMEMBER's two
  keys, both told on the series' band, and a rebuilt REMEMBER band's words
  (LAYOUT NOT SAVED for a novel's PAGED or SCROLL, DIRECTION NOT SAVED for
  the rest and for every `text-direction:`; `rememberWords`, in both
  languages). An enhanced
  form's time limit: `formSave`, `formSaveOrUndo` (both branches) and
  `formSaves` leave enhance's controller alone until `ANSWER_MS` and abort it
  then with a `TimeoutError`, an answer before it clears it, and none is
  started in a tab, on THIS PHONE or on an engine with no abort reason;
  `stillShown` taken at the press.
- `tests/saves-bulk-db.spec.ts`: HIDE ALL and TAKE OUT over a selection, split
  one series each and sent twice, end where the one press ends, on the
  library's own actions and a rolled-back database; the bulk bar's RATE, FAV
  and plain HIDE the same, against `?/bulk`; a Work's rating sent after its
  part's, refused, and one for a Work made again, refused as stale; the four
  tag actions sent twice, and a book's tag refused for a book not the
  series'; a book's rating and its FAV, each the same value sent twice and
  stored both times, then refused for the book moved to another series of
  books since, THAT BOOK IS NOT IN THIS SERIES, with nothing written; and the
  library's saves for a series gone: each saving action
  answers 404 for a series deleted since and writes nothing, a press over
  several saves the ones still there, RATING and FAV refuse a series hidden
  since with reveal off and take it with reveal on, a HIDE and a shelf for a
  series hidden since answer as before, and UNHIDE and the UNDOs are not
  guarded.
- `tests/series-lists.spec.ts` ("offline"): EDIT kept on a line whose STATUS
  can wait, OPEN ↗ where none could (signed in nowhere, NEVER TRACKED,
  hidden, cover-only, reveal or incognito on), on a comic's line and a
  season's.
- `tests/highlights-queue.spec.ts`: the queue's rules, every answer and sending
  once, and the trying again (a quote whose first POST lost its answer, taken
  back during the repeat, has its row DELETEd: the repeat carries its press's
  id and is answered as made, where the lock is); a rating, FAV, a shelf, HIDE, a list's STATUS
  and a setting waiting beside the highlights, all sent oldest first; a
  book's rating, a Work's, a TAG and a book's TAG too, with their fields. `tests/highlights-queue-flow.e2e.ts`: a page kept
  offline, through a reconnection, a closed app, a refusal, DON'T SEND,
  incognito, a hidden series or reveal, a workstation that doesn't answer
  while the device says it's online, a page another tab sent drawn kept in the
  tab that pressed it, and a tab reading another chapter, or whose own press
  answers after it moved on, that keeps that chapter's earlier highlights.
  An older build: refused the outbox once this one has opened it, and its
  highlight left at version 1 still waiting once the database reads version
  2, then sent.
  Saves made offline: a rating and FAV sent on reconnection, by the next open
  after the app was closed, drawn again after a reload with PUT BACK and
  RETRY, refused and told once, and sent by a second tab; a second tab
  reading the device for a rating of its own while the first tab's newer
  FAV is out, not loaded whole; FAV tapped twice on
  the series screen with the device offline, one waiting item, the last, the
  screen never loaded whole, and only that value sent; the PAGES grid's and
  the image reader's second BOOK COVER nobody answers replacing the first on
  the device with the screen never loaded whole, and the waiting choice's
  band gone at a stored choice's press, and at the grid's UNDO, and at the
  reader's UNDO pressed while the choice was out; + SHELF and HIDE
  sent oldest first after the screen left, a refused shelf told, and a chip
  sent by another tab losing its dashes; a + SHELF chip and the series
  screen's HIDE whose POST the workstation takes and never answers, waiting
  at the time limit and then sent, and such a HIDE left by a link before the
  limit, which still waits and leaves the reader where it went; and in
  incognito a chip given up after its screen was left by a link, which puts no
  error page over the next one. The bulk bar's HIDE nobody answers, its
  selection changed before the limit, taking off the device the series it
  was pressed on and not those selected since; its HIDE ALL over one part of
  a Work on `/search` taking off every part the page draws, TAKE OUT the
  part pressed alone, and a HIDE ALL put away and another search drawn
  before the limit still taking off every part it was pressed over; its
  plain HIDE after SELECT ALL waiting for a series the grid never drew,
  taken as not hidden from SELECT ALL's read; its FAV answered with an
  action's error after the reader left the library for `/search` by the
  bar's link, which puts no error page over the search (the bar's screen
  guard); its HIDE ALL and its TAKE OUT over a part of a Work on `/search`,
  the part unticked and a loose series ticked before the limit, taking off
  the device the Work pressed (HIDE ALL) or the part pressed (TAKE OUT) and
  never the series ticked since (the sheet's `pressed`); and the series
  screen's TAKE
  OUT nobody answers, its sheet put away and the next part opened by its
  link, the device and the phone letting go of the part pressed and not the
  one shown; and the same TAKE OUT, on a Work of the case's own, answered
  after the next part's link was followed, the phone letting go of the part
  pressed on the redirect reveal off answers, and the reader staying on the
  next part. The library's sheet (rating, FAV,
  HIDE), the bulk bar's + SHELF over two, the series screen's HIDE ALL n
  refused as stale and told once, the EDIT sheet's SHELVES row and the band's
  chip of one shelf replacing each other, a list's STATUS waiting for its own
  season and refused for a series hidden since, a setting sent by a second
  tab, a refused setting on its own band, another device's setting, and +
  NEW SHELF at three of its doors (the EDIT sheet, the library's sheet, the
  library's NEW SHELF sheet) leaving nothing waiting and making no shelf.
  The readers' rating and FAV (offline, a lost POST replaced by a second
  tab's, a closed app, a refusal told on the next screen out, incognito); the
  readers' REMEMBER (the image reader's DIRECTION, and the text reader's
  DIRECTION and LAYOUT as two items, each made offline, its note marked,
  sent once back online and read back unmarked after a reload; one that
  waits being where the reader starts when the series screen opens it, and
  a whole load starting at the stored value with the waiting one still
  marked; all three in incognito leaving nothing waiting); a
  book rated on its sheet and then in the reader, one item; a book's rating
  that waited while the book moved to another series, refused when sent and
  told once on the book's own band, never the series'; a rating and a FAV
  tapped on a book's sheet left open while the book moved, refused and said
  in the sheet, in sight, under its rating and FAV row, the line gone at the
  next tap and never drawn in another book's sheet, and the book gone from
  Books once the sheet closes, with no error page and nothing written; the Work
  screen's RATING refused as stale and told once on the Work's own band,
  never the series', and off for a page that cannot see every part; the Work
  screen opened with the device offline, from the copy the worker kept (the
  one case in the file that lets the worker in), its RATING waiting and sent
  to every part once the device is back online; DETAILS' shelves line and TAGS drawing what waits; a TAG added then
  taken off sending nothing, a book's TAG put back leaving nothing; and the
  bulk bar's RATE and FAV over two, its plain HIDE over two, and its UNHIDE
  with nobody answering leaving nothing and saying NOT SHOWN over the bar,
  with no error page and SELECT still on, then shown and SELECT ended once
  answered; the next press's own refusal drawn in that line's place; a
  Work's UNHIDE (`?/showAll`) the same; and its FAV that cannot wait (reveal
  on) saying NOT SAVED there, with no error page; a rating from the library's sheet that waited for a series
  deleted since, refused when sent and told; and the sheet's and the bar's
  RATE for a series deleted in another tab, answered 404 with no error page.
  `tests/library-flow.e2e.ts` ("a tile tap while the workstation is out waits
  on the device"): the library tile's FAV and rating tapped with the device
  offline, drawn dashed with their bands and waiting on the device while the
  workstation's database is unchanged, then sent on reconnection, the bands
  gone and the tile drawing the stored values; FAV tapped twice offline, one
  waiting item, the last, with the page never loaded whole (the take-back
  of the first is not read as a send) and only the last value sent and
  stored on reconnection; the same with the device online and the
  workstation silent, the second tap made while the first one's POST is
  still out ("with the device online and the workstation silent"); a tile's
  FAV waiting on the device, then FAV off on its sheet, stored, the tile's
  band gone at that press and the tile drawing the stored value; and a
  waiting rating put back,
  which takes it off the device, so nothing is sent or stored when the
  workstation answers.

## Limits

- **Offline history, series and library screens** show the last copy seen.
  Of the changes made there, the saves in "Saves on it" wait on the device,
  from every screen and the readers, and those in "What never waits" keep
  their failure by design. What is left:
  - the library's sheet itself: it reads `/api/series/<id>`, which is not
    kept, so offline it does not open, and what it would save is moot there.
    Its saves wait when the workstation stops answering while it is open.
- **A REMEMBER that waits is where a reader starts only once the outbox has
  been read.** The readers' mode, LAYOUT and DIRECTION are the session's,
  taken once as the reader starts: from what waits under the series' key, else
  from the page. A reader reached from another screen starts in the waiting
  value, since the layout read the outbox long before. A whole page load
  starts before that read lands, so it starts at the stored value: its
  SERIES DEFAULT still says the waiting value, marked, and REMEMBER offers
  the session's. A value that comes to wait after the first paint never
  switches an open reader (it would move it between pages and the strip
  under the reader's eyes).
- **A refused REMEMBER is always told as THE SERIES IS GONE OR HIDDEN**, and
  two answers make those words false, both rare: a 400 for a value that no
  longer fits the series, its kind changed on another device since (`?/direction`
  refuses a mode for a novel and a layout for a comic; `?/textDirection` a
  series that is no longer a book of text); and `?/textDirection`'s 404 for
  the one chapter it was posted from deleted since, with the series still
  there. A series-route action for the text direction would end the second.
- **Hidden series can't be read offline,** by design.
- **A screen never kept, offline, is `503 offline`** below the top level:
  the library's copy runs only one level down (`/search`), since its files are
  named relative to it. The self-hosted app has no offline page of its own.
- **An old build's shell can stay a long time:** as long as a kept reader page
  names it, until its chapter is opened online again or hidden ("A screen
  kept under an older build", above).
- **Kept chapters can't be read yet.** K1 copies, shows and removes; the
  reader opening the files is K2.
- **The copy stops after six hours in a day** of running in the background
  (Android 15), and after a restart it waits for the app to be opened
  ("Kept on the phone", above).
- **ON THIS PHONE opens only this computer's series.** Another computer's row
  says which computer it is; it is opened from SERVERS.
