# The reading log

`reading_events` is an append-only record of reading: one row per open, page
turn, finish and close, plus one per manual mark read or unread. It is written
**ahead of the features that read it** (history, reading time, stats, tracker
sync): any of them can be summarised from a log any number of ways, but none
can be rebuilt from a log that was never written. See "Who reads it".

## Who writes it

- **`POST /api/reading`** (`src/routes/api/reading/+server.ts`) is the
  reader's one call. It checks the entry is readable, a hidden one only while
  reveal is on, and then, unless incognito is on, calls `recordReading()`. It
  answers `{ saved }` either way ([`PRIVACY.md`](PRIVACY.md)).
- **`recordReading()`** (`src/lib/server/series.ts`) does the write.
  In a single transaction it appends the event and moves the entry's
  `last_position` / `last_offset` / `last_opened_at` (and `read_at` on
  `finish`), so progress and the log can never disagree ("The place beside
  the page", below). It refuses an entry that isn't in the named
  series and writes nothing. The reader ([`READER.md`](READER.md)) posts to
  `/api/reading` and nothing else to record progress: open, page (once
  settled), finish, and close, by a beacon only when the page itself goes.
- **Each event carries the id its device gave it** (`id` in the body, kept as
  `client_id`, migration 100), and an event whose id is already logged is a
  repeat (two tabs sending one kept event, an answer lost after the server
  took it): `recordReading()` writes nothing for it, position included, and
  the route sends nothing on (no tracker, no OPDS progress) and answers
  `{ saved: true, repeat: true }`. An event with no id, from an older client,
  is recorded as before; rows written before migration 100 and every other
  writer's carry none ([`OFFLINE.md`](OFFLINE.md), "Reading offline doesn't
  lose stats").
- **`markEntries()`** logs `mark_read` / `mark_unread`, but only for entries
  that actually changed state. A manual mark counts as finished, never as time
  spent.

## The place beside the page

`entries.last_offset` is the finer half of a place, beside `last_position`.
An event's `offset` writes it whenever the event has a page, and an event
with a page and no `offset` clears it, so a stale one never outlives the page
it belonged to. Its meaning follows the entry's kind:

- **A text entry:** the character in paragraph `last_position`
  ([`TEXT-READER.md`](TEXT-READER.md)).
- **An image entry:** how far down the page the vertical strip's reading line
  was, in ten-thousandths of the page's height, 0 to 9999, stored with the
  page it was measured on: page × 10,000 + the place
  (`src/lib/reader/strip-place.ts`; [`READER.md`](READER.md), "The place in
  the page"). The reader takes it only when that page is `last_position`. The
  strip sends it with `open`, `page` and `close`; the paged
  modes send none, so a page read there clears it. A row from before it, with
  NULL, opens the page at its top; no migration, since the column was already
  there and carried everywhere a place goes.
- **An episode:** none; `last_position` is the second.

Where it travels: the library file (`entries.last_offset` in `tables.ts`, and
its merge's "the further of the two" compares it inside the same page,
[`LIBRARY-FILE.md`](LIBRARY-FILE.md)), a swap and an import's fold, MARK
UNREAD (which clears it) and MARK READ THROUGH's UNDO (which puts it back,
[`SERIES.md`](SERIES.md)). The importers from other apps (Mihon, Aniyomi,
LNReader) bring only a page and write no `last_offset`: a chapter they bring
in opens at that page's top.

Every other writer that moves or clears `last_position` clears `last_offset`
with it, by the same rule as an event's: the place goes with the page it was
in. An import that brings a newer opening with a page (`import/write.ts`; with
no page it keeps both), a duplicate book's KEEP (`dupes.ts`, whose further page
is another copy's, so that copy's place is not carried either), a book's
UNFOLD (each edition's page mapped onto its own pages, `books.ts`; the book's
own entry keeps its place), FORGET of a browsing record (`browsing.ts`), and a
take-out the scan brings back (`import/picked.ts`, whose memory keeps no
place). The duplicate chapters' pass (`duplicates.ts`) runs after every import
and every swap and mostly writes the representative's own page back: that
keeps its place, and only a page carried from another copy clears it. Those
writers did not clear it before, so a row one of them moved earlier keeps the
old value until the chapter is next read: the strip refuses it, since a
strip's place names its page, but a text can still open that paragraph at the
old character. No migration finds them: a stale character cannot be told from
a good one. The log's own rows don't keep it: it is a place, not reading.

## What a row means

