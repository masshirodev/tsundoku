# The library file

SAVE THIS LIBRARY writes a library to one file, `tsundoku-<install>-<day>.tsundoku`,
and any tsundoku opens it: the self-hosted one, the web edition, the phone app's
own library. It is the same code in all three. It is not a backup of the
database ([`BACKUPS.md`](BACKUPS.md) is that), and not Mihon's backup.

- `src/lib/library-file/`: the file itself. Sealing and locking
  (`container.ts`), packing (`pieces.ts`), the records (`records.ts`,
  `tables.ts`, `settings.ts`), the checks (`check.ts`) and the reader
  (`read.ts`). No database and no `fs`.
- `src/lib/server/library-file/`: the half that reads a database and fills one,
  and what a save is while it is made (`saves.ts`), what is remembered of the
  last (`record.ts`) and what the screens are told (`view.ts`).
- `src/lib/components/library-file/`: SAVE's and OPEN's screen parts, its state
  (`saving.svelte.ts`) and the ways out (`out.ts`).

Both use only what Node and every browser have built in
(`CompressionStream`, `crypto.subtle`, `ReadableStream`), so nothing of it is
replaced in the web build.

## The container

All numbers are big-endian.

| Part     | Bytes                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| Header   | magic (8), container version (1), locked or not (1), digest of the header (8)        |
| ↳ locked | between those last two: rounds (4), salt (16), nonce prefix (8), password check (16) |
| Blocks   | 1 MiB of the inside each, the last shorter, and 16 bytes after each that check it    |
| Trailer  | `TSUN-END` (8)                                                                       |

- **Blocks are cut by size, never by what is in them.** A locked file therefore
  shows that it is locked and its size, and nothing else: not where a picture
  starts, nor how many there are.
- **Each check covers the block, its number, whether it is the last, and the
  header.** A block missing, repeated, swapped or added, and a file cut exactly
  between two blocks, all fail. Without a password the check is a chained
  SHA-256: it finds damage, and proves nothing about who made the file. With
  one it is AES-256-GCM.
- **The password** goes through PBKDF2-SHA-256 with 600,000 rounds, the slowest
  derivation both Node and a browser have built in. It is normalised (NFC)
  first, since one keyboard sends é as one character and another as two. The
  password check is sealed on its own, after the header's digest has held, so a
  wrong password and a damaged file are told apart.
- **The rounds come from the file**, so they are bounded before anything is
  derived.

## The inside

Pieces, one after another: a kind (1), a length (4) and the bytes. A piece of
text is up to 1 MiB of records deflated on its own; a piece of a picture is its
bytes as they are, since WebP and MKV don't shrink. One piece and one block are
all a reader or a writer holds.

## The records

One JSON object a line, `t` its type (`records.ts`). A field at its default is
left out. In this order:

1. `library`, the manifest: `format`, `app` (the version that wrote it),
   `install` (its name), `edition` and `savedAt`.
2. Each `series` and what belongs to it, right after it: `entry`, `event` (the
   reading log), `highlight`, and for a highlight `picture`, its bytes and
   `picture-end`. The series' tags, shelves, links, seasons, former keys and
   answers are inside its record, an entry's tags and origin inside its own.
3. What stands apart: `shelf`, `work`, `person`, `not-a-group`, `not-a-part`,
   `settled`, `repository`, `plugin-repository`, `extension`, `plugin`,
   `source`, `settings`, `server`, `tracker`, `cloud`, then `orphan` (a
   highlight whose series is gone, its pictures after it).
4. `end`, with the counts of all of it.

**Nothing carries a database id.** Series n is the nth `series` record, entry n
the nth `entry` after it. A gap in ids says how many rows are missing, and a
joined list of them names the missing one.

**A chosen cover** ([`COVERS.md`](COVERS.md), "Chosen") is a `picture` too, right after
the `series`, the `entry` or the `work` that says it has one (`coverPicture`), of at most 32 MiB.
It is looked at and decoded before it is kept, and named by its own bytes, never by
the file. WITHOUT PICTURES leaves it out with everything said of it, so its series
opens automatic. A library whose only pictures are covers is asked as any other, and
the size beside the choice counts them; the choice, its row's size and the
no-room line say covers (`save_pictures`, `save_row_about_with`,
`save_full_do_without`). Covers did not raise `FORMAT`: no release had the format yet.

