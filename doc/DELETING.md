# Deleting

A book, a series, or a selection of series can be deleted: most often a
duplicate, the same book downloaded twice. Every delete asks first.

## Where

| From                                | Deletes                                                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The series screen, the FILE row     | The series, every chapter or book in it.                                                                                                                                  |
| A book's sheet in a series of books | That book; the series keeps the rest (renumbered).                                                                                                                        |
| The reader's end page               | The series, through the series screen's own `?/delete`. A part of a Work goes as it does from the series screen: the Work keeps its other parts, and ends if one is left. |
| The library's bulk bar (SELECT)     | Every selected series.                                                                                                                                                    |
| The duplicates review, KEEP         | The other copy of a book ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md)); the review is its confirmation, and UNDO works until the next decision.                            |

**Another copy of the book here** (a pair the duplicates review holds): the
confirmation of the first three says so and offers to let it take this one's
place, series, history, highlights and all
([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md), "Deleting a copy by hand").

Each opens a confirmation (`ConfirmSheet`, `src/lib/components/chrome/`; on
the series screen its copy `series/[id]/DeleteSheet.svelte`, for the
highlights' row): the question, what it will do, CANCEL, and the action in
full ink, as TAKE OUT is. Nothing is deleted until it's pressed. After
deleting a series, the screen goes back where it was opened from, the way its
← does ([`NAVIGATION.md`](NAVIGATION.md)), so the shelf comes back as it was.

**The end page** (the paged one, the strip's and the novel's) offers DELETE on
a series in the library, with the same sheet, its highlights line included.
That line is counted again each time the sheet opens (the reader's own
`?/deleteAsk` action): the sheet draws at once with the last count known and
takes the new one when it lands, so a highlight made or deleted while reading
is in it, and a count that cannot be asked (offline, a refusal) stays as it
was, when DELETE cannot be sent either. "The last count known" is this
series' own: the strip's and the novel's end pages stay mounted when a link
inside the app opens another series, and they let the last series' count go
then (and take no late answer to its ask), so the next series' sheet starts
from its own load's count. The paged end page is mounted only while it is
shown, so it starts from its own load anyway. A series and its downloads are one
thing here, so taking one out of the library is deleting it, and the page
offers no HIDE. It lands on the library, the way
that page's own LIBRARY cell does: back over the reader and the series when the
library is in the tab's history, or replacing the reader when it isn't, so ←
never reopens a page whose series is gone. A browsing record keeps + ADD TO
LIBRARY and draws no DELETE; a hidden series read under `/reveal` keeps UNHIDE
beside it. A press the action refuses closes the sheet and says COULD NOT SAVE
in the row. While the sheet is up the reader under it stands down, for a tap, a
key and the wheel: a wheel moves the sheet when the sheet has room to scroll
and otherwise nothing, because a sheet with nothing to scroll would chain it to
the strip below (`holdWheelForEndSheet`, `src/lib/reader/library-row.ts`).

A hidden series is only deleted with reveal on, as it's only seen then. A
cloud service's TAKE THE N OUT keeps to that too (`takeOutGone`,
`src/lib/server/import/cloud.ts`): with reveal off it takes out only the gone
files it showed, and a hidden series' stay, still listed for reveal on. The one
exception is REMOVE on a picked folder or a cloud service with its series taken
out (`takeOutUnder`), which takes every series under it, hidden ones included,
since the source itself is going; each is remembered by its key.

## What a delete does

`deleteSeries` and `deleteBook`, `src/lib/server/delete.ts`:

