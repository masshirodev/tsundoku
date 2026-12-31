# Import formats

The shapes of the files each importer reads, measured from real data copied
off an Android phone (Mihon, Hentoid, Moon+ Reader). A tablet library of about
166 GB in the same apps uses the same layouts. **The Aniyomi and LNReader
sections are not measured**: no backup of either app was at hand, and each
says where its numbers and names come from instead. What each importer makes of
them is in [`IMPORT.md`](IMPORT.md) and the documents it lists.

The samples are copyrighted and partly explicit. **They stay outside the
repository and are never committed.** Test fixtures are synthesised from the
shapes below, with invented titles.

## Mihon

Root: `<shared storage>/Mihon/` — `downloads/` and `autobackup/`.

### Downloads

```
downloads/<Source> (<LANG>)/<Series title>/<Chapter>.cbz
```

- One CBZ per chapter. Seen: `Asura Scans (EN)`, `Weeb Central (EN)`.
- Chapter file names are not a reliable number: `Chapter 98 - The Long Road.cbz`
  on one source, `Unknown_Chapter 32_f662bf.cbz` on another (scanlator, number,
  hash suffix). Parse the number from `ComicInfo.xml`, not the name.
- Characters Android cannot store are replaced: `Title: Subtitle` becomes
  `Title_ Subtitle`. The display title comes from `ComicInfo.xml`.
- Image names inside the archive are not a contiguous sequence
  (`002__001.jpg`, `003__001.jpg`, `002__002.jpg`, …). Order by natural sort of
  the name, which is what Mihon itself does, and verify against a real chapter.
- **`ComicInfo.xml` is present** and carries `Title`, `Series`, `Number`,
  `Summary`, `Genre` (comma-separated), `Web` (chapter URL), plus Mihon
  extensions `ty:PublishingStatusTachiyomi` and `mh:SourceMihon`. Writer and
  Penciller are `_` when unknown — treat `_` as empty.
- `.nomedia` files are noise.

### Backup (`autobackup/*.tachibk`)

Gzip-compressed protobuf (~1.7 MB compressed, ~6.9 MB raw). Holds the library
(series with URL, title, author, artist, description, genres, cover URL),
**every chapter known to the source, with read state and last page**,
categories, and history. It is the only place read progress for downloaded
series lives, and the only record of series followed but not downloaded.

Decode with Mihon's published `Backup` proto schema. Categories are read as a
rating scale with "+" twins for adult series, so they become ratings, shelves
and hiding, not plain tags.
[`IMPORT-MIHON.md`](IMPORT-MIHON.md) has the mapping and every other rule.

## Aniyomi (not measured)

**Nothing here was checked against a real Aniyomi backup or Aniyomi's
source.** Each line says where it comes from.

### Backup (`.tachibk`, chosen on OPEN A FILE)

Gzip-compressed protobuf, as Mihon's: Aniyomi is a fork of Mihon.

- **Fields 1, 2 and 101**: manga, categories and sources, Mihon's schema as
  `mihon-backup.ts` reads it (checked on a real Mihon backup).
- **Fields 3, 4, 102 and 103**: anime, anime categories, and anime sources.
  These four numbers are the ones the repository already named as Aniyomi's
  (`ANIYOMI_FIELDS`); which of 102 and 103 holds names is not known, so both
  are read alike, and an entry is kept only with both a name and an id.