A picture carries no path: what it is (`copy`, `still`, `cover` or `subtitle`) and its
type (`webp`, `mkv`, `png` or `vtt`). `picture-end` says how many bytes came and whether
they are the whole picture; one whose file changed while it was read is dropped by the
reader. A clip's still is `webp` or `png`, by its file's extension, as a chosen cover is:
a tab whose browser answers PNG when asked for WebP keeps it as `stills/<id>.png`
([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "In a tab"), and the reader names it `<id>.png` from
its type.

**A tab's clip's subtitles** ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "In a tab") are a
`picture` each, `subtitle` and `vtt`, after its copy and its still: its language
(`lang`, 35 characters at most, a language tag's longest) and its number among that
language's (`k`, 1 to 99, left out at 1). They go only when the copy went whole: a
copy gone from the disk, or one that changed while it was read, takes them out with
it, and only the copy is counted missing, or they would arrive with no row naming
them. WITHOUT PICTURES leaves them out with the rest. The writer lists `clips/` once a
save, not once a clip (a library can hold thousands), and again for a copy kept since.
It counts missing, and never writes, a sidecar the check would refuse: one whose name,
as the reader will make it and in one case (`sidecarKey`, the check's own key), is
already going for that copy (`EN` beside `en`, a hand-placed ` en`, a number written
`01`), and one whose number is under 1, which the file would mend to 1 and the reader
open as another (`7.en.0.vtt`). Of two that would be one, the one already named as the
lane names it goes first, so a hand-placed name never takes the lane's own place; past
that, the lane's order. So SAVE THIS LIBRARY never writes a file the check refuses whole.
The reader names each beside the clip's new copy from its language and number
(`subtitleSidecar`: `<id>.<lang>.vtt`, `<id>.<lang>.<k>.vtt`), the language made safe
for a file and its dots dropped, never from anything else in the file; the check keys
each by that name in one case, so two that would be one file (`en` and `EN`, `''` and
`und`) are one twice, and refused. One after a copy the file says didn't come whole is
passed over. No column names them: they are found by the copy's name, as the lane
keeps them.

### The format's number

`FORMAT` is an integer apart from the app's version, and "newer" is decided by
it. It is **3**. 2 came with a clip's `subtitle`, a kind of `picture` a reader of 1
refuses (`oneOf`), and 3 with a clip's still as `png`, which a reader of 2 refuses
(its check's `PICTURES` has no `clip still png`, though the record's field took `png`
for covers already). `STEPS[1]` and `STEPS[2]` each take a record as it is. The
cost, the same each time: every file this version writes, with a PNG still in it or
not, is refused by an app of format 2 as from a newer version (`refused.ts`, its
words name the version that wrote it), where a file without one would have opened.
It is worth it because the alternative is worse: a format-2 reader handed a file
with a PNG still would refuse it as damaged, a lie about a good file, where NEWER
says what to do (update). Covers raised nothing because no release had the format
yet; no release has format 2 either, but the web edition is deployed from `main`
with no release between ([`WEB-EDITION.md`](WEB-EDITION.md), "Deploying"), so a tab
reading format 2 may be out there, and NEWER is the honest answer to it. A new
record type instead of a new kind of picture would raise the number too, and need
its own place in the check's order, its counts and its sink.

A step sees records, never bytes, so a format-2 file keeps what a format-2 writer
wrote: a tab's PNG still there is typed `webp`, as every still was, and opens as it
did, as `stills/<id>.webp` holding PNG bytes.

- **A field a reader may pass over** doesn't raise it. A reader skips a field it
  doesn't know, and takes the default for one that isn't there.
- **A change an older reader would get wrong** raises it, a new record type
  included: an unknown type is refused, never skipped. `STEPS[n]` then turns a
  record of format n into records of n + 1, and an older file climbs one step a
  number.

## What is in

`src/lib/library-file/tables.ts` names every table and every column of the
database, in or out with the reason; this is the summary.

| In                                                                                                                     | Out                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Series and entries: titles, sources, addresses, cover addresses, a chosen cover (picture, if asked), kind, rating, FAV | Files, pages, covers, hashes, crops, OCR text: facts of this disk, or made again                                                                  |
| Progress, and the whole reading log with the day each reading was on                                                   | Folders of this machine: `roots`, `series.path`, the picked folder                                                                                |
| Shelves, Works, editions, books' origins, a merged show's seasons with their sources and links                         | UNGROUP's way back for a merged show (`season_merges`)                                                                                            |
| Links to AniList, MAL, TMDB and Ranobe, and the answers given about them                                               | What those services hold: tracker state, queues to send, candidates, relations                                                                    |
| Highlights: text, note, colour, place, orphans; their pictures and clips when asked                                    | A deleted highlight waiting to be purged                                                                                                          |
| ALL DEVICES settings, BROWSE's languages, the player's last choice                                                     | A device's own settings, the TMDB key, the Ranobe and Kumiko tokens, `reveal_key`, the download queue's pause, GET STARTED's skipped steps        |
| Repositories, and the names of installed extensions and plugins                                                        | **An extension's own settings** (`engine_preferences`): they can hold an address, a password or a key, and nothing says which. They are set again |
| What was set on each source (pinned, OFF HISTORY, NEVER TRACKED, its kind)                                             | Sign-ins, tokens, paired devices, unlock credentials                                                                                              |
| A server's name, address and user name; a tracker's and its account's name; which cloud                                | Its password or key. A key in the address is written `{key}`, `user:password@` is taken out, and so is a `token=` or a `key=` in a repository's   |
| HISTORY's browsing records, marked `browsed` and not counted as series                                                 | `imports`, `scan_jobs`, `tombstones`, `remembered_series`, `lookups`, `mined`: each names series that may be hidden or long gone                  |

An entry opened from a file is not downloaded (`available` 0). Duplicates
already answered stay answered; an answer not carried out yet stays behind,
since opening the file would carry it out.

### How a new column gets in

Add the table or the column to `tables.ts`. `tests/library-file-db.spec.ts`
climbs a database and is red until every one is named:

- in `cols` with its field, and both halves write and read it with no other
  change. The spec then asks for a row in `sample.ts` that sets it, so a round
  trip that forgets it can't pass;
- in `by`, when a record carries it as its place in the file rather than a
  value (an id, a position);
- in `out`, with why.

A whole new table that belongs to a series or an entry also needs a line in
`SERIES_CHILDREN` or `ENTRY_CHILDREN` (`records.ts`). A new key of `settings`
goes in one of the two lists of `settings.ts`, which the same spec holds to
the code.

## The hidden rule

**A file holds the library as the screen shows it.** Saved with reveal off, it
holds no hidden series and nothing that exists only because of one. Saved with
reveal on, they go in marked hidden, or are left out; left out, the file is the
one reveal off writes.

`goesIn(mode)` in `src/lib/server/library-file/rule.ts` decides, and no other
file of the module asks about hidden. What belongs to a series is in its own
record, so it goes with it. The rest has a rule each:

| What                           | Goes in with reveal off when                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| A shelf                        | it has no series at all, or one that went in. Their order is the records', never the stored position, where a gap tells         |
| A Work                         | two or more of its series went in, numbered afresh                                                                              |
| A favourite person             | a library series that went in carries the tag                                                                                   |
| A source                       | BROWSE lists it: not HIDDEN SOURCE, and not more than half hidden. One that isn't installed, only for a series of it that shows |
| An extension or a plugin       | one of its sources is, or it has none at all (it failed to load)                                                                |
| A repository                   | unless extensions are installed from it and every one was left out                                                              |
| HIDDEN SOURCE, ADDED HIDDEN    | never                                                                                                                           |
| An orphaned highlight          | its own `hidden` says so: it has no series to ask                                                                               |
| A server, a cloud              | it has no series at all, or one that shows. Its own counts never go in: they hold hidden ones too                               |
| A browsing record              | HISTORY lists it: a reading on a day whose row wasn't removed, from a source not kept OFF HISTORY                               |
| An answer about several series | every one of them is in the file                                                                                                |
| The player's last choice       | the anime it was made on is, and never with its name                                                                            |

`tests/library-file-hidden-db.spec.ts` plants a marked word in every text a
hidden series can reach and searches the unpacked records and the raw file;
the same search finds each of them in the file with everything in. Then the
stronger check: a library with hidden series and the same library that never
had them write the same bytes.

A series that shows is in whole, its key and its source's name with it, even
when the source itself is one BROWSE doesn't list.

## Saving

`saveLibrary(db, options)` (`write.ts`) answers a `ReadableStream` that does its
work as it is read, so an abandoned save stops. `whatGoesIn(db, mode)` answers
the counts and the pictures' bytes before one, by the same rule.

- **Other requests run between its reads.** It holds no transaction, because
  the app has one connection. Each series is read whole in one step that asks
  the rule itself, and what stands apart is decided at the end from what was
  written: a series hidden before its turn is out with all that stood for it,
  and one deleted after it stays in.
- **It pages by key.** `iterate()` gathers every row in a tab (`web/sqlite.js`)
  and blocks every other statement on Node.
- **Whatever is written can be opened.** Each value is brought to the nearest
  one the reader takes (`mend`, `fields.ts`), so a library with something odd in
  it is still saved.
- **A picture that isn't there** is counted (`missingPictures`), and its
  highlight goes in without it.
- **In a tab, opening a picture reads the whole of it**: `web/fs-store.js` keeps
  a file as one row. One at a time, so the longest clip is the limit there.

Measured on the workstation (Ryzen 5 5600X, Node 24.16.0) while other work kept
its load at 11 to 20, so the times are high: 7,000 series, 50,000 entries,
210,000 readings and 342 MB of pictures, to a sink that throws the bytes away.

| Pass                  | Time   | Peak heap | Peak buffers | File     |
| --------------------- | ------ | --------- | ------------ | -------- |
| Save without pictures | 5.9 s  | 43 MB     | 8 MB         | 3.4 MB   |
| Save with pictures    | 8.2 s  | 44 MB     | 43 MB        | 345.1 MB |
| Check                 | 4.4 s  | 78 MB     | 73 MB        |          |
| Fill                  | 11.8 s | 79 MB     | 43 MB        |          |

The process stood at 26 to 30 MB of heap before each, and at most 375 MB of RSS.
The script makes the library, then times `saveLibrary`, `checked()` and
`fillLibrary` while a 5 ms timer reads `process.memoryUsage()`, run with
`node --expose-gc --experimental-strip-types`. A phone and a tab were not
measured at that size.

## The rows

SETTINGS › 05 — LIBRARY (handoff `library-backup`, boards C1, C1b, C3, P1, T3):

- **SAVE**: `LAST SAVED 3 DEC, 22:10 · 6,849 SERIES · <the file's name>`, or
  `NEVER SAVED · 212 SERIES · ABOUT 180 KB, OR 340 MB WITH …`, then SAVE TO A
  FILE →, what is worth knowing first (where the file goes; on THIS PHONE that
  uninstalling the app deletes the library), the rule, and HOW ?, which opens
  HELP's part on it. In the web edition it stands under KEPT and CLEARED BY.
- **NIGHTLY COPY**, on a self-hosted computer with a copy
  ([`BACKUPS.md`](BACKUPS.md), "In SETTINGS").
- **A TV** says _From the computer or a phone_, with nothing to press.
- **A computer's page inside the phone app** saves through the app's door
  (`door`): its WebView saves no download, so the file goes to the app a piece
  at a time, as THIS PHONE's does, and Android asks where it goes. The row says
  ANDROID ASKS WHERE IT GOES before how to move the library, and the file keeps
  the computer's name. An app without the door (an APK from before it, or a
  WebView with no web message listener) adds no word to its user agent, and its
  row still says THE APP CAN'T SAVE A COMPUTER'S LIBRARY TO A FILE YET, with
  nothing to press: a press there would do nothing. `saverOf` (`view.ts`) tells
  them all by the user agent (`TsundokuSave/1` after the app's own token), for
  the rows and the screen.

## The screen

`/settings/save`. Its states are one page's, so ← and the browser's back leave
it whole: before, making, Android's sheet, saved, not saved.

- **Every number is of the file the choices make.** With reveal off the server
  counts only what shows and sends nothing else: a count no page draws would
  still be in the page's data. With reveal on and hidden series there, it sends
  both, and PUT THEM IN, HIDDEN or LEAVE THEM OUT picks which the screen reads.
- **With reveal off nothing on it changes with whether there are any.** The rule,
  A FILE HOLDS THE LIBRARY AS THIS SCREEN SHOWS IT, is on every one.
- **Reveal can run out while a file is made.** The numbers of a file with hidden
  series in it are then no longer drawn.
- **The password** is asked twice, goes in the request's body, and is kept
  nowhere after: SAVE AGAIN asks for it anew. Empty, it leaves SAVE off.
- **A state's title takes the focus, not its first button**: a held Enter would
  press that too. `role="status"` says the state aloud.
- **How big it will be** (`estimate.ts`) is a guess from the counts, said to two
  figures: 250 bytes a series, 21 an entry, 19 a reading, 300 a highlight, and
  the pictures as they are. Fitted to files written with 1 to 7,000 series; the
  spec writes three again and holds it within a half of each.
- **No time is said beforehand**: it differs several times over between a
  computer, a tab and a phone, and none but the computer was measured. While it
  is made, what is left is told from the share done, after three seconds.

### Following a save

The page sees bytes. How many series are in them, and that CANCEL really ended
the work, are the server's to say, so the page sends a random id with the save
(`follow`) and `/api/library-file/<id>` answers about it:

| Request            | Does                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `GET ?got=<bytes>` | how far it is: the state, series, bytes, and pictures that were gone. 404 for one it can't say anything of |
| `DELETE`           | stops it. Always 204                                                                                       |
| `POST`             | `{ name, bytes }`: the file is really saved; writes what SETTINGS says. Always 204                         |

- **DELETE is needed.** In a tab, letting a `fetch` go closes a port and never
  reaches the server's worker, which would make the file to its end.
- **Between a tab and its server nothing holds a stream back**, so there the
  server makes 8 MB past what the page says it has (`got`) and waits. A phone's
  page, which passes the file on slowly, never holds more than that, and a file
  for a page that is gone stops there.
- **A save with hidden series in it answers nothing to a request without reveal**:
  the GET is an unknown id's 404, and the other two say the same to anybody.
- Eight at once, in memory. One no page asks after for five minutes gives way; one
  that was made is known for a day, since Android's sheet can stay open that long.
- **If the last POST is lost** (a takeover, a restart) the file still exists: the
  screen says saved, and the row keeps its old line.

### What is remembered

One key of `settings`, `library_file_saved`: when, the name, the bytes, how many
series that show went in, how many hidden, and whether hidden ones were left out.
Only `lastSaved` (`record.ts`) reads it for a page. `· 3 HIDDEN IN IT` and
`· HIDDEN LEFT OUT` are in its answer with reveal on alone; a file saved with
reveal off while there were hidden series left them out too, and says so there.
The size is never said: it would be of a library the screen doesn't show.

### Each edition's way out

**A browser**, the web edition's tab or one on a computer's app, gathers the file
as a `Response`'s blob, which it may keep on its own disk, and hands it to its
downloads (`saveBlob`,
`src/lib/web/download.ts`).

**Nobody is told when the browser's own save fails.** A full Downloads folder, or
Cancel in the browser's dialog, reaches no page: the screen says Saved. What a
page can know is that the browser had no room to gather the file in, and only
then does it say THIS BROWSER HAS NO ROOM FOR THE FILE.

**CANCEL stands until the download starts.** The browser may still be finishing the
file once every byte has come, so `finish` asks again before it hands the file over,
and a save is told to the server only after it is known to be wanted.

**Inside the phone app**, THIS PHONE's page and a paired computer's alike, the
WebView has no download listener, so a blob's link does nothing there. The page
sends the file to the app a piece at a time, in base64, waiting for each answer
([`ANDROID.md`](ANDROID.md), "Saving a file"), and the app asks Android where it
goes: THIS PHONE's page through its own `tsundokuNative`, a computer's through
the door the app gives a paired computer's page (`tsundokuSave`), which answers
the same six calls and nothing else. The screen's words are the app's on both
(`viaApp`). Saved, closed, no room, nobody to ask and failed are each an
answer. A failure after the app had written over an earlier file the person chose
in the sheet says so: THE EARLIER FILE IS GONE in place of NOTHING CHANGED, and THE
LIBRARY IS AS IT WAS beside what is left of the file. A place that gives the file no name leaves it the one that was asked for.
TO DOWNLOADS is said only when the place is Android's own Downloads. THIS
PHONE's file is named for the phone's model, which the page passes on; the route
takes it from THIS PHONE alone, so a computer's file keeps the computer's name.
**Any other file the page saves goes the same way** (`saveBlob`,
`src/lib/web/download.ts`): SAVE A REPORT, HIGHLIGHTS' `.MD`, whatever a
`download` link names, which the layout takes wherever the app's door is. Its
callers are told nothing, as in a browser; what the app could not do is logged
in the page's console.

**Where the room is known first** (the browser's answer for the site, or the
app's for the phone, which needs the file's size twice while it copies) pictures
start off when they don't fit: `NO ROOM HERE FOR 340 MB · 120 MB FREE`.

#### Measured in a browser

On the workstation (Ryzen 5 5600X, load average 20 to 30, so the times are high),
headless Chromium and Firefox as Playwright ships them, from the press to the whole
file on disk. Memory is the browser's processes together (PSS, read every 150 ms):
at rest on the screen, then the most it reached.

| Build                      | Browser  | File     | Time | At rest | Most     |
| -------------------------- | -------- | -------- | ---- | ------- | -------- |
| self-hosted, the real file | Chromium | 340 MB   | 33 s | 299 MB  | 692 MB   |
| self-hosted, the real file | Firefox  | 340 MB   | 56 s | 556 MB  | 1,343 MB |
| web, the page's half       | Chromium | 340 MB   | 11 s | 398 MB  | 793 MB   |
| web, the page's half       | Firefox  | 340 MB   | 20 s | 524 MB  | 692 MB   |
| web, the page's half       | Chromium | 1,000 MB | 48 s | 399 MB  | 1,480 MB |
| web, the page's half       | Firefox  | 1,000 MB | 57 s | 526 MB  | 1,096 MB |

A file of 1 GB goes through both, so none is refused for its size. Pieces held by
the page until the end took Firefox to 2,086 MB for the first 340.

"The page's half" was given a stream made in the page in place of the server's
answer: no library of that size was ever made in a tab, where the worker that makes
the file is the rest of the cost. The largest a tab’s own server made whole here is 11 MB
(`web/tests/library-save.e2e.ts`). No
phone was measured.

## The reminder

Where one press can lose the whole library, a browser's and THIS PHONE's, a row in
the sidebar's foot says so: **SAVE THIS LIBRARY** over `NEVER SAVED · 212 SERIES, 14
DAYS` or `LAST SAVED 3 OCT · 1,204 READS SINCE`, above IMPORT LOG, and first in MORE
on a phone or a tablet (boards C8, C8b, P4). It is a link to the screen with ✕
beside it, two focus stops. Never a band, a sheet or accent. `reminder()`
(`src/lib/library-file/reminder.ts`) is the whole rule, with the clock given:

| Rule          |                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------- |
| It shows      | never saved, from 20 series or 7 days; or the last file is 30 days old and 500 were read since |
| It goes       | once saved; with ✕, for 30 days; with STOP REMINDING in SETTINGS' SAVE row, for good           |
| It comes back | REMIND ME, in STOP's place; at once, if it is due, whatever ✕ said                             |
| Never         | on a self-hosted computer, on a TV, or for a library with no series that shows                 |

- **Every count is of what shows with reveal off, whatever reveal is**, so it is the
  same row with the same words either way.
- **The library's age** is that of its oldest series by `indexed_at`, written when a
  series is first stored and never again. `added_at` is the source's date and
  `arrived_at` moves with each chapter.
- **A read** is a chapter or an episode with a `finish` or a `mark_read` after the
  last file, once however often. An import writes the dates it was given, so what was
  read before doesn't count.
- ✕ and STOP are the library's, one key of `settings` (`library_file_reminder`).
  Saving clears ✕ and leaves STOP. STOP REMINDING is drawn while the library was
  never saved or the reminder is due; just saved, there is nothing to stop.
- **Every screen's load asks it**, so nothing is counted that the answer doesn't hang
  on, and nothing at all on a computer's. At 7,000 series with 24,500 read since the
  last file: 24 ms.

In the web edition SETTINGS' CLEARED BY ends with `NEVER SAVED TO A FILE` or `SAVED 3
DEC`. On THIS PHONE that row and KEPT still speak of a browser ([`PARITY.md`](PARITY.md)).

## Opening

OPEN A FILE is `/import`, the one pick screen for a library file and a phone app's
backup ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)), in all three editions. This is
what the library file's own half does: `kept.ts`, `open.ts`, `swap.ts`,
`putback.ts` and `opened.ts` in `src/lib/server/library-file/`.

### The way in

- **Told apart by its first bytes** (`MAGIC`), never by its name. They are in the
  upload's first piece, so each kind has its own limit: 100 MB for a backup, 1 GB
  for a library file, refused before a byte is kept.
- **The pieces go through one open file**, not an append: in a tab an append writes
  the whole file again for each 256 KB.
- **A phone's input has no `accept`.** Android greys out a file whose ending it has
  no type for, and it has none for `.tsundoku`.
- **THIS PHONE** gives its WebView the phone's own file sheet
  ([`ANDROID.md`](ANDROID.md), "Choosing a file"), so the page, the upload and every
  refusal are the ones a tab has.
- **A TV is refused at every door**, by `tvAsks`: a request in a tab carries no user
  agent.

### The preview

- **One pass, kept.** Checking a file reads and decrypts all of it, so what it holds
  (`holds.ts`) is gathered in that pass and kept in memory: two files at most, an
  hour each. Read again when it is gone.
- **A locked file says only its size** until its password is right. The password
  comes in a form's body and is kept with what the file holds, in memory and nowhere
  else: after a restart, a takeover or the hour, the page asks again.
- **With reveal off it is the preview of the file reveal off would have saved**
  (`viewOf`): not only the hidden series go, but each shelf, source, extension,
  repository, server and cloud that is there only for one, by the writer's rule. So
  do the source and the place of a part hidden here, and of a series hidden here as a
  whole, with that source's extension and repository ("Hidden, four ways").
- **SERIES HIDDEN IN THE FILE COME IN HIDDEN** is on every preview, whatever the file
  holds.
- **The room** is a guess from the counts (`roomToOpen`), with the copy for UNDO. A
  computer answers how much there is itself; in a tab and on THIS PHONE the page asks
  the browser or the app. What doesn't fit is said before anything starts, with OPEN
  WITHOUT PICTURES when that would.

### What opens here

A series is told by its keys, never by its kind (`places.ts`): a source's, a book
server's, a cloud's, a picked folder's, or a computer's library folder. Each is then
one of (`here.ts`):

| It is                 | When                                                             |
| --------------------- | ---------------------------------------------------------------- |
| READ NOW              | its source is installed, its server added, or its files are here |
| WAIT FOR AN EXTENSION | a source's, and one of its sources is not installed              |
| WAIT FOR THEIR FILES  | this edition can reach the place once the reader sets it up      |
| NOT YET HERE          | this edition has no way to it ([`PARITY.md`](PARITY.md))         |

A computer has no way to a picked folder of comics or a cloud; THIS PHONE none to a
folder, a computer's disk or a cloud. They come in all the same, with their reading.

### The open

Run in the queue every import and scan takes (`runTask`, `import/index.ts`), with a
`scan_jobs` row for the library's band:

1. **A copy of the library** for UNDO (`VACUUM INTO`), in the import area.
2. **The file is filled into a database of its own** (`fillLibrary`), climbed and empty,
   beside it. This is the step with progress. The highlights' pictures wait in a folder
   of the open's own, `.opening-<id>/` in the folder they will live in, and the chosen
   covers in one of the same name in theirs: the two can be on different disks, and
   putting a picture in its place is a rename.
3. **Everything moves into the library in one `IMMEDIATE` transaction** (`takeIn`),
   which also writes the import's row and ends its job.

So a closed tab, a crash or a full disk leaves the library as it was: only step 3
touches it, and it happens or it doesn't.

- **The database's file is never swapped**: the timers hold the same one open, and the
  sign-ins, devices and extensions are in it too.
- **Ids come from above every id ever used** here, in the copy, and by an open since
  undone: a device keeps chapters by their entry's id.
- **What was deleted here comes in**, and its tombstones are lifted at no source's scope
  and at its own: opening a file is asking for what is in it, as ADD is.
- **Nothing is sent** to a tracker for what the file had read, and a unit it maps to
  Ranobe is marked as told already.
- **After it**: the file's repositories are read, then links and covers, as after an
  import. Not before: an address from a file is asked nothing until its reader opened it.
- **What a dead process left** goes with the library's first page after a start, where
  the log is read, and hourly (`tidyOpens`).

Measured on the workstation (Ryzen 5 5600X, Node 24.16.0) while other work kept its load
at about 35, 7,000 series, 50,000 entries and 210,000 readings:

| Step                             | Time   |
| -------------------------------- | ------ |
| The check                        | 2.2 s  |
| The copy                         | 0.07 s |
| The fill                         | 7.8 s  |
| The transaction                  | 1.4 s  |
| UNDO's transaction, of all of it | 3.3 s  |

With 250 pictures, a file of 335 MB: upload and check 5.1 s, fill 10.0 s, the same
transaction, 407 MB of RSS at most. The transaction holds every other writer, whose
`busy_timeout` is 5 s.

In a tab, on the same machine (load 16 to 20), as Playwright ships the browsers, Firefox's
profile on a spinning disk:

| What                                    | Chromium | Firefox |
| --------------------------------------- | -------- | ------- |
| Upload, check and preview, 7,000 series | 1.4 s    | 5.9 s   |
| The open, 7,000 series, 56,000 entries  | 12 s     | 27 s    |
| Upload and check, 21 MB                 | 2.4 s    | 7.5 s   |
| The same, a Mihon backup of 21 MB       | 1.8 s    | 10.8 s  |
| Upload and check, 300 MB                | 22 s     | —       |
| The open, 300 MB in 300 pictures        | 25 s     | —       |

Firefox with 300 MB was not measured to its end, and no phone was.

**The page asks again only after an answer** (`follow.ts`). SvelteKit drops a refresh when
the next begins, so a poll on a clock never drew anything once an answer took longer than
the clock: the open had ended and its page stood still.

### The merge

Into a library with series, `merge.ts` says what happens to each, and it is one answer:
the preview draws it and the write follows it. Nothing here is lost.

**The same series** is told by key, never by a chapter's address, which two mirrors of one
site share. In this order: the file's own key, its seasons' and its grouped books'; one
this library moved away from; one the file did. One with no key at all is the same by its
title, its kind and when it was made.

- **A show merged here and not there**, or the other way: each season's chapters go where
  the season is, under the number that season has here (`numberHere`, `facts.ts`), with its
  link and its answer. That is its facts row's number, or for a series whose own key it is
  and that has none, the one number its episodes carry; a series whose episodes carry several
  is no one season, and the file's number stays. A key two seasons share is no one season
  either, here or in the file, so the file's number stays; so does an own key that a season
  with a facts row and a season without one both read. A season that is a flat list here
  takes its chapters with no number, and its link and its answer come in at season 0, a flat
  list's season. A season that comes in as a series of its own keeps the file's numbers, and
  so does a season found through a key a series here left, whose seasons can be several of
  the file's.
  The preview reads the file's numbers by the same rule (`seasonNumbers`, `holds.ts`, which
  the open's `factsOf` calls too), from every entry its one pass gathers, read or not, so it
  maps and pairs the seasons as the write does: a key whose read episodes carry one number
  and whose unread ones another is no one season in the preview either.
  Highlights keep the season they were made in: whether two are the same includes it.
- **A season nobody here holds comes in as a series of its own** (`goes`, `facts.ts`), whether
  one season of the show is here or several. Put into the series that has another season, its
  chapters would take that season's key, and the next open of the same file would not know
  them: each one added them again. It has the season's key, its name where the file has it, and
  the show's rating, FAV and shelves; what is said of the show's own season (its link, its
  address, the keys it left) goes to whichever of the two that is. It joins the Work its other
  seasons are in. The preview counts and lists it as one more series, and new.
- **A group of the file's whose books are single series here**: each book's reading goes to
  the book; the group's own rating and shelves go nowhere; books not here come in as the
  file's group.
- **Only browsed on one side** and in the library on the other: one series, in the library.

**The same chapter** is told by its address, a former one too, else by its file, else by
number within the same season or book, a season told by its key: an episode of the file's
season 2 whose address changed is found by its number in that season here, whatever number
the season has here. A chapter this library never listed comes in with its
reading, and is not downloaded.

| What                              | After                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Read in the file                  | read here, unless it was marked unread here later                                                                                        |
| The place inside a chapter        | the further of the two: the page, then inside the same page its `last_offset` (a text's character, a strip's place stored with its page) |
| A chosen cover                    | this library's, BACK TO AUTOMATIC included; the file's, whole, where none was ever chosen here, since its picture may exist nowhere else |
| The reading log                   | joined: the same chapter, kind and moment once. So are the rows removed from HISTORY                                                     |
| Rating                            | this library's; the file's where there is none, or with TAKE THE FILE'S                                                                  |
| FAV, shelves                      | joined, a shelf by its name whatever its case                                                                                            |
| Title, kind, tags, links, answers | this library's; the file fills what is empty. A link doesn't replace the answer "none"                                                   |
| What was set here, and whose      | this library's, a synopsis emptied here included; one filled from the file brings whose it was                                           |
| Highlights                        | added; one that marks the same place, made at the same moment, is the same. Its note stays                                               |
| Works                             | one none of whose parts is in a Work here comes in; new parts join the Work their others are in                                          |
| Settings                          | this library's, unless ALSO TAKE ITS SETTINGS                                                                                            |
| A source's switches               | the file's, for a source this library neither has nor set anything on                                                                    |

**The preview's example of a series that moves** names the furthest chapter read in the
file, and the one MOVES TO says it will be read to after (`merged`, `merge.ts`). The file's
is ordered by the file's own season numbers; the one after by the numbers here, where the
write puts the file's chapters: a chapter only the file has is ordered among this library's
under the number its season has here (`Match.seasons`), so a season here that is read
further, under another key, stays the one after.

**Opening the same file twice changes nothing the second time**, and
`tests/library-merge-db.spec.ts` compares every row.

### Hidden, four ways

| In the file | Here   | With reveal off                                                                            |
| ----------- | ------ | ------------------------------------------------------------------------------------------ |
| shown       | shown  | counted                                                                                    |
| shown       | hidden | counted nowhere, the heading and SEE ALL included; stays hidden; takes the further reading |
| hidden      | shown  | not counted; stays shown                                                                   |
| hidden      | hidden | not counted                                                                                |

With reveal off, a series shown in the file and hidden here names nothing it is from either: a source only
such series are from is in neither SOURCES IT NEEDS nor REPOSITORIES, nor is its extension, its
repository or a server or cloud only they are at (`viewOf`, `holds.ts`).

TAKE THE FILE'S reaches only the series the preview counted: a rating nobody was shown is
never changed. Mihon's preview counts a series hidden here as new (`previewBackup`); this one
does not.

**A group or a show with a part hidden here** is told as its shown parts alone. The series
shown are asked first at each step (`matcher`, `facts.ts`), and a chapter that goes to a
hidden one is in nothing the viewer is given: no count, no example, no number of REPLACE's,
neither as this library says it nor as the file does. Nor is what the hidden part is from:
its source is named neither in SOURCES IT NEEDS nor in FROM N SOURCES, no row's standing
waits for it, and neither is its extension's repository listed; a group whose first book is
the hidden one is told by the place of the next, so the hidden book's server or cloud is
named nowhere, and a show whose own season is hidden is named by the first source left, as
the file names it.
That is asked of each key of the file's series (`toldPart`, `facts.ts`), so a part with no
chapter listed counts too. LEFT TO DO's repositories row names no such repository after the
open either, though the open adds every repository of the file here whatever reveal is
(EXTENSIONS lists them all): what it keeps for a viewer with reveal off is what the preview
told one as the open began ("What is left to do"). A chapter nobody has opened goes by its
book or its season (`unsaid`, over every chapter of the file's: `Chapter`, `holds.ts`), and its
readings and highlights go with it. **Only the sizes are whole**: what the file weighs and the
room it takes are the disk's. The hidden part's reading still moves forward, unsaid. The rating, FAV and shelves are a shown part's, or for a group nobody's. One
whose every part is hidden here is counted nowhere, unless the file's has a book or a season
this library hasn't: that comes in as a new series of what is left.

A library of hidden series alone looks empty with reveal off, and is answered as an empty
one, so the file's settings come too.

### REPLACE THIS LIBRARY

**It removes what SAVE would have put in a file**, by the same `goesIn(mode)`. With reveal off
every hidden series stays exactly as it is, with its shelf and its highlights, and a Work of
hidden series stays too (one left with a single part ends, as it does when the other is
deleted: doc/WORKS.md). Nothing on the sheet says so; a file's series that is hidden here brings nothing. **That is
asked of each series here a chapter goes to**, not once of the file's series: of a group with
one book hidden here, the hidden one keeps every row, and the others take theirs.

- **A series both have keeps its row and its files.** Its reading, rating, FAV and shelves are
  cleared, and the merge then gives it the file's, backwards too.
- **Only the ones the file doesn't have are removed**, and no tombstone is written for them.
- **The pictures of the highlights it removes are set aside** (`.undo-<id>` beside `pages/`),
  since a sweep deletes a clip no row names, a tab's clip's subtitles with its copy, found
  by its name in `clips/`. UNDO puts them back; they go with the copy. A process can die
  between the moving and the commit, on either side of either, so `removeUndo` gives back
  whatever the library still names before it deletes the folder: a subtitle by the copy's
  name among the set-aside folder's own files, since the live `clips/` has none of them
  then (`bringBack`).
- **SAVE IT FIRST →** goes to SAVE, whose ← comes back to the preview, which says it was done.
- Settings follow the same tick as the merge.

Timed as above, at a load of 16: the preview takes 0.6 s a load on Node, and the transaction
1.1 s for the same file again, 2.1 s for a merge that moves 4,700 series, 3.6 s for REPLACE.

### What is left to do

LEFT TO DO HERE is asked of the library each time it is drawn, on the result and in the
log's entry. The row keeps what the file needed (`needs`), never whether it is done, so a
row ticks wherever in the app it was done. With reveal off, a row only hidden series need
is not there.

**What it keeps for reveal off is what the preview with reveal off named**, worked out
when OPEN is pressed from the library as it stood then, by the one function the preview
asks too (`toldOfFile`, `facts.ts`), whatever reveal the open itself was done with. So the
repositories row names no repository that only a series or a part hidden here came from, and the shelves
UNDO counts leave out one that only a series hidden here is on. It is kept as it was then: a
series hidden after the open still has its repository named, and whether the row is done is
still asked each time. A row written before this rule keeps the list it
was written with. The progress is not that list: it counts every series the file shows, as
the write passes them (`follow`, `open.ts`).

A tracker the file names is a sign-in for later, in the preview and as a row here, where
this install can sign in to it at all: with its own app, or with the web build's public
one at this origin (`canSignIn`, [`TRACKING.md`](TRACKING.md), "In the web edition").
Anywhere else it is under NOT YET.

### UNDO

Until the next open **has succeeded**, or for seven days (`UNDO_MS`). In a tab, an UNDO
lost with the tab that ran the server (doc/WEB-EDITION.md, "Taking over") may have run:
the sheet stays open, says UNDO NOT CONFIRMED · TSUNDOKU DID NOT ANSWER and reads the
library again, never IT WAS NOT UNDONE. A sheet whose numbers got no answer says the
server did not answer, not that it can't be undone any more. It climbs the copy
first, since the app may have been updated, and makes the library equal to it in one
transaction (`putBack`), leaving alone what is the same. `putback.ts` says for every table
which it is:

- **back**: the library itself. Everything since goes, not only the reading: a series
  added, a shelf made, a rating. The sheet counts them first.
- **gone**: a fact of this disk, or something made again. It comes from the copy only for a
  series or an entry that isn't here any more: a chapter downloaded since stays downloaded.
- **stay**: the repositories, extensions and plugins, sign-ins, devices, downloads asked
  for, the log of imports.
- **sends**: what waits to be told to a tracker since goes; nothing comes back, since the
  copy's may have been sent.

A key of `settings` goes back when a library file could have brought it. A series is the
same one only with the same id **and** the same `added_at`: SQLite gives a deleted one's id
to the next. The highlights' sequence is never set back.

The pictures the opened library named and the restored one does not are deleted, a clip's
subtitles with its copy: both lists read the live `clips/` for them, once before the
transaction and once after the set-aside ones are back. What an open that died had put in
place under ids never given (`tidyOpens`) goes the same way, subtitles included.

**What a merge needs of a new column or table**: a column of a series or an entry in
`tables.ts`' `cols` comes in with a new series by itself. For one that is here already,
`FILLS` (`swap.ts`) names the columns the file fills when they are empty, and a table in
`SERIES_CHILDREN` or `ENTRY_CHILDREN` adds the rows this library has none of.

Whose each of a series' facts is ([`SERIES.md`](SERIES.md), "How a fact is kept") is in the
file and not in `FILLS`: a fact's marks mean nothing without the value they are about, so
they come with a synopsis or a status that is filled (`WHOSE`) and at no other time. A
title is never empty, so its marks, the other names and the names taken off the list stay
this library's. `backup_said` is this install's and stays out. A file saved before the marks
existed has none, and its renames are read from its other names as ours were
(`markUnmarked`); `tests/library-open-db.spec.ts` opens one such file.

**A new table** turns `tests/library-open-db.spec.ts` red until `PUT_BACK` names it. A new
column needs nothing, unless it is this disk's: then it goes in `NOW`.

### What the row keeps

`imports.app` is `tsundoku`, and `outcome.file` (`outcome.ts`) holds what each viewer may be
told, as `shown` and `all`: `needs.shown` is what a viewer here with reveal off was told as
the open began ("What is left to do"). **It names hidden series, so no load hands the row on**: every
page's answer is made by `opened.ts`. Its columns and the job's count only what shows, since
the band draws them whatever reveal is.

### When it goes wrong

| What                      | Where it is said                                                       |
| ------------------------- | ---------------------------------------------------------------------- |
| Any refusal below         | under the pick screen, and in the log as NOT READ                      |
| No room, or it ran out    | on the preview before it starts, or on its own page with OPEN IT AGAIN |
| The tab or the app closed | on the next visit to the library, once; STOPPED in the log             |

A file cut short can say only how much arrived: it is written as it is made, so its size
isn't in it. A file whose open stopped is kept a day, to open again.

### The reader itself

```ts
const file = await openLibraryFile(source, { password }); // the header and the password
const { manifest, counts } = await file.checked(each); // the first pass: writes nothing
const { left } = await fillLibrary(db, file, { rootFor, pictures }); // the second
```

- **`source` is a size and a "read these bytes at this place"**: `fromBlob` for
  a picked file, `fromHandle` for an open one on Node. It is read twice.
- **The first pass checks everything**: every block, every record against its
  shape, every reference, every count. `each` sees each record, for a preview.
- **The second goes through the same checks again** while it writes, so a file
  that changed in between is refused. It writes in transactions of up to 2,000
  records.
- **The database is the caller's**: climbed, with no library in it (one with
  series is refused), and never the app's own. If the second pass throws, it is
  half full, and the caller's to throw away.
- **`rootFor` says where each series is filed**, since no root travels;
  `rootsUnder(library)` files them where ADD files new ones.
- **`pictures` is a sink** given the new highlight's id, what the picture is and
  its type, and a subtitle's language and number; the path it answers is stored,
  but for a subtitle, which is found by its name. Without one, highlights come in
  with no copy.
- **`left` is what the file names and can't bring**: extensions (no APK),
  plugins (no file), servers, trackers and clouds (no sign-in). Repositories,
  and what was set on each source, are written.

### What the check refuses

Besides damage: a record it doesn't know, a field that isn't what it should be,
a reference to what isn't there, anything twice that the database holds once (a
cover or a clip's still twice, of any types), a picture on a highlight that has none, a subtitle of anything but a clip whose copy came
before it, one subtitle twice by the name it would have, a language or a number past its
bound, a path that is absolute, climbs out, or is
Windows' (a drive letter, a backslash) on every platform, and an address that
isn't the web's. A link or a picture's address is `http:`, `https:` or has no
scheme. What a source calls a chapter may be any text of its own (`novel:12`),
except a scheme a browser runs.

## The route

`POST /api/library-file` (`src/routes/api/library-file/+server.ts`), a JSON body
with everything optional: `pictures` (on unless `false`), `hidden` (`true` puts
hidden series in, and only while reveal is on), `password`, `follow` (above) and
`model` (a phone's, for the name; read on THIS PHONE alone). It answers the
file as a stream, with `cache-control: no-store` and no count in any header.

- **A POST, though nothing is written**: a password in an address is kept in
  histories and logs.
- With reveal off, a body that asks for hidden series gets the ordinary file,
  and nothing in the answer says so.
- An empty password is refused (400) rather than taken as none. The TV is
  refused (403).

**The file's name** is `tsundoku-<install>-<day>.tsundoku`: never a title, a
count, or whether anything in it is hidden. The install is the computer's name,
`web-firefox` or `web-chrome` in a tab, and the phone's model on THIS PHONE
(`phone` when the app doesn't say). `fileName` (`src/lib/library-file/name.ts`)
is the page's too, which shows the name before there is a file.

## The three editions

One code. In the web build the database is `web/sqlite.js` and the pictures
come through `web/fs-promises.js`; the file's own half needs no stand-in.

## Limits

`src/lib/library-file/limits.ts`. The file is foreign input, so everything it
can make a reader keep has an end, far above a real library: 1 MiB a piece, 32
million characters a record, 12 brackets deep, 1 GiB of text, 2 GiB a picture,
200,000 series, 5 million entries, 20 million readings, 500,000 highlights.

A piece stops unpacking at its limit. It is given to the decompressor 16 KiB at
a time (`through`, `pieces.ts`), because a browser inflates a whole chunk before
its first answer can be read. What is made past the limit is at most one
slice's worth: deflate grows at most about 1,032 times, so about 16 MiB.

## Refusals

`LibraryFileRefused` carries its reason as data (`refusal.ts`); the screens
word it.

| Reason               | With                                   | When                                               |
| -------------------- | -------------------------------------- | -------------------------------------------------- |
| `not-a-library-file` |                                        | it doesn't start as one                            |
| `cut-short`          | `got`, the bytes that arrived          | its trailer isn't there                            |
| `damaged`            | `what`, for a log                      | a check fails, or it says something no library can |
| `newer`              | `format`, `app` (its version, or null) | its format's number is past this one's             |
| `locked`             | `bytes`, its size                      | it is locked and no password was given             |
| `wrong-password`     |                                        |                                                    |
| `too-large`          | `what` and `limit`                     | a limit above                                      |

A file cut short can't say how much there was: it is written as it is made, so
its size isn't in it.

## Tests

- `tests/library-file-domain.spec.ts`: the container, the password, the limits
  each on it and one past it, and every refusal; a clip's subtitles, two of one
  language, one twice by its name, a hostile language and their bounds, and a file
  of format 2 refused as newer by a reader of 1, which, climbing through `STEPS[2]`,
  is also the check's word that a format-2 file still opens; a clip's PNG still, and
  a file with one refused as newer by a reader of 2; two stills of one clip, of two
  types, refused.
- `tests/library-file-hidden-db.spec.ts`: the hidden rule, what is in no file at
  all, and a library that changes while it is saved.
- `tests/library-file-db.spec.ts`: the round trip, by records and by the
  database's own rows; the list of tables; files cut, changed and reordered; a tab's
  clip's subtitles byte for byte, none WITHOUT PICTURES, none after a copy gone, changed
  or said not whole; two of one name in two cases saved as one, the other counted
  missing, and the file opening; the other names that repeat one (` en`, `01`, 0) and a
  number under 1 counted missing, with the lane's own name kept; and `clips/` listed
  once over a save of many clips; a tab's PNG still byte for byte under its type, and a
  file of format 2 filled, its still, copy and subtitle where they were.
- `tests/web/library-file.spec.ts`: both halves over the web edition's
  stand-ins, against Node's bytes.
- `tests/library-file-flow.e2e.ts`: the route on the built self-hosted app.
- `tests/library-save-db.spec.ts`: following a save, what is remembered, the
  rows, the estimate; and that with reveal off every answer is the same for a
  library with hidden series and one without.
- `tests/library-save-flow.e2e.ts`: the screen on the self-hosted app, to a file
  on disk, at each drawn width in both themes, and the same comparison drawn.
- `web/tests/library-save.e2e.ts`: a tab's download, CANCEL ending the worker's
  work, a takeover, and THIS PHONE with the app stood in for.
- `tests/library-open-db.spec.ts`: the open and UNDO through the upload and the database:
  what comes in, a clip's subtitles named by its new id and by their language made safe,
  a tab's PNG still named by its new id as a PNG through the open's own sink,
  a process killed at two steps, the seven days, an older copy, what goes back and what
  stays; and that with reveal off every answer about a file is the one the same file
  without its hidden series gets.
- `tests/library-open-flow.e2e.ts`: the screens on the self-hosted app, a file of each
  edition, every refusal, each drawn width, the keyboard alone, and the same comparison
  drawn.
- `tests/library-merge.spec.ts`: each rule of the merge at its edge, and the place and the
  reading for every combination of four moments, twice.
- `tests/library-merge-db.spec.ts`: the merge and REPLACE through the database: the same file
  twice, the preview's numbers and the write's, UNDO, a clip's subtitles set aside and
  back past a sweep and a killed process, and the four hidden ways.
- `tests/library-merge-flow.e2e.ts`: both on the self-hosted app, SAVE IT FIRST and back, and
  a picture and a clip that return.
- `web/tests/library-open.e2e.ts`: from a computer to a tab to THIS PHONE and back, the merge,
  REPLACE, UNDO, and a tab closed halfway.
- `FileChooserTest.kt`: a file input's answers, but for the sheet, which is a person's.
- `tests/library-reminder.spec.ts`: the reminder's rules, each at its edge and one
  past it, and its facts of a library with hidden series.
- `web/tests/library-reminder.e2e.ts`: its row at each width, ✕, STOP and back.
- `LibrarySaveTest.kt`: the app's half, but for the sheet, which is a person's.
- `web/tests/library-file.e2e.ts`: a library made in a tab and read by Node, the
  reader in a worker of Chromium and Firefox given Node's file, and the same
  save on THIS PHONE with the app stood in for.

`src/lib/server/library-file/sample.ts` makes the library they share, with and
without its hidden half. Nothing the app runs imports it.
