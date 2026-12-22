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
a new thumbnail, and an unchanged one costs nothing. `cover_at` is when it was
made, and the version in its URL (`/api/series/<id>/cover?v=<cover_at>`,
`private`, `immutable`). Hidden means hidden: a hidden series' cover is a 404
while reveal is off.

A fetch that fails (a 403, a timeout, a site that's gone) is remembered in
`cover_failed_at` and not tried again for a week. In a tab, a fetch the browser
itself refused (no fetcher, no network) is not remembered: the next pass asks
again. The first page stands in meanwhile, if there is one.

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
marks the chosen page with a COVER corner.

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
fails goes to the app's own RETRY / PUT BACK band. On the series screen the
band is the screen's own Band, under the PAGES head, not pinned to the foot
as the reader's is: the series screen scrolls, and its bands sit at the top of
what they're about.

## Limits

- **No zoom in the cut**, and no picture larger than 2,400 px is kept.
- **No page menu in the text reader**: a novel's cover is its EPUB's.

## On older browsers

`Cover` sets its width outright (`width: 100%`) instead of leaving it to the
flex column it sits in, and falls back to a padding of the ratio's height where
`aspect-ratio` isn't supported. The Xiaomi Pad 5's browser gives a cover
stretched by its parent no height from the ratio: without this every tile in
the library lost its cover and its badges sat on the title, while desktop
Chromium, and the Pixel and tablet emulations, drew them all. A cover that
shows on the desktop and is missing on one device is a layout question before
it's an image one: look at the tile's height first.