- **An anime, assumed to mirror a manga number for number**: its episodes at
  16, its categories (orders of the anime categories, never the manga's) at
  17, its trackers at 18, its history at 104.
- **An episode, assumed to mirror a chapter**: URL 1, name 2, scanlator 3,
  seen 4 (where Mihon has read), bookmark 5, the place watched 6 (where Mihon
  has the last page), fetched 7, uploaded 8, the number 9 as a 32-bit float,
  the source's order 10 (0 the newest).
- **The place watched is taken to be milliseconds**, from the planning read's
  recollection of Aniyomi, not from a file.

[`IMPORT-ANIYOMI.md`](IMPORT-ANIYOMI.md) has the mapping and every rule.

## LNReader (not measured)

**Nothing here was seen.** No LNReader backup, schema or source was at hand;
every name is the planning read's recollection of LNReader.

### Backup (`.zip`, chosen on OPEN A FILE)

A zip of JSON:

```
Version.json                     ← present; its contents are not read
Category.json                    ← [{ id, name, sort, novelIds }]
Setting.json                     ← not read
NovelAndChapters/<novel id>.json ← one novel each, with its chapters
```

- **A novel** is LNReader's novel row: `id`, `path`, `pluginId`, `name`,
  `cover`, `summary`, `author`, `artist`, `status`, `genres` (one
  comma-separated string), `inLibrary`, `isLocal`, and its `chapters`.
- **A chapter**: `path`, `name`, `releaseTime`, `readTime`, `bookmark`,
  `unread`, `chapterNumber`, `progress`, `position`.
- **A category names its novels by LNReader's own `id`**, not by path, and
  there is a built-in default one every uncategorised novel sits in.
- Booleans may be SQLite's `0` and `1`; `readTime` may be SQLite's
  `YYYY-MM-DD HH:MM:SS`.
- The app may hand over a folder holding a data zip and a download zip
  rather than one file.

These are close to the shapes tsundoku already reads from LNReader's plugins
(`LnNovel`, `LnChapter`), which is all that backs them.
[`IMPORT-LNREADER.md`](IMPORT-LNREADER.md) has the mapping and every rule.

## Hentoid

Root: `<shared storage>/H/.Hentoid/` (the user-chosen `H` folder).

```
.Hentoid/<site folder>/<artist> - <title> - [<site id>]/
    01.webp 02.webp …        (or 0001.jpg …)
    contentV2.json
```

- Site folders seen: `nhentai`, `nhentai1`, `nhentai2`, `nhentai3`,
  `Hentai2Read`. The numbered ones are Hentoid's own overflow split, not
  different sites — the site is `contentV2.json`'s `site` field.
- Folder names are truncated and sometimes have an empty artist
  (` - Title - [id]`). Never parse them; read the JSON.
- Loose images, not archives.

`contentV2.json`, per book:

| Field                                                       | Use                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------ |
| `title`, `site`, `url`                                      | title; `source` tag; provenance                        |
| `attributes.{TAG,ARTIST,CIRCLE,…}`                          | namespaced tags (`artist:`, `circle:`, `language:`, …) |
| `attributes.LANGUAGE`                                       | includes the pseudo-language `translated`; keep as tag |
| **`favourite`**                                             | → favourite                                            |
| **`rating`** (0 = unrated)                                  | → rating, as is: 0 is unrated here too                 |
| `reads`, `lastReadDate`, `lastReadPageIndex`, `completed`   | → progress                                             |
| `imageFiles[]` (`order`, `name`, `isCover`, `chapterOrder`) | page order; `isCover` is the thumb, not a page         |
| `chapters[]`                                                | present on multi-chapter sources (Hentai2Read)         |
| `downloadDate`                                              | added-at                                               |

Other files in `.Hentoid/`: `queue.json`, `bookmarks.json` (search bookmarks,
not books), and logs. None are imported.

## EPUB

Seen under `Books/MoonReader/` and `Documents/Library/` — including
WebToEpub-style web-novel compilations (`<Title> c1-591.epub`). Standard
OPF + NCX, images under `OEBPS/Images`. Moon+ Reader keeps its positions in its
own database, which is not reachable from shared storage; text progress starts
fresh.

## Loose comics

Every `.cbr`, `.cbz`, `.cb7`, `.cbt` and `.pdf` under the library folder's
`Library/` (or `Books/`), at any depth, beside the EPUBs there, which [`IMPORT-EPUB.md`](IMPORT-EPUB.md)
takes. The self-hosted scan only: `src/lib/server/import/comics.ts`. What a
name says, the volume beside a chapter, its label and the walk below are
`src/lib/import/comic-places.ts`, which a tab's plain folder shares ("A plain
folder of comics").

- **One file is one volume**, and the files of one folder that say one name
  are one series. What comes before the volume, the chapter or the number is
  the series, and what comes after is that volume's own name: `The Long Ferry
v01 - Ash (1991) (digital).cbr` and `The Long Ferry v02 - Wake.cbz` are Vol. 1
  and Vol. 2 of The Long Ferry. What is in brackets says nothing, and a year
  standing alone is part of the name. A name with a chapter in it (`c011`,
  `Chapter 12`) is that chapter. With no number at all the file is a series
  of its own.
- **A name with both a volume and a chapter** (`Night Ledger v02 c011.cbz`,
  `Vol. 3 Chapter 4`) is that chapter of that volume, labelled `Vol. 2 Ch. 11`.
  So is a file whose ComicInfo.xml gives the volume beside a chapter (below):
  a plain `nl-b.cbz` with `<Volume>1</Volume>` and `<Number>1</Number>` is
  `Vol. 1 Ch. 1`, and `Night Ledger - Chapter 1.cbz` with `<Volume>2</Volume>`
  is `Vol. 2 Ch. 1`.
  The label is where the volume is kept: `entries.volume` is a grouped book's
  title ([`BOOKS.md`](BOOKS.md)), and a comic carrying one would draw as a book's
  volume. It is written with nothing between the two because that is the form
  Ranobe's chapter reading knows (`comicChapterOf`, [`RANOBE.md`](RANOBE.md),
  "Comics"): a comic linked to a Ranobe work maps each entry to the work's
  chapter by its label, and `Vol. 2 · Ch. 11` would map to none.
  A comic whose numbers restart in each volume (`v01 c001`, `v01 c002`,
  `v02 c001`) is the exception: a number two volumes share is not the work's
  chapter, so `Vol. 1 Ch. 1` and `Vol. 2 Ch. 1` map to none and the series
  sends only `Vol. 1 Ch. 2`.
- **Places.** A file's number is its place while no two files of the series
  share one, so chapters numbered on across volumes (`v01 c010`, `v02 c011`)
  stay at 10 and 11. When two do share one (`v01 c001` and `v02 c001`, or two
  ComicInfo `Number`s alike), the series is walked in volume order, then by
  number, then by name (a file naming no volume after those that do, one with no
  number last), and each file keeps its number while that moves forward, else
  takes one past the place before it: `v01 c001`, `v01 c002`, `v02 c001` are 1,
  2, 3. So a file added later (`v03 c010` beside the two above) lands after
  them, at 12. The walk has a cost: two copies of one chapter (`c003` and
  `c003 [b]`, in one volume or both naming none) take two places, and every file
  after them moves up one: `c001`…`c005` with a second `c003` are 1 to 6, not 1, 2, 3,
  3, 4, 5. Neither copy is then shadowed as a duplicate (duplicates are told by
  a shared place), and a tracker is sent the furthest place read, so reading
  `Ch. 5` sends 6, which the catalogue keeps.
- **A rescan writes each file's label and place again** from the plan, so a
  library scanned before a chapter kept its volume gets both at its next
  scan: `v01 c001` and `v02 c001`, both `Ch. 1` at 1 with one of them shadowed,
  become `Vol. 1 Ch. 1` at 1 and `Vol. 2 Ch. 1` at 3 (`Vol. 1 Ch. 2` at 2),
  and the scan's duplicate pass at its end brings back the one that no longer
  shares a place. A file added in the middle of a walked series (`v01 c003`
  beside `v01 c001`, `v01 c002` and `v02 c001` at 1, 2 and 3) takes 3 and moves
  `v02 c001` on to 4, where it would share 3 and one of the two would be
  shadowed. A label ComicInfo's `<Volume>` gives reaches a file scanned before
  it was read the same way. Read state never moves: what an earlier duplicate
  pass carried from a shadowed copy onto the one standing for it (read, last
  opened, the page) stays where it is, since nothing tells which it was.
  **Only where the places are the plan's**: in a series whose own key is the
  comic's and whose kind collapses copies (`placedByPlan`,
  `src/lib/server/import/write.ts`). A comic grouped since keeps the place
  GROUP gave it among the other books, and one taken out keeps TAKE OUT's; a
  series made a kind of books keeps the order ORDER, TAKE OUT or a book's
  DELETE gave it. A place that moved sends nothing at the scan. A tracker is
  sent the furthest place read when the next chapter is finished, so
  `Vol. 2 Ch. 1` read at 1 and moved to 3 sends 3 then, and a place moved down
  never lowers what the catalogue has. Ranobe maps by label, and `Ch. 1` and
  `Vol. 2 Ch. 1` both read as chapter 1, so in one series neither maps ("A
  name with both", above).
- **`ComicInfo.xml`** in a CBZ, a 7z or a tar gives the series and the number
  before the name does, the kind (its genres) and the summary. A RAR's isn't
  read, so neither is a CBR's volume.
- **ComicInfo's `<Volume>`** is the file's volume when its name gives none,
  and only beside a chapter: the name's (`c011`, `Chapter 12`), or ComicInfo's
  own `<Number>`, which is then that volume's chapter rather than a volume
  (`<Number>3</Number>` alone is still `Vol. 3`). The volume then labels the
  file (`Vol. 1 Ch. 1`) and orders it in the walk ("Places"), so two files
  whose `Number`s are alike take their volumes' order, not their names'.
  **A name that gives a volume is never read for ComicInfo's**, so the two
  never disagree (`Night Ledger v02 c001.cbz` with `<Volume>5</Volume>` is
  `Vol. 2 Ch. 1`): the name is what labels said before ComicInfo's was read,
  and a wrong volume is put right by renaming the file, never by editing the
  XML inside it. A volume file stays a volume: `Night Ledger v03.cbz` with
  `<Volume>3</Volume>` and `<Number>3</Number>` is `Vol. 3`, not
  `Vol. 3 Ch. 3`, which Ranobe would read as chapter 3. **A year
  or a negative number is no volume**: the schema's default is -1, and taggers of
  western comics often write the run's first year there
  (`<Volume>2016</Volume>`), which would label a whole run `Vol. 2016 Ch. 7`,
  as a year standing alone in a name is no number either. Such a file is
  labelled as if `<Volume>` were not there (`<Number>7</Number>` is `Vol. 7`).
- **The kind** is what `kindOf` says of the genres, which without any is the
  registry's plain comic kind. No kind is a western comic's own, so a series
  with no genres is set to read **left to right**; DIRECTION on its screen
  changes it.
- **The key** is `comic:<folder>//<name, in small letters>` and a volume's is
  `<key>#<file name>`, so the same files again change nothing. An EPUB's is
  `epub:`: a CBZ and an EPUB of one name are two series.
- **A file that went** is left as it was, as an EPUB is: its entry is neither
  marked nor deleted, and keeps its label and its read state. A rescan places
  the other files around it, never onto its place: once the plan no longer
  names every entry, the whole series is walked as one, an entry whose file
  went read back from the number its label carries and the volume its label
  or file name gives (`heldPlace`, `comic-places.ts`). So it keeps a place of
  its own: where it was, unless a file added before it moves it on as it moves
  the others, or it shared a place in a library scanned before volumes were
  kept. **The cost:** nothing marks a loose comic gone, so a file replaced
  under another name (`v01 c002.cbz` by `v01 c002 (HQ).cbz`) can't be told
  from a second copy: the two take two places, the gone one is still listed,
  and every file after them moves up one, as two copies do ("Places"). A
  tab's RESCAN marks what went and so keeps a replaced file at its
  replacement's place ("A plain folder of comics").

### A CBR

RAR has no small reader, and a solid one can't give its tenth page without the
nine before it. So a CBR is unpacked once to a cache and read from there:

- **On a computer, by `bsdtar`** (libarchive's; Arch's `libarchive`, Debian's
  `libarchive-tools`), in a process of its own (`src/lib/server/rar.ts`).
  `BSDTAR` names another one.
- **In the web edition, on THIS PHONE, and on a computer with no `bsdtar`**
  (Windows ships none under that name), by the decoder a 7z is read with,
  libarchive compiled to WebAssembly ("A 7z or a tar", below): neither a tab
  nor the phone can start a program. On a computer it is the fallback only:
  `bsdtar` missing is the one failure that falls back, so a file `bsdtar` read
  and refused is not read again another way. Both read RAR 4 and RAR 5.

`bsdtar` stays first on a computer: it runs in a process beside the server,
where the decoder shares the server's one thread.

**A comic is read as what it is, not what it is called**, by the scan, the
reader and the cover alike: a ZIP called `.cbr`, which many are, is read as the
ZIP it is, a RAR called `.cbz` is unpacked as a CBR is, a 7z called `.cbz`
as a 7z is, and a PDF called `.cbz` as a PDF is ("A PDF", below). Its first
kilobyte decides (`src/lib/server/archive/format.ts`).

- **The archive is not trusted.** `bsdtar` is started with no shell, on an
  absolute path, only for a file that starts as a RAR does, and **writes no
  file**: it turns the archive into a tar on its output, and tsundoku writes the
  pictures in it under numbers. No name of the archive's reaches the disk.
- **Limits:** five minutes, 5,000 pages and 2 GB unpacked. Past one it is
  refused, and nothing of it stays. The decoder holds the file in its own
  memory, which stops at 2 GB, so in a tab and on THIS PHONE that is the
  largest CBR too ("A 7z or a tar", below, has what was measured).
- **The cache** is `comics/` in the covers folder, a folder a comic, named by
  its path, size and date, so a changed file is unpacked again. It is kept
  under 4 GB: after each comic unpacked the ones opened longest ago go. In a
  tab, whose files can't be dated again, it is the ones unpacked longest ago.
  It can be deleted at any time.
- **In a tab and on THIS PHONE the cache keeps at most half its room**, and
  never past 4 GB (`cacheLimit`). Its room is what it holds now and what the
  browser's share has free past the library's reserve
  ([`DOWNLOADS.md`](DOWNLOADS.md), "A full device waits"): the share holds the
  library, any folder copied in and the chapters kept as well, and a phone's
  is small, so the other half is left to them. The browser's estimate is
  read again after each comic unpacked. It is rounded, so it can be wrong
  either way: too high, the reserve takes it, and a page that still finds no
  room is said as the share being full (below); too low, a comic is let go
  early and unpacked again when it is opened. With a fixed 1 GB, as it was,
  a scan of more than that unpacked the first archives again for their
  covers, and downloaded them again from a cloud folder: twelve 100 MB 7z
  were unpacked 24 times, and now 12
  ([`WEB-CLOUD.md`](WEB-CLOUD.md), "The mount").
- **A CBR that is damaged, locked or past a limit**, by whichever read it, is
  listed and its file is here. The scan counts it as failed and logs why, the
  pages it was known to have are kept, and opening it says why (`THIS CBR IS
LOCKED WITH A PASSWORD…`); a picked folder names it as NOT READ.
- **A CBR the decoder couldn't read from its file is not called damaged.** A
  failure before the decode begins says nothing of the archive: the file's
  open, its size, any of its 4 MB reads, or the decoder's own start (its
  WebAssembly not compiling or not starting). In a tab that is THIS PHONE's
  bridge for a file moved off the phone, a picked file changed since the
  folder was read, a cloud range that failed, or the browser's. A picked
  folder names it `COULDN’T BE READ JUST NOW · RESCAN TO TRY AGAIN`
  whichever read fails, the scan's first one included: the look at its first
  kilobyte that tells its format, which a file changed, gone, or behind a
  cloud sign-in that ran out fails before any decoder reads it (a read
  failing with `EIO`, `ENOENT` or `EACCES`, which is also what a CBZ's own
  reads say then). Opening it says `THIS CBR COULDN’T BE READ JUST NOW: …`
  (that it may have moved or changed, or that where it is kept isn't
  answering, and to try again or RESCAN) only when the failure comes after
  that look: a read failing part-way, the decoder not starting. One whose
  look fails leaves the reader nothing to show, as before. One word covers
  them all, since none is the archive's fault and each is mended by trying
  again once its cause is gone. A decoder that would never start is refused
  at once, never left waiting: the next comic is read as usual.