1. **The rows go:** the series or book, its chapters, and its reading log.
2. **Its files move to the trash** (`TRASH_DIR`, default
   `TSUNDOKU_HOME/trash`). Each delete gets a folder named by its time, and
   each file keeps the path it had in the library folder:
   `trash/<time>/Hentoid/nhentai/Book - [123]/`, the time written as
   `YYYY-MM-DDTHH-MM-SS-mmmZ`. It's a rename on the same disk, so it's
   instant, and nothing is erased. The space comes back when the trash is
   emptied. Only files inside `LIBRARY_ROOT` are ever moved; the seed's sample
   series have none.

   **In a browser tab and on THIS PHONE they are erased**, since nobody can open
   the trash there and it would keep the very space the reader wanted back
   (`hasDisk`, `src/lib/server/edition.ts`). The sheet says so, `ITS FILES ARE
ERASED FROM THIS DEVICE`, and says nothing of files when the series has none
   of the device's own: one read from a folder the reader picked keeps its
   files. The reader's end page says the same as the series screen. A selection can hold
   both kinds, so its sheet says `FILES DOWNLOADED HERE ARE ERASED. YOUR OWN FILES STAY`
   (`filesOf`, `src/lib/web/words.ts`). Taking a chapter's file off and keeping the chapter is REMOVE FILE
   ([`DOWNLOADS.md`](DOWNLOADS.md), "Removing a chapter").

   **A file another series still reads stays.** Two series can share a folder:
   a Mihon download imports keyed by its folder (`mihon-dir:`) until a backup
   knows the manga, and then again by its URL, both pointing at the same CBZs
   ([`IMPORT-MIHON.md`](IMPORT-MIHON.md)). Deleting either twin leaves the
   files, and the other keeps its chapters. The importer folds such twins into
   one ([`IMPORT-MIHON.md`](IMPORT-MIHON.md), "Before the backup knows it"), so
   a pair is rare, but a device that hasn't backed up yet can still make one.

