# Covers

Every series gets one cover thumbnail: 400px wide WebP, made once and kept on
the library disk (`COVER_DIR`, default `TSUNDOKU_HOME/covers`,
`<series id>.webp`). The tiles, CONTINUE, the long-press sheet, the series
panel, search, history and person pages all show it. A series with none keeps
the striped placeholder, which also stays under every image, so a cover that
fails to load leaves the stripes.

## Where a cover comes from

`src/lib/server/covers.ts` takes the first source that has one:

0. **What the reader chose** (see "Chosen", below): a page,
   `chosen:<entry>:<page>`, or a picture kept for it, `picture:<name>`, each with
   `:c<cut>` once its cut was moved. **Nothing below ever takes its place**: one
   that can't be made now (its chapter left the disk, a drive isn't mounted)
   leaves the tile as it is, and only a series with no tile at all gets a
   stand-in.
1. **A series of books wears its first book's cover**: what was chosen for
   that book, else Hentoid's thumbnail, else its first page, which is what the
   book's own tile shows in BOOKS: `book:<entry>:…`. It follows the order:
   reordering, taking a book out, moving one or grouping remake the cover (off
   the request), and a book taken out, a new series, gets its own at once.
   That includes the duplicates review's GROUP, FOLD and KEEP
   ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md), "Deciding"). Before this, a
   book folded with its editions wears its opening edition's cover, that
   edition's thumbnail or first page (`edition:`, [`EDITIONS.md`](EDITIONS.md)).
2. **A cover the files carry:** Hentoid's thumbnail, an EPUB's cover image.
   Real covers. A novel wears what was chosen for its first volume, if
   something was: `volume:<entry>:…`.
3. **The source site's cover URL,** which Mihon's backup has for every series
   (`series.cover_url`, migration 14). An Aniyomi series' comes from the
   engine, not from Mihon, and its COVER row says FROM THE SOURCE'S COVER
   (`coverLines`). The URL is fetched with a browser's user agent and the
   site's own origin as the referrer, three at a time, and only by the cover
   pass, never while a screen waits. An address is fetched only when it's on
   the internet, every redirect included (`src/lib/server/net-guard.ts`): a
   novel's comes from its LNReader plugin ([`NOVELS.md`](NOVELS.md)), and none
   may aim the server at the workstation's own network. The engine's own
   covers, which are local by design, are the one exception. A cover is read
   to 20 MB, counted as it arrives, so a body sent in chunks can't run past it.
4. **The linked AniList entry's cover** ([`LINKS.md`](LINKS.md)): a series
   linked to its catalogue entry (from Mihon's MAL tracker, an exact title,
   or the review) wears the entry's cover. It comes after the site's, and a
   site that refused stands aside for it. `link:anilist:<id>`, fetched only
   in a remote pass, as the site's is. A film's or a show's is its **TMDB
   poster**, `link:tmdb:<id>`, in the same place: after the source's own
   cover, so it fills in only where the source gave none, and the COVER row
   says `FROM THE TMDB LINK`. LINK in the review asks for it at once.
5. **The first page of the first downloaded entry,** cut from the top to the
   tile's 2:2.9 shape. This is last because a Mihon chapter's first page is so
   often a scanlator's credits or recruitment banner, and a webtoon page is a
   tall strip that would shrink to a sliver.