- **Its ComicInfo.xml is not read**, by either: `bsdtar` counts the pages from
  the headers alone, so the decoder leaves it too, and one file has one title
  on every edition.

**Limits.** The cover unpacks the first volume whole. A RAR cut short at the
end of a member reads as a shorter comic, by `bsdtar` and the decoder alike:
the format has no count of its members to check against. A RAR 5 with a
password stops at its first header in the decoder, and is said locked.

Tests: `tests/rar.spec.ts` (`bsdtar`), `tests/archive.spec.ts` (the decoder: RAR 4
and RAR 5, locked, cut short, a file whose open, size or read fails, a
decoder that doesn't compile or start, what the cache keeps from the
room it is given, and no page renamed that the reading order leaves where it
is), `tests/comics-import-db.spec.ts` (the
fallback, and both failing), `tests/folder-import-db.spec.ts` (one a read
fails is named so, and read at the next RESCAN), and `web/tests/folder.e2e.ts`
for a page that draws in a tab. Their archives are written by hand
(`tests/fixtures/formats/rar.ts`), with stored members: nothing free makes a
RAR, and compressed ones can't be made here.

### A 7z or a tar

A `.cb7` (or `.7z`) and a `.cbt` are read in **every edition**, the web
edition and THIS PHONE included, by libarchive compiled to WebAssembly
(`libarchive-wasm`, its libarchive 3.7.7 built with zlib, liblzma and bz2lib):
`src/lib/server/archive/libarchive.ts`. Nothing is started, so there is no
program to install. In a tab its WebAssembly is carried inside the server
worker's own code, as a `data:` URL in a chunk loaded only when an archive is
unpacked (`libarchive-web.ts`), which the service worker keeps with the rest
of that code: a file under `/_app/immutable/assets/` it would not keep, and
offline the decoder would not be there. pdf.js' picture decoders are carried
the same way ("A PDF", below). The archive is unpacked once to the cache a CBR's goes to,
under the same limits, and read from there; its ComicInfo.xml, at its top, is
read as a CBZ's is.