| Column        | Meaning                                                                                                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`          | When it happened (ms).                                                                                                                                                                                                                    |
| `kind`        | `open`, `page`, `finish`, `close`, `mark_read`, `mark_unread`.                                                                                                                                                                            |
| `page`        | 0-based page or text position, when the event has one.                                                                                                                                                                                    |
| `duration_ms` | Reading time this event accounts for: the gap since the previous event in the same sitting, **capped by the reader** so a tablet left open overnight isn't eight hours of reading (see "The caps"). For an episode, what actually played. |
| `client_id`   | The id the device made for the event, so one sent twice is logged once. NULL for every writer but a device's reader, and for rows from before migration 100.                                                                              |

Deleting a series deletes its events. Deleting an entry keeps its events with
`entry_id` nulled, so a series' totals survive a re-scan that renumbers files.

## The caps

Each reader times its events with a clock (`src/lib/reader/reader.ts`), and the
cap is the longest a page can plausibly hold someone, so it is the **medium's**,
never a kind's name. Each reader is one medium and chooses its own:
`TextReader.svelte` passes `IDLE_CAPS.text`, `ImageReader.svelte` takes
`ProgressClock`'s default.

| Medium | Cap               | Why                                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pages  | 2 minutes         | `IDLE_CAP_MS`. A manga page or a strip's screen is read in seconds.                                                                                                                                                                                                                                                                                                                                |
| text   | 5 minutes         | A page of prose at the default size holds **352 words** on a tablet held upright (size 20) and **391** held sideways (size 19, two columns), counted on screen in the text reader at 800x1280 and 1280x800 (176 on a phone). At **80 words a minute**, a slow and careful pace well under the ~260 of adult fiction reading, 391 words is 4.9 minutes. Two minutes cut a slow reader's page short. |
| video  | none: what played | `WatchClock` counts a `timeupdate` step only when the position moved forward about as far as the wall clock did. Paused, buffering (`waiting`, `stalled`), a seek either way, and a hidden page (unless the picture is in a floating window) add nothing. Faster playback counts the time spent. A lap is capped at 60 s, four of the player's 15 s heartbeats.                                    |

What counts as watching is one pure question, `isWatching` beside the clock
playing, not seeking, and the page visible or the picture in a floating
window. Its unit cases are in `tests/reader-domain.spec.ts`. The player's own
wiring is covered by `tests/browse-player-watching.e2e.ts`, which plays the
browse world's 8 s clip on a database of its own. It checks that a pause posts
nothing, and that a page told it is hidden posts 0 although the picture plays.

Rows written before the text cap existed stay as they are: a novel page that
took four minutes there says two.

## Estimated rows (migration 65)

The player once sent no `durationMs`, so those anime events carry 0. Migration
65 (`src/lib/server/db.ts`) gives them an **estimate**: an episode's `page` is
its position in seconds, sent every 15 s while playing, so where a step's
position moved forward by what the clock did, within 2 s, the episode played
through it, and the step's time is the position's move. A pause or a stall
moves the clock and not the position, a seek moves the position more than the
clock: both stay 0, so the estimate counts only what it can vouch for. Anime
rows with time from before the migration are estimates; later rows are
measured.

## Who reads it

**Reading time** is one summary, `readingTime()` in
`src/lib/server/reading-time.ts`, by series, kind, day or series-and-day. Every
screen that shows a time asks it, so none can disagree about what counts:

- **The series screen** says `READ 12 H 40` (`WATCHED` for video, the
  registry's `unit.done`) beside the read progress ([`SERIES.md`](SERIES.md)).
- **HISTORY** says each row's time under its clock, and a total at the top
  with each kind's, `SINCE` its first **timed** day, the first with
  `duration_ms > 0` ([`HISTORY.md`](HISTORY.md)).
- Anything that shows reading time later (stats, graphs) reads the same
  function.

It counts `open`, `page`, `finish` and `close` only; it applies the reveal
filter in SQL at every caller (a hidden series' time is in no total while reveal
is off); and it ignores any event dated before **2015-01-01**
(`FIRST_PLAUSIBLE_DAY`: the oldest history tsundoku can import is a
Mihon/Tachiyomi backup, and Tachiyomi's first release was in 2015). A row dated `at = 0`
would otherwise be a day in 1970. HISTORY's days use the same floor. A group's
`since` is its first day with time on it, and
a group holding no time at all is no row: every reader takes a missing group
as 0, and no total is dated by events that carried no time.

A kind's history can be mostly unrecorded: no import brings novel reading in,
so a library's novel time starts when it began reading novels in tsundoku.
That is why a kind's total says `SINCE`.

## Rules for what reads it later

- **Incognito reading must never reach `recordReading()`.** It isn't "write,
  then hide": the row mustn't exist. That's the whole promise of incognito,
  and `/api/reading` keeps it.
- **History** ([`HISTORY.md`](HISTORY.md)) reads `open`, `page`, `finish` and
  `close`, never the marks.
- **Hidden series are logged like any other.** Stats and history then apply the
  same reveal filter as everything else, so a hidden series' reading counts
  only while reveal is on.
- Series and entries also carry `source_url` and entries a `cover_phash`,
  captured at import. Duplicate detection reads `cover_phash`
  ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md)); an anime's downloads and
  FOLLOW read the entries' `source_url`.