3. **A tombstone keeps it gone** (`tombstones`, migration 18): the series'
   origin key and each chapter's or book's source URL. Mihon's backup still
   lists the series, and the phone may still have the book
   ([`SYNC.md`](SYNC.md)), so without it the next scan or sync would bring it
   back. The importer passes by anything buried (`writeSeries`), a deleted
   book inside a series too. A chapter whose file another series still reads
   isn't buried: it isn't gone. Only an ADD the reader presses lifts one
   ("Adding it back", below).

   **A chapter's tombstone names the source it was deleted at** (migration
   90: `tombstones` is `(key, scope)`). Two sources that serve one site
   (mirrors, two extensions of the same site) list the same chapter paths, so
   a bare URL deleted at one would keep the same chapters from ever arriving
   or refreshing at the other. The series' own key, each grouped book's
   own key, and each season's key of a merged show (`series_season_facts`,
   read before the series row's delete cascades it away), are buried at scope
   `''`: they name their source themselves, and a scan of a season's source
   would otherwise bring that season back as a series of its own. Each
   chapter's or book's URL is buried at its series' source (`scopeOf`,
   `tombstones.ts`): `mihon:<source>`, `aniyomi:<source>` or
   `lnreader:<plugin>`, and at the source of every other key the series is
   found by (its seasons' keys, the keys a MOVE left). A series whose key
   names no source (a Mihon download folder's `mihon-dir:`, a folder, an
   EPUB, a Hentoid gallery, a server's or a cloud's book, or no key) buries
   its URLs at `''`, gone at every source, as before. `deleteBook` buries the
   book's own key at `''` and its URL the same way as a series delete does:
   at its series' sources and its own key's when its series' key names a
   source, and at `''` when it names none, whatever the book's own key names
   (`scopesOf` reads the own key only beside a series' key with a source).

   Whether a URL is gone depends on the plan that brings it (`buriedTest`
   with the plan's key, in `writeSeries`):

   | The plan's key                                                    | A URL is gone when it is buried at                                     |
   | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
   | `mihon:<source>:…` (a backup, BROWSE, FOLLOW)                     | `''`, or that source: a mirror's delete does not reach it              |
   | `aniyomi:<source>:…`, a season's key in a merged show included    | `''`, or that source (a season of the same source's series is covered) |
   | `lnreader:<plugin>:…`                                             | `''`, or that plugin                                                   |
   | a MOVE's former key (`series_former_keys`)                        | `''`, or its source: the delete buried at the former keys' sources too |
   | `mihon-dir:` (a download folder before the backup knows it)       | any scope: a folder can be no mirror, and the phone still has the book |
   | `epub:`, `hentoid:`, `hentoid-dir:`, `folder:`, `opds:`, `cloud:` | any scope, as above                                                    |

   A series' key is always at `''`, so a plan whose own key was deleted is
   passed by whatever its source.

   **Migration 90 attributes what was already buried.** Nothing recorded
   which series a URL was buried for, but a series delete wrote its key and
   its URLs in one call, with one title and one time. So each URL row goes to
   the source of every row with the same `title` and `deleted_at` whose key
   names a source (a series' key, or a book's own key: both stay at `''`);
   two such rows (a bulk delete of two same-titled series at two mirrors)
   give it both. **A URL with none stays at `''`**, gone at every source as
   before: a book deleted alone whose own key names no source, a series whose
   key named no source and none of whose books' keys did, and any row whose
   partner key is not there. A URL's `''` row is removed only once it has a
   source.

   **Where the rung and the forward rule part.** The rows alone cannot tell
   a series' key from a grouped book's own key (both are
   `mihon:<source>:<url>` at `''`, under one title and one time, and the
   `entry_origins` rows that told them apart went with the delete), so the
   rung takes a book's own key for a series' key. Two shapes come out
   differently from a delete made today: a series whose own key names no
   source (none, or a folder's) but whose grouped books' keys do, and a book
   deleted alone (`deleteBook` has buried its own key since migration 76) in
   such a series. The rung buries their URLs at the books' sources, where
   `deleteBook` and `deleteSeries` (`scopesOf`) bury them at `''`. The only
   difference is at a mirror of that source, where the rung's choice lets a
   chapter with that URL arrive and the forward rule would not. It reaches
   only a database that was below v90, which today means restoring a pre-v90
   snapshot (`climb` runs a rung once, and a library file climbs an empty
   database before filling it), and no later rung can repair it: the facts
   are gone from the rows for the same reason.

4. **Highlights are kept** ([`HIGHLIGHTS.md`](HIGHLIGHTS.md)). A series or a
   book with highlights says so in its confirmation, **14 HIGHLIGHTS ARE
   KEPT**, with **DELETE THEM TOO** as a switch under it, off. Kept, they stay
   on the highlights page with their copies and notes, ORPHAN (from a series
   that has left the library, or a book that has left its series): migration
   72's triggers mark them whichever path deletes, a cascade included. With
   the switch on the action reads **DELETE WITH 14 HIGHLIGHTS**, and
   `deleteSeries`/`deleteBook` take `{ highlights: true }` and remove their
   rows in the same transaction as the series' or book's, and their copies'
   files only once that transaction has committed: a delete that rolls back
   keeps both the row and its copy. The library's bulk DELETE asks the same
   way: its sheet says how many highlights the selection holds and across how
   many series (`?/held`), with the same switch, off each time it opens; a
   read that fails or takes over three seconds leaves the line and the switch
   out, and the delete keeps them. The duplicates review's KEEP hands them to
   the copy that stays.

When the library folder is a Syncthing receive-only folder, a file moved out of
it shows up as a local change. Leave it: **Revert Local Changes** would fetch
it from the device again, if the device still has it.

## One way out

A delete is one of sixteen places that take a series row out of the library.
Every one goes through `removeSeries(db, id, opts)`
(`src/lib/server/remove-series.ts`), inside its caller's transaction, and
each asks by name for the side effects it has always had:

| Path                                                                             | Where                                                                                         | `removeSeries` options                                                                         | Its files                                         |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| DELETE of a series                                                               | `delete.ts`, `deleteSeries`                                                                   | `bury` (its keys, its books' and seasons', its URLs per scope), `highlights` (DELETE THEM TOO) | after the commit, with the ids a merged show held |
| DELETE of a series' last book                                                    | `delete.ts`, `deleteBook`                                                                     | none: the book was buried before, and its own files are named beside the series'               | after the commit (new)                            |
| DELETE of one book of several                                                    | `delete.ts`, `deleteBook`                                                                     | no call: no series goes; its `Leftovers` are its id and its waiting episode's `.partial`s      | after the commit (new)                            |
| UNDO of ADD                                                                      | `engine/backend.ts`, `undoAdd`                                                                | none                                                                                           | right after (new)                                 |
| REMOVE a server, TAKE THEM OUT TOO                                               | `opds/remove.ts`, `removeServer`                                                              | `remember`, with `browsing` beside it                                                          | after the commit (new)                            |
| REMOVE the picked folder or a cloud service, take its series out                 | `import/picked.ts`, `takeOutUnder`                                                            | `remember`                                                                                     | after the commit (new)                            |
| TAKE THE N OUT (a cloud's gone files), a series emptied                          | `import/cloud.ts`, `takeOutGone`                                                              | `remember`, while its chapters are still there                                                 | after the commit (new)                            |
| A scan's empty series                                                            | `import/index.ts`, `prunePageless`                                                            | none: no tombstone, on purpose                                                                 | once the import's run ends (new)                  |
| A fold into another series                                                       | `import/fold.ts`, `foldSeries`                                                                | none                                                                                           | once the writer's run ends (new)                  |
| GROUP books, GROUP volumes, a take-out or MOVE that empties one, editions folded | `books.ts`: `absorb`, `groupVolumes`, `takeOutVolumes`, `takeOut`, `moveBook`, `foldEditions` | none                                                                                           | once the run ends (new)                           |
| A merge's absorbed seasons, a season taken out of a show                         | `books.ts`: `absorbSeasons`, `takeOutSeason`                                                  | `files: false`                                                                                 | kept: UNGROUP brings the ids back                 |

Highlights keep each path's own answer: only DELETE removes them, and only
with DELETE THEM TOO; everywhere else the triggers mark them ORPHAN. Reveal
is the caller's to ask, with the lookup its path already uses:
`removeSeries` takes an id. The trash stays `deleteSeries`' and
`deleteBook`'s own: it moves the library's files, awaited before the
transaction, which a synchronous transaction cannot hold. `removeSeries`
forgets `sourceUse`, so each way out, DELETE included, shows in BROWSE's
per-source counts at the next read.

**Two deletes of a series row are not a way out.** A merge holds each
absorbed season's id with a placeholder row (`reserve_at`, books.ts'
`reserveReservations`), which is no library row, and placeholders go two
other ways. `releaseReservation` (books.ts) deletes one when UNGROUP's
`restoreAll` or `takeOutSeason` puts the id back, each with its own row at
once, so its cover stays. The `season_reservations_cleared` trigger (db.ts)
deletes one whenever its reservation goes: after those releases, when UNGROUP
or a two-season take-out deletes the journal, and with the show's own delete,
whose journal and reservations cascade. Only the last leaves a cover with no
row, and that delete is `removeSeries`' own: it reads the show's reserved
series ids first and lists them in `Leftovers.series` beside the show's, so
their covers go once the commit has taken the placeholders. A Work's
reservation names no file there.

### The files that go with it

`removeSeries` touches no file. It returns what to remove (`Leftovers`), and
the caller hands that to `dropLeftovers` once its transaction has committed,
or to `dropLeftoversLater` from inside a transaction it does not own (a
fold, a scan, GROUP), which drops them once the current synchronous run, and
the transaction with it, has ended. Either way a file goes only while no row
has its id: a delete that rolled back keeps its row and so its files, and an
id taken again since keeps what its new row made. Series and entry ids are
both reused (`INTEGER PRIMARY KEY`, no `AUTOINCREMENT`). DELETE of one book
(`deleteBook`) names that book's id in its `Leftovers` itself, whether or not
the series goes with it: its row is deleted first, so when it was the last
book, `removeSeries` no longer finds it among the series' entries.

| File                                                                                                    | Keyed by                                  | Decision                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `covers/<id>.webp`, the series' tile                                                                    | series id                                 | goes, and with a merged show the covers of the ids it held. Only `deleteSeries` removed it before; a later series could inherit it (serving is held by `cover_at`, so a leftover, not a leak). |
| `covers/episodes/<entry>.webp`, `.sprite.jpg`, `.sprite.json` (`anime/pictures.ts`, `anime/sprites.ts`) | entry id                                  | go, for the chapters still in the series as it goes (moved ones are another series' now), and a deleted book's.                                                                                |
| `covers/pages/<entry>/`, `covers/books/<entry>-<key>.webp` (`covers.ts`)                                | entry id                                  | go, as the episode files do.                                                                                                                                                                   |
| `<episode path>.partial`, `.body.partial` (`partials.ts`, `episodePartials`)                            | entry id, through `Leftovers.partials`    | goes while no row has that id, named before the row goes: a waiting episode's, never a `downloading` one's (doc/DOWNLOADS.md, "What a stopped process left").                                  |
| `covers/volumes/…`                                                                                      | the EPUB's path                           | stays: a volume is a file, not an id, and `sweepVolumeCovers` takes it.                                                                                                                        |
| `covers/seasons/<hash>.webp` (`seasonCoverDir`)                                                         | named in `series_season_facts.cover_file` | stays for `sweepSeasonCovers`, an hour after no row names it: a merge may be about to.                                                                                                         |
| `cover-pictures/<name>` (`cover_picture`)                                                               | named in rows                             | stays for `sweepPictures`: another series, a book or a Work may name the same picture.                                                                                                         |

**A merge's ids come back**, until the show goes. `absorbSeasons` and
`takeOutSeason` delete rows that UNGROUP puts back with the same ids, so
they pass `files: false`, which lists nothing. The placeholder each leaves
(`reserve_at`) holds the id too, so `dropLeftovers`' own check would keep
the cover as well; the option says it where it is decided. When the show is
deleted, nothing will bring those ids back: its `removeSeries` lists them
(above), and the trigger takes their placeholders in the same statement. GROUP of books, UNFOLD and a take-out make new rows, so
their deleted ids' files go.

### The one list, and "touched"

What the reader made of a series is one list, `Remembered`
(`remove-series.ts`): its title, kind, direction, rating, favourite, HIDE
and `public` (the one-book-out-of-a-hidden-root mark), the facts and cover
set here, its shelves, each chapter's read state, rating, favourite and
cover, and the reading log. REMOVE's take-out keeps it by key
(`remembered_series`) and `restoreRemembered` writes it back; a memory kept
before `public` was reads it as `0`, the column's default.

Whether the reader has touched a series at all is one predicate,
`touchedSql('s')`, built from the same facts, read where they can be told
from what a source wrote: a rating, a favourite, HIDE, `public`, a kind,
cover or fact set here (`*_set_at`), a shelf, a chapter opened, read, rated
or a favourite, a reading log; and, though a take-out does not keep them
(a link is asked again), a Work, a link or a link decision. A direction is
not in it: an import writes one at create and nothing says whose it was.
`import/write.ts`' list of what an import never overwrites is a third view,
of a different thing, and points here.

**A scan's empty series** (`prunePageless`) goes only while untouched. It
used to spare a rating, a favourite, a shelf, a Work and a link; it now also
spares a series HIDDEN by hand (or marked `public`), one whose kind, cover
or facts were set here, and one with a reading log. A merge's placeholder is
never pruned: it was spared before by the rating and favourite it carries,
and is now by `reserve_at` itself.

Which UNDO takes back what, and how each knows it still may, is
[`UNDO.md`](UNDO.md).

## Adding it back

**An ADD the reader presses brings a deleted series back.** The tombstones are
there so that a scan, a sync or a backup restore never brings back what the
reader deleted; pressing ADD on its source's preview is the reader changing
their mind, so it lifts them, and only those it needs: the series' origin key
and the source URLs of the chapters it brings, at scope `''` and at its own
source, never at another source's (`writeSeries`' `asked: 'add'`, in the
write's own transaction; `src/lib/server/tombstones.ts`). Every other deleted
series and book stays buried, and so do the deleted series' keys and
chapters at any other source.

| What                                                                         | The tombstones                                                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A scan, a sync, a Mihon backup restore, FOLLOW                               | Honoured: the series is passed by, and so is a deleted chapter or book in a series that stayed.                    |
| + ADD TO LIBRARY on a preview (a source's, an OPDS server's), a BROWSE press | Lifted for that series and its chapters; it is written whole.                                                      |
| A chapter read online from the preview, without ADD (OPDS's READ)            | Passed, not lifted: the browsing record is written whole, and a scan still passes the series by until its ADD.     |
| ADD on that browsing record (`keepOrPromote`)                                | Lifted for the record's key, its chapters' URLs and its grouped books' own keys, at its own source (`liftSeries`). |

It comes back as a first ADD makes a series: every chapter NOT DOWNLOADED, unread,
unrated, on no shelf, in no Work. A delete keeps none of that (above, "What a
delete does"); the files are still in the trash, and putting them back is the
by-hand undo below. **Highlights the delete kept rejoin it** by its key, as any
re-add does ([`HIGHLIGHTS.md`](HIGHLIGHTS.md)). UNDO right after that ADD
deletes it without a tombstone, as any UNDO of an ADD does, so it can be added
again.

A chapter's tombstone was once its bare source URL, which two sources serving
the same site (mirrors) share. Deleting at one buried the chapters' URLs at
both, so adding the series from the other was refused as `its chapters are
already in another series here` though no series held them: that was the
owner's walk that found this. ADD lifts its own URLs, and a scan or restore at
the mirror brings its chapters since migration 90 (scopes, above); the first
source's series key and chapters stay buried: an ADD lifts no other series'
key, at its own source or another, and no other source's chapters. An ADD is also found by its key alone, so chapters another live
series holds are no refusal either ([`BROWSE.md`](BROWSE.md), "One series per
source"): neither refusal is left.

`tests/readd-db.spec.ts` (each row above, a Work's part, UNDO, highlights) and
`tests/browse-readd.e2e.ts` (the walk on the preview, and through a record).

## Undoing one

There's no UNDO in the app; that's what the confirmation is for. By hand:

```sh
# 1. put the files back where they were
mv "$TRASH_DIR/<time>/<path>" "$LIBRARY_ROOT/<path>"
# 2. let the importer see it again
sqlite3 "$DATABASE_PATH" "DELETE FROM tombstones WHERE title = '<title>'"
# 3. START SCAN (or wait for the sync timer)
```

For a series from a source, ADD on its preview does step 2 itself.

The reading log that went with it doesn't come back; Mihon's backup restores
what it knows (read chapters, progress).

## Emptying the trash

Nothing empties it automatically. `rm -rf "$TRASH_DIR/<time>"` when sure.

## Tests

`tests/delete-db.spec.ts` (files to the trash, rescans don't bring it back, a
twin's shared files stay, a hidden series is left alone, a book out of a
series), `tests/downloads-editions-db.spec.ts` (erased where there is no disk to
open), `tests/delete-flow.e2e.ts` (the confirmation, CANCEL, the bulk bar)
and `tests/end-page-delete-flow.e2e.ts` (each end page, its own seeded
database). `tests/remove-series-db.spec.ts` holds "One way out": a rollback
keeps row and files, the files go only once dropped and only while no row
has the id, a merge's UNGROUP finds its covers, a merged show's DELETE takes
the covers of the ids it held and leaves another show's (and a season taken
out first keeps its own), what `removeSeries` lists for a show and that a
rollback keeps it, every line of "touched", and what a scan prunes.