- **What reads:** 7z stored, LZMA, LZMA2, PPMd, BZip2 and Deflate, each tried
  with a file bsdtar wrote; a ustar or GNU tar, long names included.
- **The archive is not trusted.** Only regular files are read: a link or a
  folder is passed over. A page is written under a number, never under the
  archive's name for it, so `../` and `/` in a name reach nothing.
- **Limits**, those of a CBR (five minutes, 5,000 pages, 2 GB), counted as the
  decoder decodes, every member included: a member that isn't a page is
  decoded all the same, so it counts. The decoder reads the file from its
  own memory, which stops at 2 GB, so a file that large is refused before it
  is read. The file goes into that memory straight from its file handle, 4 MB
  at a time, never whole into a copy beside it, so while it decodes it is held
  once, not twice. A CBR read by the decoder is read the same way.
  Measured in a tab with stored archives of made-up pages, 256 MB to just
  under 2 GB: Chromium and Firefox each read a 7z and a CBR of 2,139 MB (130
  pages, the last one drawn), in 34 s and 32 s in Chromium, 53 s and 56 s in
  Firefox. With the second copy (the whole file read into a buffer beside the
  decoder's memory, as it was) the same files read on a desktop too. What
  dropping it saves is known only as an upper bound, from one run each: the
  summed RSS of every headless browser on the box (other programs' included,
  and a page two processes share counted twice) peaked at about 6.0 GB
  (Chromium) and 5.7 GB (Firefox) with the copy, and 2.8 GB and 3.8 GB
  without it. Chromium's two runs read the same 1 to 2 GB archives; Firefox's
  "with" read only the two 2,139 MB ones, and its "without" its whole ladder
  from 256 MB, so those two are not of the same reads. A phone, where the copy
  decides, is not measured.
- **A tab's scan of an archive spends its time in the browser's storage, not
  the decoder.** Twenty stored RAR 5s of twenty made-up pages each (122 MB),
  in a persistent profile, timed inside the server worker: Chromium scanned
  them in 19 to 21 s and Firefox in 60 to 63 s. The decode was 0.1 to 0.2 s of
  that in both, the file's 4 MB reads 0.3 s, the hand-offs between slices
  0.03 to 0.27 s and the decoder's start 0.05 to 0.24 s. The rest is a page's
  keeping, each page a file of its own in the site's storage and a row in its
  table of files: per page, making the file and its handle took 1.6 ms in
  Chromium and 39 ms in Firefox, writing it out 8 ms in both, closing it 0.6
  and 22 ms, and its row (a SQLite statement written on its own) 15 and 31 ms.
  The pages were then renamed into reading order, a statement each, 5.6 s and
  12 s of a scan; now each page is written where it belongs, and only the
  pages the order moves are renamed, so a scan of the same twenty takes 12 s
  in Chromium and 45 to 50 s in Firefox. What is left of the gap is the
  browsers' own storage (a file, its handle and its close, and SQLite's
  writes, slower in Firefox), and one file and one row a page.