Which of these a series can have is asked of its kind's facts
(`src/lib/library/kinds.ts`, [`KINDS.md`](KINDS.md)), never its name: an
EPUB's cover is read for a **text** kind, a first page only for a **pages**
kind (an episode has no pages, a novel's are text), and a series of books'
first-book cover and an edition's cover for a kind GROUP binds as **books**
(`grouping`, a doujin's).

`series.cover_key` names what the thumbnail was made from, which is not always
what was chosen (a picture that is gone): ask the choice, never the key. It is one
of (`picture:`, `chosen:`, `book:`, `volume:`,
`edition:`, `file:`, `epub:`, `url:`, `link:`, `page:`). A changed source makes
a new thumbnail, and an unchanged one costs nothing. `cover_file_key` is the
key the file itself was made under, written beside it and by nothing else
(migration 106), so a key is fresh only while the row and its file agree ("What
keeps a choice"). `cover_at` is when it was made, and the version in its URL
(`/api/series/<id>/cover?v=<cover_at>`, `private`, `immutable`). Hidden means
hidden: a hidden series' cover is a 404 while reveal is off.

A fetch that fails (a 403, a timeout, a site that's gone) is remembered in
`cover_failed_at` and not tried again for a week. For a pass (START SCAN, an
import, `yarn run covers`, LINK) the week begins at once. For a series just
added it begins after its own tries that day ("Right after ADD"), from the last
one. In a tab, a fetch the browser itself refused (no fetcher, no network) is
not remembered: the next pass asks again. A cover on an OPDS server of the
reader's own counts the same: a fetch that throws in a tab costs it no week,
and the server's status, its sign-in refused (401, 403) and its 15 s still
do (`ServerAway.timedOut`, `src/lib/server/opds/client.ts`). The first page
stands in meanwhile, if there is one.

A site gets 15 s to answer, an OPDS server 15 s, and the engine's `/image/`
proxy a minute, as its route does (`SITE_COVER_MS`, `ENGINE_COVER_MS`; "Why an
anime's cover can fail"). Each failure leaves one line in the server's log,
with the host alone and never the path, which carries the engine's token or an
OPDS server's key:

```
covers: series 412: 127.0.0.1:4567 answered 404
covers: series 413: img.example failed: TimeoutError
covers: series 414: shelf.example failed: SignInRefused
covers: series 415: shelf.example failed: ServerAway (no answer in 15 s)
```

## When covers are made

- **After every START SCAN,** in the background: the library is usable at
  once, and covers appear as they're made.
- **`yarn run covers`** by hand, or `yarn run covers --local` to use files only
  and send nothing to any site. `yarn run import` leaves covers to this, and
  says so.
- **A merged show's seasons** keep copies of the thumbnails they had when they
  joined (`seasons/` in the covers folder; [`LIBRARY.md`](LIBRARY.md), "Grouped
  series"). A pass over the whole library makes the ones a show lacks, and every
  pass sweeps those no season names.
- **Never in the specs.** `runImport` only makes covers when asked
  (`{ covers: true }`), so tests don't write to the library disk or reach the
  internet.
- **Once more from its site, for every anime, film and show after migration 106.** Their thumbnails were not stamped ("What keeps a choice", below), so
  each one's next pass that may ask its site asks it: one fetch a video series,
  and one more of its source for an engine `/image/` token that died
  (`askedAgain`). Only an answer replaces the picture. A site that doesn't answer
  (a dead address, the engine not running, an error) leaves it drawn as it was
  and marks its week, and a pass after the week asks again, as often as it
  takes; the link's cover never takes its place. A video series with no site
  is made from its link at its next remote pass. Every other kind's thumbnail
  was stamped and is made again only when its source changes.

On a real library, the files alone gave 6,511 covers in about 4 minutes,
229 MB in all (about 35 KB each).

## sharp and the system libvips

Thumbnails are made with `sharp`. When `sharp` finds a system libvips (Arch
has one) it builds against it rather than using its own prebuilt binary.
That's why `node-addon-api` and `node-gyp` are dev dependencies: `yarn
install` compiles it in about 20 seconds. After a system update to libvips,
run `yarn install --force` if thumbnails stop working. libvips' warning about
the optional openslide module is silenced (`VIPS_WARNING=0`).

## Books

A book inside a series of books has a cover of its own
(`readBookCover`, `GET /api/entries/<id>/cover?v=<version>`). It's made from
the first of these that works:

1. what was chosen as its cover: a page (`entries.cover_page`) or a kept
   picture (`entries.cover_picture`);
2. the cover file its folder carries (Hentoid's thumbnail, `cover_file`);
3. its first page, cropped from the top like a series' page cover.

It's made the first time a tile asks, not at a scan, and kept in
`$COVER_DIR/books/<entry>-<hash>.webp`. The hash is of what it was made from, so
another cover page, file or folder makes a new one, and the old one is deleted.
The URL's `v` is `first`, `p<n>` once a page is chosen, or the start of a kept
picture's name, with `-c<cut>` where the cut was moved, so a choice changes the
URL and the old copy isn't served from the browser's cache. A screen that knows
only the page (`/duplicates`) says `now`, for which no copy is kept. A book not on
disk has none. A hidden series' books are a 404 while reveal is off.

It's drawn on the series screen's BOOKS grid and on person pages. The
suggestion band (MIGHT BE ONE SERIES), the group sheet's rows and a person
page's strip of series use the series' own cover.

A volume of a novel has what was chosen for it, else its EPUB's cover, kept by its file
([`BOOKS.md`](BOOKS.md), "A volume's cover").

## Right after ADD

ADD answers as soon as the series is written, and its cover is fetched off the
request (`fetchNewCover`), usually within a tenth of a second. The screen ADD leads
to can be asked for sooner than that, so the library and the series screen wait up
to 0.8 s for a cover known to be on its way (`coverComing`), and no time at all
otherwise. When a slow site takes longer they show the stripes and load again until
the fetch ends (`lookAgain`, `src/lib/look-again.svelte.ts`).

**A site that fails then is asked again that day.** One bad answer at ADD would
otherwise cost the series a week. So while the site's own cover hasn't been
made, `fetchNewCover` asks again a minute after it ends, then ten minutes after that
try, then an hour after that: four asks in about 71 minutes. These tries alone
pass the week (`refreshCovers({ pastTheWeek: true })`), so START SCAN in between
still leaves the site alone. After the last one fails, the week begins from it,
as a pass's would. A site that keeps refusing is asked four times, not every
scan.

- The tries follow the site's own outcome, read from the row after each one
  (`siteStillWanted`), not the counts a pass returns. They stop when there is
  nothing left to ask the site for: a series gone (UNDO), a cover the reader
  chose, a book's or the files' own cover (those come before the site's, and a
  pass makes them without asking), or a thumbnail that is the site's. A first
  page or a link's cover does not stop them, whether it was there before or a
  try made it as the stand-in after the site failed again (a chapter
  downloaded since ADD makes no cover until a pass does): the site's cover is
  the one wanted.
- ADD again (UNDO, then ADD) starts the tries over, and the old wait is dropped.
  There is one set of tries per series. ADD's own first pass still keeps a week
  set earlier; only the tries pass it.
- **The screen does not wait for them.** `coverComing` covers the first pass
  alone, so the library and the series screen stop looking again once it ends.
  A cover a later try makes shows on the next visit or load: `cover_at` is the
  URL's version, so the browser takes the new one.
- In a tab, a try the tab itself refused (no fetcher, no network) is asked again
  too: by then the fetcher or the network may be back. The tries are timers in
  the tab's worker, so closing the tab ends them, as a restart does on a
  server.
- They live in memory (`ladders`, `src/lib/server/covers.ts`): see "Limits".

### Why an anime's cover can fail

An anime from an Aniyomi source keeps the engine's `/image/<token>` address as
its cover (`coverAddress`, `src/lib/server/engine/anime-source.ts`). A manga
added from BROWSE keeps the same form (`addToLibrary`, through
`engineCoverAddress` in `src/lib/server/engine/backend.ts`), so the second of
these fails it too. Two things fail it, both read from the code, **not
measured**: this machine had no engine to run.

- **A timeout, which this fixes.** AnimePahe's poster host answers anything but
  the extension's own client with a Cloudflare 403, so the engine fetches it
  through that client, and the first poster after an engine restart waits for
  the challenge's solve: 20-45 s measured for the engine-image route
  ([`ANIME.md`](ANIME.md), "Covers"). The cover pass gave every address 15 s,
  so such a cover timed out at ADD, and a timeout is the site's, so it cost the
  week. Its `cover_failed_at` is the second ADD began, because a pass takes its
  time before it asks. The engine's address now gets the route's minute.
- **A token the engine forgot, which asking the same address again can't fix.**
  The engine keeps its tokens in memory, and after a restart an old `/image/`
  address answers 404 ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Limits").
  So a pass that may ask the site, given a 404 from one of the engine's own
  `/image/` addresses (`engineImageToken`; a site's own `/image/` path is the
  site's, and so is its 404), asks the series' source for its poster again
  (`askedAgain` in `src/lib/server/covers.ts`): the source's details, made into
  an address as ADD makes one. An anime is asked by the url in its `aniyomi:`
  key, as FOLLOW asks it (`animeCoverAgain` in `engine/anime-source.ts`); a
  manga by the url ADD kept, as below (`mangaCoverAgain` in
  `engine/backend.ts`). Which one is told by the key's own parser, never by the
  series' kind; any other key (a folder's, Hentoid's, none) asks nothing.
  Asking registers the poster in the engine again, and the engine makes a
  poster's token from the source, the title and the poster's own address
  (`registerPoster` in tsundoku-engine's `MihonImageProxy.kt`, read at
  `7933d34`), so most often the answer is the same address, alive again. A
  title or poster the source changed meanwhile gives a new address, written
  over the old (only while the old is still there, so a choice or an edit
  meanwhile stands). Either way the row is read again, and the same pass makes
  the cover under that address's key. Two passes can meet the same 404 at once
  (ADD's tries beside a scan's pass, `yarn run covers` beside the server): the
  first to be answered writes the new address, and the second, finding the
  dead one already gone, draws the address the row holds now rather than stamp
  a failure over the cover the first made. It fetches that address once more
  and makes the same picture in a file of its own, and its stamp moves the
  cover's version on by one, so a browser fetches the tile once more. The log
  names the engine by its host only, as before:
  `127.0.0.1:<engine port> answered 404`, then `forgot its picture;` and
  `its source gave it again`, `gave a new one`, `gave none`,
  `failed: <error>`, or, for the second of two passes,
  `it holds a new one already`. The error is named by its `name`:
  `EngineError` for the engine's and its client's own refusals (a 500, a
  source no installed extension has, an engine not answering or a source
  taking longer than the call's time), and its own name for anything else (a
  `SyntaxError` for an answer that is not JSON). The same holds when the
  engine dropped a token for room (it keeps 4,096) without a restart. That 404
  can also be a token the engine still holds whose poster it could not
  fetch (tsundoku-engine at `7933d34`, read in the code, not run;
  [`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "API reference"): the pass
  can't tell it from a forgotten one and asks all the same ("What it costs",
  below).
  - **Once a pass.** An address that answers 404 again is a failure, as any
    other; a new one is kept, since the old one is dead for certain, and the
    week starts. Nothing loops: the next ask is the next pass's.
  - **A source that can't be asked** (the engine down, the extension gone, the
    source no longer listing it, or no poster in its answer) leaves the old
    address, and costs the week, as the 404 did before: the ask reached the
    engine and its source, and asking sooner meets the same answer.
  - **Only where a fetch was due.** A series whose thumbnail is fresh never asks
    its address, dead or not, so nothing else rewrites it: FOLLOW fetches the
    details every check, but a rewrite there would make every fresh thumbnail
    stale, a fetch for each series.
  - **A series whose 404 already set the week** waits it out before a pass asks
    again; a new series' tries after ADD pass the week, and those ask again.
  - **A merged show** asks by its row's key, its first season's. After its first
    season is taken out the row's key is the next season's
    ([`WORKS.md`](WORKS.md)), so the show takes the new first season's poster:
    "the show keeps its first season's" (below) allows that.
  - **How a manga is asked, and why.** By `engine_series.engine_url`, the url
    the source answered ADD with, memo and all (REFRESH moves it to a source's
    new address; MOVE writes the new source's url, memo and all, and MOVE BACK
    the url the series left, kept beside it since migration 107,
    `engine_series.former_url`; [`MOVE.md`](MOVE.md), "The way back"), else,
    with no such row or a row another source kept, by its `mihon:` key's url,
    as `resolveSeries` falls back. Never by the key alone: the key has dropped the memo some
    sources need to answer (`splitMemo`; [`DOWNLOADS.md`](DOWNLOADS.md),
    "Memos"). The engine also keeps memos in memory and restores one by url,
    so before a restart a call by the bare url can still find its memo; the
    restart that killed the token emptied that cache too, so after it only the
    memo carried in the url reaches the source, and a check made before a
    restart proves nothing here. **No title is sent**, as ADD sent none: the
    engine starts the details from the title it was sent, and a source whose
    details leave the title blank (Mangahere's) leaves it so, so ADD's token
    was made from `""`; a title would give such a source a new address on
    every ask. **Only the details**, never the chapter list, and nothing is
    written but the address: not through `resolveSeries`, which asks nothing
    within its six hours of ADD's stamp, and with `force` lists every chapter,
    rewrites the source's words and puts FOLLOW's next ask of the series six
    hours on. Details whose thumbnail has no token give nothing (a manga never
    keeps a site's own address, as ADD keeps none), which reads as `gave none`
    and costs the week. A series MOVEd keeps the old source's address (MOVE
    writes no cover), and its re-ask asks the new source, so it takes the new
    source's poster. A browsing record is written by the same ADD and gets the
    same door; a GROUP has no key of its own, and its first book's cover comes
    before the site's, so nothing is asked.
  - **What it costs.** One details call per series whose cover was never made
    under its present address (a 404 at ADD, or the engine restarted before a
    try), per pass that was due for it: a fresh thumbnail returns before any
    fetch, so after a restart every cover already made stays as it is. A pass
    runs three series at a time, and calls into one extension are serialised
    ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Limits"), so a source with
    many such series answers them one after another. A re-ask is part of the
    try that met the 404, not a try of its own: a new series whose source keeps
    failing is asked at most four times in about 71 minutes
    ("Right after ADD"), then the week starts, and a try that makes the cover
    ends the tries.
  - **A poster host that refuses the engine** costs the same, though nothing
    was forgotten. The engine answers 404 for a poster it holds but could not
    fetch, as for a token it forgot, so each due try spends one details call
    in the extension's one-at-a-time lane: four in ADD's tries (the first and
    the three of `NEW_COVER_RETRIES_MS`), then one per weekly pass. Each gets
    the same live token back and logs that the engine forgot its picture and
    its source gave it again, then fails as before: nothing is drawn wrong,
    and the cost is engine calls and a log that misleads. At `7933d34` the
    engine also marks a poster's original address failed for as long as it
    runs, and the ask that hands the same token back keeps the mark
    (`originalFailed`), so one failed fetch of it, even a passing one, makes
    that token answer 404 until a resolver finds another address, the engine
    drops the token for room, or it restarts. Read in the code, not run; it
    holds until the engine answers such a poster with a status of its own.
  - **The COVER chooser's source option** reads the stored address and never
    asks again (a site is never asked while a screen waits): on a dead token it
    shows nothing until a pass has asked the source again.

## Page thumbnails

A book's page grid (a single doujin's screen, or `?book=` in a series of
books) shows each page as a thumbnail (`readPageThumb`,
`GET /api/entries/<id>/pages/<n>/thumb`):

- 320px wide, WebP, the page's own shape, shown cut from the top to the cell;
- made the first time it's asked for and kept as
  `$COVER_DIR/pages/<entry>/<page>-<version>.webp`, the version being the
  chapter's manifest version, so a changed file makes new ones;
- asked for lazily: only the cells near the screen ask, over the striped
  placeholder while they load. The URL's `v` follows the book's size and page
  count, so it's kept as immutable and changes with the file;
- a hidden book's pages are a 404 while reveal is off, as the pages are.

`?size=large` asks for 900px instead, kept beside the small one: the duplicates list
shows it where the reader has to read the words on a page
([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md), "Many at once").

A page is about 1MB, so the full pages would be 30MB for a 30-page grid; the
thumbnails are a few KB each.

## Episode pictures

An anime episode's 16:9 picture is kept beside the covers, as
`$COVER_DIR/episodes/<entry>.webp`, 320×180: the source's own where it gives
one, else a frame of the episode. [`ANIME.md`](ANIME.md), "Episode pictures",
has where it comes from and when.

## Chosen

A series' cover is chosen on its edit page ([`SERIES.md`](SERIES.md), "The edit
page"), in group 03: CHANGE COVER opens the picker, and BACK TO AUTOMATIC names
what automatic would give. A choice has one of two shapes, never both
(`src/lib/library/cover-pick.ts`):

- **a page** of one of its own entries (`cover_entry`, `cover_page`), read again
  whenever the thumbnail is made;
- **a kept picture** (`cover_picture`, migration 93), for every other way.

Beside either: `cover_cut`, where the frame is; `cover_from`, what the picture was
(`mine`, `web:<host>`, `link:ANILIST`, `epub:VOL. 2`, `frame:EP. 3`); and
`cover_set_at`, when it was chosen, BACK TO AUTOMATIC included. A book's and a
volume's own are the same columns on `entries`. A volume has no row, so its choice
is on one of its entries and is read by the file (`coverHolder`).

### The four ways

| Way        | What it offers                                                                                                                | Kept as   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | --------- |
| A PICTURE  | a file, a paste or a drop                                                                                                     | a picture |
| AN ADDRESS | fetched by the server                                                                                                         | a picture |
| ONE IT HAS | its source's, its link's, its files', each volume's EPUB, each book's, the first page (`coverOptions`)                        | a picture |
| A PAGE     | the PAGES grid's thumbnails of one chapter at a time; one that isn't on the disk is read online. No edition's page is offered | the page  |
| A FRAME    | on a video kind, in A PAGE's place: each episode's picture                                                                    | a picture |

A novel's fourth way stays, dimmed: its pages are text. Nothing is asked of a site
until ONE IT HAS is open, and a cover that doesn't come says so in its cell. One it
has is kept, not pointed at: an address dies, a link is changed and a source moves
its pictures.

**A frame.** The list's pictures are 320 × 180, so the one picked is made again at
its full size (`fullPicture`, [`ANIME.md`](ANIME.md), "Episode pictures"). In a tab
and on THIS PHONE there is no ffmpeg: an episode whose source gives a picture can be
picked, and the others say NOT YET HERE.

**Which tile.** A novel of volumes and a series of books ask WHICH COVER CHANGES,
the series' or one volume's or book's. A single doujin is one tile, so both its book
and its series are set. Changing a volume's changes the series' only while the series
wears it.

### The cut

The frame is the tile's 2:2.9, the largest that fits, moved along the one side with
room: dragged, by the arrow cells, or by the arrow keys, as it is a slider. Unmoved, a
tall picture is cut from its top and a wide one from its middle. There is no zoom.
`cutBox` gives the box, and both the page's tile and `thumbnail()` read it, so what is
drawn is what is made. `cover_cut` is one number from 0 to 1, NULL for unmoved.

### What comes in

Asked in this order, for a file and for an address alike
(`src/lib/library/picture-bytes.ts`, `keepPicture`):

1. **20 MB**, counted as it arrives. A file comes in pieces of 256 KB, as a backup
   does ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "The upload"): the release's server
   refuses a larger body. One left half way is gone after two minutes.
2. **What it is, by its first bytes**: PNG, JPEG, WebP, AVIF or GIF. Never the name or
   the `content-type`. sharp would read SVG, PDF and camera raw, so nothing else
   reaches it. A web page is told apart, so the reader hears why.
3. **64 million pixels**, read from the head before anything is decoded; the decoder
   has the same limit, for a head that lies.
4. **Whole**: one cut short is refused.

An address is asked through `net-guard.ts`, every redirect included, for 20 seconds,
with its own origin as the referrer. Only its **host** is kept: an address can hold a
key. In a tab it needs the fetcher, or a site that allows browsers, and says so.

### Keeping a picture

`src/lib/server/series-covers.ts`. The folder is the data folder's `cover-pictures/`
(`COVER_PICTURES_DIR`): not `COVER_DIR`, which can be thrown away, and not the
library. **What is kept is made again**, never the bytes that came: upright, the first
frame, 2,400 px on its long side, WebP (PNG in a browser with no WebP encoder). That
also leaves a photo's place and camera behind. **Its name is its content's hash**, so
two series may share one, and no id is in it.

- **A Work's** is kept the same way ([`WORKS.md`](WORKS.md), "Its names and its
  cover"), with the part it was taken from.
- **Until SAVE it belongs to nobody.** `.brought/` says which series it was brought
  for and what it was; SAVE posts the name alone. It is shown, saved and put back only
  for a series that names it or that it was brought for: a name opens no other's.
- **Nothing that replaces a choice deletes one**: the UNDO that wants it back lives in
  a page's memory. `sweepPictures` does, with the nightly backup and after a save of
  covers, and only one that nothing has named for **a week**. A merged show's journal
  and a folder taken out name theirs too, and while an opened library file can be
  undone nothing goes. An UNDO that finds its picture gone says so and puts back the
  rest.
- **It is in the nightly copy** ([`BACKUPS.md`](BACKUPS.md), "Cover pictures") and in a
  library file ([`LIBRARY-FILE.md`](LIBRARY-FILE.md), "The records").

### What keeps a choice

A cover pass asks the choice again at the moment it writes, so a choice made while it
waited for a site stands. Beside the passes:

| When                                             | The choice                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Two series are one (`foldSeries`)                | the later one wins, BACK TO AUTOMATIC included; a page goes to the chapter that stays |
| A folder or a server is taken out and comes back | comes back, a page told by its entry's key                                            |
| GROUP, a move, a fold of editions                | a single's is its book's; a chosen series' stands                                     |
| A take-out, UNFOLD, UNGROUP                      | one book or volume left is one tile again, and wears its own                          |
| GROUP AS ONE SHOW, and its UNGROUP               | the show keeps its first season's; each season has its own back                       |
| The first season leaves a show                   | the show's goes on with the show                                                      |

**A thumbnail's key names what its file holds.** A pass calls a thumbnail fresh, and
reads nothing, when the row's `cover_key` is its source's key, the key the file was
made under (`cover_file_key`, the stamp) is the same, and the file under its id is
there (`fresh`, covers.ts). The stamp is written only where the file is: the pass
renames the new file into place and writes key and stamp in one statement, with
nothing awaited between. So a move that copies a key onto a row without its file
leaves a key the stamp doesn't match, and the pass makes the picture again. A
thumbnail nobody stamped (null) is never fresh.

A pass that can make nothing clears the key. It takes the file and `cover_at` with
it only when the stamp is the key (or the file is gone); a file made under another
key, or under none recorded, stays drawn with no key, until a pass that may ask the
site makes the right one. LINKS' line and NOW on CHANGE COVER read the same `fresh`,
and so does the site's own ladder after ADD (`siteStillWanted`). A row with no key
may still draw its file, so whatever asks whether a series has a cover asks
`cover_at`, never the key (the tile, LINKS and its search order, TMDB, Ranobe, the
edit page); its COVER line says **KEPT UNTIL ITS SOURCE IS ASKED**.

**A picture nobody stamped waits for its site** (`heldForSite`). A drawn file
whose row records no stamp (migration 106's anime, films and shows, a season put
back from a journal written before it) is no proof of its key, and no proof
against it either: it may well be the site's real picture. So while the row has a
site, only a choice, the files or the site's own answer replace it. A site that
doesn't answer leaves the file, `cover_at` and the key as they are, its week
marked, and a later pass asks again; neither the link's cover nor a first page
takes its place, and LINKS' band says **COVER STAYS AS IT IS** for it. A row with
no site isn't held: its link is the only thing that could ever make it.

Two moves of a merged show are known to leave a file under an id that another row's
key would call fresh. Each also leaves that row with no key (`''`), which costs
nothing and keeps the row honest for the readers that read the key alone:

- **The first season leaves a show** (`takeOutSeason`): the next season's row takes
  the show's address, chosen picture and failure mark, but not its key, since its
  file is the next season's own picture.
- **UNGROUP, or any take-out that puts a show's row back** (`restoreAll`): the
  show's row whose live key differs from the one its snapshot puts back keeps the
  show's file (a picture chosen for the show, or the show's poster made over a next
  season's row), so it gets no key. An ordinary merge's show wears its first
  season's key, which is the snapshot's, and nothing changes.

The route's take-out asks a pass for the taken-out season only, and from this
computer's files, so the show handed on draws the next season's picture until a
pass that may ask its site (after an import's scan).

**Where a stamp comes from beside a whole row.** A snapshot put back over a live row
(`restoreSeriesRow`, every UNGROUP and take-out) keeps the live stamp: it says what
the file under that id holds now, and the snapshot what it held then. A snapshot
inserted as a new row (a merge's placeholder, a season put back) brings its own, and
one from a journal written before migration 106 brings none, so that season is made
once more after its UNGROUP. A library file carries neither key nor stamp, and UNDO
of an open leaves both as they are now (`NOW`, `src/lib/library-file/putback.ts`).

**What migration 106 did with the thumbnails already there.** Both known moves are
season merges, and only a video kind merges (`mergeSeasons`). So every other kind's
key was trusted and stamped, and an anime's, a film's or a show's gave up its key,
its file and `cover_at` kept, with no stamp. Each is drawn as before and says **KEPT
UNTIL ITS SOURCE IS ASKED** until a pass that may ask its site gets an answer. That
pass asks the site first (one fetch; an engine `/image/` token that died asks its
source again, `askedAgain`), and only the site's picture replaces the one drawn. A
site that doesn't answer costs the series nothing but the ask: its picture stays,
its week is marked, and the next pass after the week asks again (a picture nobody
stamped waits for its site, above). Without that rule the link would come next in
the chain, and every linked anime whose old address no longer serves, or whose
engine was down at that pass, would have lost its picture to the link's cover for
good. Marking every thumbnail unstamped would have asked every one again (6,511 in
the library measured above), the files' locally and every site's and link's by a
fetch. This is the end of the shows whose first season was taken out before
`takeOutSeason` cleared the key: their key went at the migration, and a pass whose
site answers makes the show's picture over the next season's.

**What it can't prove.** A move on a kind that isn't video, before the migration,
that nobody has found is trusted, since nothing recorded it. A series switched from
a video kind to another after such a take-out was stamped as trusted. And a writer
added later that copies a whole row, stamp included, without its file, still lies:
the four whole-row writers (`restoreSeriesRow`, the snapshot inserts, a placeholder,
UNDO of an open) are all of them today.

An anime's `poster.jpg` in its download folder is written once, from the cover of
then, and a later choice doesn't change it.

### The reader's page menu

A long press on a page picks it as a cover. The first page is often wrong: an
advertisement, a scanlator's credits, a table of contents.

**Where:** in the image reader, a long press (450ms without moving, a
finger, or the left button held on desktop) on the page itself: the page
under the finger, in the strip too, and the pressed half of a spread. The
release that follows turns nothing, and the right button still turns back.
On the series screen, a long press on a cell of the PAGES grid, which also
marks the chosen page with a COVER corner. The corner is drawn at once, before
the workstation answers; a choice it did not store keeps its corner, with the
app's RETRY and PUT BACK band, and an UNDO it did not store says **COVER NOT
PUT BACK**, whose LEAVE IT draws the stored choice again.

**The menu** (`PageMenu.svelte`): the pressed page keeps its light, ringed in
the accent with its number in the corner, the rest under a scrim that takes
every tap; ✕, the scrim or Esc close it. On a TV it is the 420px panel from the
right that every sheet is, framed in ink rather than the accent, and it is
opened by **OK held or MENU** for the page in the middle of the screen, with
the pad walking its rows ([`TV.md`](TV.md)). A preview shows the page as a tile
would crop it (in the reader). One row per thing the page can become, each
saying where that cover comes from now (`menuRows`,
`src/lib/library/cover-menu.ts`):

| Reading                   | Rows                                                            |
| ------------------------- | --------------------------------------------------------------- |
| A single doujin           | **COVER**: the book and its series are one tile.                |
| A book in a series        | **BOOK** (its tile in BOOKS) and **SERIES** (the series' tile). |
| A manga or manhwa chapter | **SERIES**: a chapter has no tile.                              |

Over a kept picture a row says what that is (`NOW A PICTURE OF YOURS · CHOSEN`). A row whose cover is already this page says **✓ THIS PAGE**, names what
automatic would give, and offers **BACK TO AUTOMATIC**. A chosen series cover
names its chapter when it's another chapter's page ("NOW CH. 3 · P. 14 ·
CHOSEN"). The meta line of a manga carries the chapter and its place
("MANHWA · CH. 88 · 88 OF 120"), because a chapter's number is not always its
place. Offline the menu still opens, its rows dimmed, with **○ OFFLINE ·
COVERS NEED THE WORKSTATION**: no cover choice is queued. The image reader's
menu also keeps a page as a highlight, and offline that row stays pressable
where a highlight may wait on the device (a public series, reveal off), the
line unchanged; where it may not (a hidden series, reveal), the row is dimmed
too and the line is **○ OFFLINE · HIGHLIGHTS AND COVERS NEED THE
WORKSTATION** ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "A page kept offline").

**What it stores:** `POST /api/covers` sets a book's `entries.cover_page` and
a series' `cover_entry` and `cover_page` (migration 23), answers with the whole
choice that was there, a kept picture and its cut included, and remakes the series' thumbnail before answering. A single sets
both. **UNDO** is the same call with the answer: the reader's band (**BOOK
COVER · P. 14 / SUMMER AFTERNOON · WAS P. 1, AUTOMATIC**) stays 6 seconds,
until the next turn or scroll, or until the controls open. A save that
fails goes to the app's own RETRY / PUT BACK band. The layout draws no save
band under `/read`, so the reader's shows on the next screen out: while the
reader is up, an UNDO that was not stored leaves the undone choice drawn,
its COVER NOT PUT BACK band's LEAVE IT is pressed once the reader is gone and
has nothing of it to redraw, and the reader opened again draws what the
workstation has. On the series screen the
band is the screen's own Band, under the PAGES head, not pinned to the foot
as the reader's is: the series screen scrolls, and its bands sit at the top of
what they're about.

## Limits

- **No zoom in the cut**, and no picture larger than 2,400 px is kept.
- **No page menu in the text reader**: a novel's cover is its EPUB's.
- **A restart drops a new series' tries** ("Right after ADD"). They are timers
  in memory, so a restart within the hour after ADD (or a dev server's module
  reload, or closing a tab of the web edition) ends them, and the series waits
  out its week from the last failure, as before they existed. A column would
  keep them, but `series.added_at` can't tell a series just added from an
  import's old date.

## On older browsers

`Cover` sets its width outright (`width: 100%`) instead of leaving it to the
flex column it sits in, and falls back to a padding of the ratio's height where
`aspect-ratio` isn't supported. The Xiaomi Pad 5's browser gives a cover
stretched by its parent no height from the ratio: without this every tile in
the library lost its cover and its badges sat on the title, while desktop
Chromium, and the Pixel and tablet emulations, drew them all. A cover that
shows on the desktop and is missing on one device is a layout question before
it's an image one: look at the tile's height first.

**A wrapper round a cover says its width too.** In the library's tile the cover
sits in `.stk` and `.face`, and a block that is only stretched by the button's
flex column is the same trap one level up: with no width of their own, Chromium
112, 115, 120, 127 and 131 drew every cover in the library at 0 x 0 (136, 141 and
160 drew them all), while the series screen, whose cover has no such wrapper, was
fine. `tests/cover-width.spec.ts` holds the widths, because the suites' own
Chromium is too new to show the fault. To see it, run the page in an old build:
Playwright's Chromium 1148 is version 131.
