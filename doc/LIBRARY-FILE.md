# The library file

SAVE THIS LIBRARY writes a library to one file, `tsundoku-<install>-<day>.tsundoku`,
and any tsundoku opens it: the self-hosted one, the web edition, the phone app's
own library. It is the same code in all three. It is not a backup of the
database ([`BACKUPS.md`](BACKUPS.md) is that), and not Mihon's backup.

- `src/lib/library-file/`: the file itself. Sealing and locking
  (`container.ts`), packing (`pieces.ts`), the records (`records.ts`,
  `tables.ts`, `settings.ts`), the checks (`check.ts`) and the reader
  (`read.ts`). No database and no `fs`.
- `src/lib/server/library-file/`: the half that reads a database and fills one.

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

A picture carries no path: what it is (`copy` or `still`) and its type (`webp`
or `mkv`). `picture-end` says how many bytes came and whether they are the
whole picture; one whose file changed while it was read is dropped by the
reader.

### The format's number

`FORMAT` is an integer apart from the app's version, and "newer" is decided by
it.

- **A field a reader may pass over** doesn't raise it. A reader skips a field it
  doesn't know, and takes the default for one that isn't there.
- **A change an older reader would get wrong** raises it, a new record type
  included: an unknown type is refused, never skipped. `STEPS[n]` then turns a
  record of format n into records of n + 1, and an older file climbs one step a
  number.

## What is in

`src/lib/library-file/tables.ts` names every table and every column of the
database, in or out with the reason; this is the summary.

| In                                                                                             | Out                                                                                                                                               |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Series and entries: titles, sources, addresses, covers' addresses, kind, rating, FAV           | Files, pages, covers, hashes, crops, OCR text: facts of this disk, or made again                                                                  |
| Progress, and the whole reading log with the day each reading was on                           | Folders of this machine: `roots`, `series.path`, the picked folder                                                                                |
| Shelves, Works, editions, books' origins, a merged show's seasons with their sources and links | UNGROUP's way back for a merged show (`season_merges`)                                                                                            |
| Links to AniList, MAL, TMDB and Ranobe, and the answers given about them                       | What those services hold: tracker state, queues to send, candidates, relations                                                                    |
| Highlights: text, note, colour, place, orphans; their pictures and clips when asked            | A deleted highlight waiting to be purged                                                                                                          |
| ALL DEVICES settings, BROWSE's languages, the player's last choice                             | A device's own settings, the TMDB key, `reveal_key`, the download queue's pause, GET STARTED's skipped steps                                      |
| Repositories, and the names of installed extensions and plugins                                | **An extension's own settings** (`engine_preferences`): they can hold an address, a password or a key, and nothing says which. They are set again |
| What was set on each source (pinned, OFF HISTORY, NEVER TRACKED, its kind)                     | Sign-ins, tokens, paired devices, unlock credentials                                                                                              |
| A server's name, address and user name; a tracker's and its account's name; which cloud        | Its password or key. A key in the address is written `{key}`, `user:password@` is taken out, and so is a `token=` or a `key=` in a repository's   |
| HISTORY's browsing records, marked `browsed` and not counted as series                         | `imports`, `scan_jobs`, `tombstones`, `remembered_series`, `lookups`, `mined`: each names series that may be hidden or long gone                  |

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

## Opening

Nothing in the app reads a file yet: there is no route that takes one.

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
  its type; the path it answers is stored. Without one, highlights come in with
  no copy.
- **`left` is what the file names and can't bring**: extensions (no APK),
  plugins (no file), servers, trackers and clouds (no sign-in). Repositories,
  and what was set on each source, are written.

### What the check refuses

Besides damage: a record it doesn't know, a field that isn't what it should be,
a reference to what isn't there, anything twice that the database holds once, a
picture on a highlight that has none, a path that is absolute, climbs out, or is
Windows' (a drive letter, a backslash) on every platform, and an address that
isn't the web's. A link or a picture's address is `http:`, `https:` or has no
scheme. What a source calls a chapter may be any text of its own (`novel:12`),
except a scheme a browser runs.

## The route

`POST /api/library-file` (`src/routes/api/library-file/+server.ts`), a JSON body
with everything optional: `pictures` (on unless `false`), `hidden` (`true` puts
hidden series in, and only while reveal is on) and `password`. It answers the
file as a stream, with `cache-control: no-store` and no count in any header.

- **A POST, though nothing is written**: a password in an address is kept in
  histories and logs.
- With reveal off, a body that asks for hidden series gets the ordinary file,
  and nothing in the answer says so.
- An empty password is refused (400) rather than taken as none. The TV is
  refused (403).

**The file's name** is `tsundoku-<install>-<day>.tsundoku`: never a title, a
count, or whether anything in it is hidden. The install is the computer's name,
`web-firefox` or `web-chrome` in a tab, and `phone` in the phone app, whose
server isn't told the phone's model.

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
  each on it and one past it, and every refusal.
- `tests/library-file-hidden-db.spec.ts`: the hidden rule, what is in no file at
  all, and a library that changes while it is saved.
- `tests/library-file-db.spec.ts`: the round trip, by records and by the
  database's own rows; the list of tables; files cut, changed and reordered.
- `tests/web/library-file.spec.ts`: both halves over the web edition's
  stand-ins, against Node's bytes.
- `tests/library-file-flow.e2e.ts`: the route on the built self-hosted app.
- `web/tests/library-file.e2e.ts`: a library made in a tab and read by Node, the
  reader in a worker of Chromium and Firefox given Node's file, and the same
  save on THIS PHONE with the app stood in for.

`src/lib/server/library-file/sample.ts` makes the library they share, with and
without its hidden half. Nothing the app runs imports it.