- **A share with no room left for the pages**, a full one or a private
  window's small one, refuses a page's write: its bytes (`ENOSPC`), or the
  row that names them (SQLite's `SQLITE_IOERR` in the browser's pool, which
  web/fs-store.js says as `ENOSPC` too). The scan then goes on, the archive is
  listed NOT READ as
  `NO ROOM LEFT TO KEEP ITS PAGES · FREE SOME SPACE, THEN RESCAN`, and opening
  it says `THERE IS NO ROOM LEFT HERE TO KEEP THIS 7Z’S PAGES: …`. Its own
  words, not `TOO LARGE TO OPEN`: a small archive in a full share meets it
  too, and it reads once there is room. Nothing of it is kept: the page
  refused is let go, then the rest of what it wrote, so the library's next
  writes find that room. Measured in Chromium with its quota made small (a
  256 MB and a 1.5 GB 7z): the refusal came at a page's row, and the scan
  ended in 4 and 10 s. An earlier measurement saw a private window's refusal
  leave the scan unended; that did not come back, and a share that stays
  full past the archive's own pages refuses every write the library makes,
  archive or not. A PDF's drawn page refused the same way says the same
  words when it is opened. Nothing is asked of `navigator.storage.estimate()`
  before unpacking: an archive's unpacked size is its headers' word, and the
  estimate is rounded, so a check could only refuse what clearly won't fit,
  and a write can still find the share full.
- **It shares the server's one thread**, which answers every screen, so it
  decodes a megabyte at a time and gives the thread back whenever a slice has
  run 20 ms.
- **In a tab and on THIS PHONE, each page goes to a file of its own** in the
  browser's storage, written through a file handle (`writeWhole`,
  `src/lib/server/archive/cache.ts`), never `writeFile`, which there puts a
  file's bytes in a row of a SQLite table, written on the server worker's one
  thread. Measured in Chromium on a 7z of 230 MB of pages: 156 s to scan, one
  request held 138 s, through `writeFile`; 4.5 s, no request held past 0.34 s,
  through a handle. A CBR's pages and a PDF's drawn ones are written the same
  way.
- **Refused, and why:** one cut short or damaged (a 7z cut short loses its
  header, which is at its end), one locked with a password (none is asked),
  one past a limit. The scan counts it as failed, opening it says why with the
  format's word (`THIS 7Z DOESN’T OPEN: …`), and a picked folder lists it as
  NOT READ with that why. One whose file couldn't be read, or whose decoder
  didn't start, is not damaged: a picked folder lists it as
  `COULDN’T BE READ JUST NOW`, and opening it says
  `THIS 7Z COULDN’T BE READ JUST NOW…` when the read failed past the look at
  its format, as a CBR does ("A CBR", above).

Tests: `tests/archive.spec.ts` (every method, the tar, hostile names, cut short,
each limit, a stop mid-archive, a page's write refused for room),
`tests/comics-import-db.spec.ts`, `tests/folder-import-db.spec.ts` (a scan
whose archive the storage has no room for ends, and names it),
`tests/web/kept-files.spec.ts` (a refused row said as `ENOSPC`), and
`web/tests/folder.e2e.ts` for a page that draws in a tab, and for a share made
small in Chromium. The archives are made by `tests/fixtures/formats/make.ts`
(its README says what each is).

### A PDF

A `.pdf` is read **in the web edition and on THIS PHONE**, from a picked folder
and from a cloud folder, and **on a computer** from `Library/` ("Loose
comics", above) when every page of it is a picture, by the same rule
([`PARITY.md`](PARITY.md), PDF). Unlike an archive it is never unpacked whole: each page is served as it
is asked for (`src/lib/server/archive/pdf.ts`).

**The picture rule.** Most comic PDFs are scans: each page is one JPEG and
nothing else. Such a page is served **as its JPEG's own bytes**, read out of
the file unchanged each time it is asked for, so it is exactly as sharp as the
scan, costs no drawing and is never copied.
A page is taken only when those bytes are exactly what the page shows:

- its content draws one image and nothing else (saves, restores, matrices and
  marked content only: no text, no shapes, no second picture);
- the image is a JPEG alone (`DCTDecode`, no other filter), 8 bits a colour,
  grey or RGB (an ICC profile of 1 or 3 components counts), with no mask, no
  soft mask, no `Decode` array and no `DecodeParms` (a `/ColorTransform`
  changes how the PDF decodes the JPEG, and a browser doesn't read it), and its
  frame says the size the PDF does;
- its EXIF, if it has one, says it is upright (Orientation 1): a browser turns
  a JPEG by it and a PDF's page never does, so a turned one, or one whose
  orientation can't be told from its first 64 KiB, is drawn instead;
- it lies over the whole page (the CropBox, else the MediaBox), upright and
  unstretched, each edge within a point of the page's;
- the page has no `/Rotate` and no annotation that draws itself.

Any other page **is drawn** in a tab, by pdf.js (`pdfjs-dist`,
`src/lib/server/archive/pdf-draw.ts`), at 2 pixels a point (144 dots an inch),
its longer side at most 16,384 pixels, on white, **the first time it is asked
for**, and kept in the cache a CBR's goes to, as WebP where the browser writes
it (Chromium and Firefox both do), else PNG; it is served from there after.
One PDF can hold both kinds of page. A page's size is known without drawing
it, so the reader lays out every page at once, and a scan, or a cover, draws
nothing it doesn't show.

- **pdf.js runs inside the tab's server worker** and starts no worker of its
  own; it is told not to `eval`, to load no font face (a page's fonts are drawn
  from its own outlines) and no system font, and nothing of it is imported on a
  computer, whose release would otherwise ship its optional native canvas for
  every platform (doc/DISTRIBUTION.md, "Licences").
- **The file is read by offset**, never whole: the trailer, the
  cross-references (tables and streams, object streams, `/Prev` chains), the
  page tree, each page's content and its picture's dictionary, once a file
  while it is the same. pdf.js, when a page has to be drawn, reads the file
  by range too, from a handle kept open while it holds the document, and
  only what that page needs (its `disableAutoFetch`): the trailer, the
  cross-references, the page and its picture, in 64 KB pieces. It keeps what
  it has read, and lets it go, and the handle, a minute after the last job in
  it ends (a page drawn, or an encrypted file measured), never while another
  is in it: a job whose time ran out may still be at its page when the next
  one on the same file starts, and the two share the document. A read that
  fails (a picked file changed or gone, a cloud range refused, THIS PHONE's
  bridge for a file moved off the phone) refuses the page at once as
  `THIS PDF COULDN’T BE READ JUST NOW: …`, never as damage, and the document
  is let go, so the next page opens the file again.
- **What drawing a page costs in memory, measured** in a tab, a picked
  folder, persistent profiles, one browser at a time, as the PSS of that
  browser's processes alone: made-up PDFs of 156 and 468 drawn pages (524 MB
  and 1.57 GB). When pdf.js was handed the whole file, the browsers held
  about one copy of it while the document was open and about two while it
  was read: 1,421 MB at the peak in Chromium and 1,870 MB in Firefox for the
  smaller one, 3,156 MB and 3,789 MB for the larger, from 450 to 1,000 MB
  before it was opened. Read by range, the peak did not grow with the file:
  629 and 650 MB in Chromium, and in Firefox 1,070 and 1,020 MB, no more than
  before it was opened. A page drew in the same time either way (220 to 340
  ms). A phone is not measured.
- **Limits**, those of a CBR: 5,000 pages and 2 GB, both before anything is
  served; five minutes to read what the rule needs (the cross-references, the
  page tree and every page), checked between objects and between pages, after
  which the file is closed and refused as too large; and five minutes for one
  page to draw, after which it is stopped, refused and not kept. Pages are drawn one at a time, in turn with every
  archive unpacked, and a page asked for twice at once is drawn once. The scan's measure of an encrypted PDF (below)
  takes the same turn: pdf.js holds one document at a time, and opening another lets go of the one before, even
  mid-load, so a measure beside a draw would abort whichever was still loading.
- **An encrypted PDF** (`/Encrypt` in its trailer) has no stream that can be
  taken as it is, so the rule takes no page of it. Many are encrypted with an
  owner password alone, which restricts printing or copying: their user
  password is empty and every viewer opens them without asking. In a tab and
  on THIS PHONE such a file is given to pdf.js **at the scan**, the one case
  where the scan loads it, and it waits its turn with every draw and every
  unpack, its file closed meanwhile; its five minutes run from when its turn
  starts, so a wait behind a long unpack never refuses it. pdf.js decrypts it, says how many pages it has and
  each one's size, and every page is then drawn as it is first asked for. Only
  when pdf.js asks for a password (its `PasswordException`) is the file
  refused as locked. A computer takes nothing from an encrypted stream, but
  it runs the standard security handler's own check of the empty password
  (revisions 2 to 6, `src/lib/server/archive/pdf-password.ts`): one with a
  real password is refused as locked, and one that asks none, or whose lock
  it can't tell, as encrypted (`THIS PDF IS ENCRYPTED, AND A COMPUTER DOESN’T
READ THAT YET. THE WEB EDITION AND THIS PHONE OPEN IT WHEN IT ASKS NO
PASSWORD.`), with nothing claimed of a password.
- **Refused, and why:** one locked with a password (none is asked), one past
  a limit, and one whose cross-references don't hold: cut
  short, or damaged. An object that has to be read to read itself (an object
  stream whose `/Length` is stored inside it) is damage too, refused at once
  rather than waited on, as pdf.js refuses it. So is one object (a
  dictionary, a cross-reference section) that runs on past 32 MB: the reader
  reads a larger window each time one runs short, and stops at that size,
  rather than read and parse more on the server's one thread. A PDF is not repaired. The scan, where it reads one,
  counts it as failed; opening it says why (`THIS PDF DOESN’T OPEN: …`); a
  picked folder lists it as NOT READ, a damaged one with `THE PDF DOESN’T OPEN
WHOLE · COPY IT AGAIN`.
- **On a computer**, which draws nothing, a PDF whose every page passes the
  rule reads, and nothing of it is copied; one with a page that doesn't is
  refused whole, and says that the web edition and THIS PHONE open it; an
  encrypted one is refused as above.
- **What pdf.js would fetch, the build carries or goes without**, so a tab
  draws the same offline. Its picture decoders, `openjpeg.wasm` (JPEG 2000)
  and `jbig2.wasm` (JBIG2 and CCITT fax, which pdf.js decodes nowhere else),
  are carried as `data:` URLs in a chunk of their own, loaded only when a page
  holds such a picture (`src/lib/server/archive/pdf-wasm.ts`). Its 168 cMaps
  are carried the same way, each in a chunk of its own loaded only when a
  page's font names it (`pdf-cmaps.ts`, 1.6 MB in all). A cMap reads the codes
  of a font whose encoding names a predefined CMap other than Identity
  (`UniJIS-UCS2-H`, `GBK-EUC-H`, …), mostly Chinese, Japanese and Korean text;
  pdf.js fails a font whose cMap it can't have, and draws none of its text. So
  text in a font the file embeds is drawn, whatever CMap its encoding names.
  Its standard fonts and colour profiles are not carried: text in a font the
  file doesn't embed is not drawn (a CJK one would not be even with them:
  pdf.js' standard fonts are Latin), and an ICC colour is drawn in the space
  it names as its alternate. Pictures always draw.

**Limits.** A PDF has no ComicInfo.xml: its series, number and title come from
its name. The standard fonts are left out on purpose: pdf.js draws Helvetica
from Liberation Sans, under the GPL with a font exception
([`DISTRIBUTION.md`](DISTRIBUTION.md), "Licences"); whether to carry some of
them is the owner's call.

Tests: `tests/archive.spec.ts` ("a PDF, by the picture rule": each refusal of
the rule, object streams, a locked and a cut-short PDF, an encrypted one with
no password to open and a locked one under every revision, the limits, a
stand-in drawing asked page by page and a stand-in pdf.js measuring an
encrypted one), `tests/pdf-draw.spec.ts` (the document kept between
pages, with pdf.js stood in for: a late job and the next sharing it, its
minute run from the latest job, and a timer of an earlier document never
letting go of a newer one), `tests/comics-import-db.spec.ts` (a computer's
scan: a PDF of pictures read, one with a page to draw refused),
`tests/folder-import-db.spec.ts`, and `web/tests/folder.e2e.ts` for
a page taken, pages drawn, a JPEG 2000 and a fax decoded, an encrypted
PDF with no password to open drawn, and text in an embedded font whose
encoding is `UniJIS-UCS2-H` drawn with no `.bcmap` fetched, in a tab, in
Chromium and Firefox; `tests/pdf-draw.spec.ts` also checks every cMap the
package ships is carried. The PDFs are
written by `tests/fixtures/formats/pdf.ts` and made by `make.ts` (its README
says what each is).

## A plain folder of comics

What the web edition reads from a folder its reader picked, for whatever no
other importer there claims ([`WEB-FOLDER.md`](WEB-FOLDER.md), "What it reads,
and in what order"). Not read from the self-hosted library folder, whose top
holds `Mihon/`, `H/` and `Library/`, which a plain-folder importer would take
for series.

- **A folder per series**, its name the series' title (ComicInfo.xml's
  `Series` wins when a chapter has one). Inside it, **one chapter or volume
  per archive** (a CBZ or a `.zip` of pages, a CBR or a `.rar`, a `.cb7` or
  `.7z`, a `.cbt`, a PDF)
  **or per folder of images**. A
  folder holding only folders is looked into, so `Comics/Series A/` is a
  series too.
- **Loose files** at the folder's top, and a phone's files, which have no
  series folder, group into series: by ComicInfo.xml's `Series`, else by what
  the file's name says without its extension, volume and chapter numbers and
  bracketed tags (`Night Ferry v02 c011.cbz` and `Night Ferry - Ch. 12.cbz`
  are both `Night Ferry`), else one series each under the file's own name.
- **Order and numbers.** Chapters sort by a natural sort of their names
  (`Ch 9` before `Ch 10`), never a raw string sort. A number comes from
  ComicInfo.xml's `Number`, else from the name (`chapter-number.ts`), since a
  file name is not a reliable number; a chapter with neither slots in after
  the one before it. Each is labelled `Ch. N`, or by its name with no number.
- **A volume beside a chapter** is read, labelled and placed by the rule
  loose comics use (`src/lib/import/comic-places.ts`; "Loose comics" above:
  "A name with both", "Places" and "ComicInfo's `<Volume>`"). The number stays
  `chapter-number.ts`' reading; what is shared is the volume, the label and
  the walk. A file is labelled `Vol. V Ch. N` when it gives a chapter and a
  volume: the name's chapter (Mihon's reading of the name alone, which takes
  the volume out first) or ComicInfo's `Number` beside its `<Volume>`, and
  the name's volume (`v01`, `Vol. 2`, read without the series' title, so a
  title's own `V2` is none), else ComicInfo's, which is not read when the
  name gives one (`Night Ledger v03.cbz` whose ComicInfo says `Volume` 3 and
  `Number` 3 stays `Ch. 3`). So `Night Ledger v01 c001`,
  `v01 c002` and `v02 c001` are `Vol. 1 Ch. 1`, `Vol. 1 Ch. 2` and
  `Vol. 2 Ch. 1`. A volume alone stays as it was: `Vol 3.cb7` whose
  ComicInfo says `Number` 3 is `Ch. 3`, and `Vol 1.cbz` with no ComicInfo is
  listed by its name. Places are the numbers while no two are shared, and
  the walk when they are: 1, 2 and 3 for the three above, where they were
  1, 2 and 1, and `reconcileDuplicates` hid one of the two chapter 1s. **What
  the walk costs**, as for loose comics: two copies of one chapter
  (`c003.cbz` and `c003 [b].cbz`) take two places and every file after them
  moves up one, where they shared one and one was shadowed; a file with no
  number goes last once numbers collide, where `positions` kept it in name
  order; and ComicInfo `Number`s alike (a tagger that wrote 1 everywhere) are
  1 to n in name order, where all but one were shadowed. Whether two copies
  of one chapter share a place is an open owner's decision; it would now
  move both importers at once.
  A RESCAN writes each chapter's label and place again as a loose comic's
  rescan does ("Loose comics", "A rescan writes each file's label and place
  again"), so a folder read before this gets them then; a file that went is
  marked gone, as the tab marks it, and keeps a place of its own the same way,
  so no different chapter is moved onto it. **A file replaced under another
  name** (`c003.cbz` by `c003 (HQ).cbz`) is the same chapter, not a different
  one: a gone entry whose label and file read back to a planned file's number
  and volume shares that file's place, `reconcileDuplicates` shadows it behind
  the copy you can open and carries its read state over
  ([`DUPLICATE-CHAPTERS.md`](DUPLICATE-CHAPTERS.md)), and the chapters after
  it keep theirs. A gone entry with no number in its label is no copy of
  anything, and the same number in another volume is another chapter.
- **The kind** is what ComicInfo.xml's genres say (`Manhwa`, `Manga`), else
  the default, through `kindOf` (`mihon-plan.ts`): a value, never a
  comparison with a kind's name.
- **The key.** A series is `folder:<the picked folder's name>/<the series'
path inside it>` (`folder:<name>//<title>` for a loose group), and a chapter
  `<series key>#<file name>`. Nothing the browser makes up per visit is in it,
  so a RESCAN and a pick of the same folder again, on another visit or after
  REMOVE took the series out, find the same series.
- **Not read, and named**: an archive or a PDF that is cut short or damaged,
  locked with a password, or past a limit ("A 7z or a tar" and "A PDF",
  above), a Mihon backup, and a CBR, a 7z, a tar or a PDF under `Mihon/` outside its downloads, where
  no importer looks. Each is listed by its path in the folder and why (NOT
  READ), never skipped silently.
- Pictures and text beside the chapters are neither read nor listed.

`src/lib/import/folder-plan.ts` plans a series from its listing;
`src/lib/server/import/folder.ts` reads the disk. Tests:
`tests/folder-plan.spec.ts`, `tests/folder-import-db.spec.ts`, and
`tests/comic-places.spec.ts` for the rule shared with loose comics.
