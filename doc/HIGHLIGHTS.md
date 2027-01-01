# Highlights

A highlight is a moment kept: a novel's passage, a manga's page, an anime's
clip. It is **a copy and a pointer**. The copy is the highlight's own and never
changes; the pointer goes back to the place while the place exists, and says
where it came from when it doesn't.

A quote is made in the text reader ("Quotes"), a page in the image reader
("Pages"). The record, its life, the copies' folder and its backup,
`/highlights`, the series screen's row, DELETE's and MOVE's lines and the
exports serve all three kinds, and the player makes a clip ("Clips").

## The record

`highlights`, migration 72 (`src/lib/server/db.ts`). One row per highlight:

- **kind**: `quote`, `page` or `clip`. A highlight's own kind, never a series'
  kind; what a series is called comes from the registry (`kindFacts`) asked
  with the snapshot's `series_kind` ([`KINDS.md`](KINDS.md)).
- **The pointer**: `series_id` and `entry_id`, and the keys that outlive an
  id: the series' `origin_key`, and the entry's `number` and `season`. No
  foreign key: nothing cascades into a highlight. An id is not an identity,
  and SQLite hands a deleted row's id to the next insert, so a delete nulls the
  ids rather than leaving one that may point at a stranger.
- **The place**: a quote's `block`, `block_offset`, `end_block`, `end_offset`
  (the text reader's own position, `src/lib/reader/text.ts`); a page's `page`
  (0-based) and `page_end` (a spread kept as BOTH); a clip's `clip_in` and
  `clip_out`, seconds into the episode.
- **The snapshot**: `series_title`, `series_kind`, `cover`, `entry_label`
  (`Ch. 3`, `Ep. 7`), `entry_title`, `volume`; for a quote, `quote`, the 32
  characters either side (`quote_before`, `quote_after`, for re-finding it),
  its `paragraph` and the one before (`context`).
- **colour**: `yellow`, `orange` or `blue`, quotes only (a CHECK keeps a page
  and a clip without one). Three colours and no meanings.
- **note**: a few lines of plain text. The note and the colour are the only
  things that change after making one, besides deleting it.
- **made_at**, **hidden**, the copy (`copy_path`, `still_path`, relative to
  the copies' folder, `copy_bytes`, `copy_width`, `copy_height`, `quality`,
  `tracks` and `track`), **state**, `orphaned_at`, `rejoin`, `deleted_at`.
- **press_id**, a quote's only (migration 105): the id of the press whose POST
  inserted the row, made on the device that pressed it, so that press's own
  repeat is known (below, "One per place"). Null on every other row: a page,
  a clip, a row from before the rung or from an older client, a library
  file's (the file leaves it out: it means nothing in another database).

**state** is `ok`, `orphan_series` (the series is not in the library),
`orphan_entry` (the series is, the chapter or episode isn't) or `detached` (a
quote its chapter's text doesn't hold any more; the reader finds that, below).

## The pointer's life

Kept by **triggers in the migration**, not by a call in each code path. A
series or an entry is changed by a dozen paths, and a trigger is the one place
every path reaches, foreign-key cascades included: SQLite fires a child
table's DELETE triggers for an ON DELETE CASCADE, which
`tests/highlights-db.spec.ts` measures ("SQLite fires a child table's triggers
for a cascade").

| Event                                                                     | Trigger                                                                          | What the pointer does                                                                                                   |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| An entry is deleted                                                       | `highlights_entry_gone`                                                          | `entry_id` NULL, ORPHAN (entry), unless already ORPHAN (series). Copy and note stay.                                    |
| A series is deleted (its entries cascade first or after: either way)      | `highlights_series_gone`                                                         | `series_id` and `entry_id` NULL, ORPHAN (series).                                                                       |
| An entry moves to another series (a fold)                                 | `highlights_entry_moved`                                                         | Follows it: the new series' id, key and hidden.                                                                         |
| A highlight changes series (a fold's sweep of an orphan no entry carries) | `highlights_moved`                                                               | Takes the new series' key and hidden, so a loser's key never re-resolves it into a series it left.                      |
| An entry is renumbered (the books' resequence, an anime's)                | `highlights_entry_numbered`                                                      | Its `number` and `season` follow, so a later re-add matches what it was last.                                           |
| A series' key changes (MOVE, MOVE BACK, a fold's re-key)                  | `highlights_series_rekeyed`                                                      | Its highlights' `origin_key` follows.                                                                                   |
| A series arrives in the library with a key an orphan kept                 | `highlights_series_back`, `highlights_series_added`, `highlights_series_rekeyed` | Re-resolves: the new id, `rejoin`, and each entry by number and season, now or as it arrives (`highlights_entry_back`). |
| A series' or its root's hidden or PUBLIC changes                          | `highlights_series_hidden`, `highlights_root_hidden`                             | `hidden` follows, by `visibility.ts`' one rule.                                                                         |

Every path that deletes, and what it does to a pointer (`rg -n "DELETE FROM
(series|entries)" src`, plus the cascades):

| Path                                                    | Where                                                | Pointer                                                                                                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DELETE on the series screen, the library's bulk DELETE  | `deleteSeries`, `delete.ts`                          | ORPHAN (series); DELETE THEM TOO removes them                                                                                                                                        |
| A book's DELETE                                         | `deleteBook`, `delete.ts`                            | ORPHAN (entry); the last book, ORPHAN (series)                                                                                                                                       |
| The duplicates review's KEEP                            | `keepOne`, `dupes.ts`                                | re-pointed to the kept copy before the other is deleted; the page stays the one it was kept at                                                                                       |
| GROUP, a books fold, a singleton folded in              | `books.ts` (UPDATE entries, DELETE series)           | follows its entry into the series it joins                                                                                                                                           |
| An import's fold (twins folded into one)                | `foldSeries`, `import/fold.ts`                       | re-pointed to the twin's matching entry, and the series, by the fold's own sweep of every table with an `entry_id` or `series_id` column; an entry only `from` had follows it across |
| An import that drops a root's empty series or a chapter | `import/index.ts`                                    | ORPHAN                                                                                                                                                                               |
| UNDO of an ADD                                          | `undoAdd`, `engine/backend.ts`                       | ORPHAN (series); a re-add re-resolves                                                                                                                                                |
| MOVE BACK's chapter only the source left had, no file   | `applyMoveBack`, `move.ts`                           | ORPHAN (entry), counted in `highlightsLost`                                                                                                                                          |
| A root deleted (cascades its series and entries)        | SQLite's cascade                                     | ORPHAN (series)                                                                                                                                                                      |
| A refresh that drops chapters                           | none: a refresh adds, it never deletes               | -                                                                                                                                                                                    |
| A Work's UNDO                                           | re-creates `work_series` rows, not series or entries | untouched                                                                                                                                                                            |

**A re-add re-resolves by its keys**, since an id is not an identity. The
paths that add a series, and the ones a spec covers: the importer's
`writeSeries` and browse's ADD (`keepOrPromote`, a browsing record made the
library's), both in `tests/highlights-db.spec.ts`. Not covered by a spec of
their own: browse's first ADD of a series never seen (`addToLibrary`,
`engine/backend.ts`), the novel and anime sources' ADD (`novels/source.ts`,
`anime-source.ts`), and the books' new series (`books.ts`): each is an INSERT
with `in_library = 1` and a key, which is the case `highlights_series_back`
fires on. A browsing record (`in_library = 0`) never re-resolves; its ADD does.
A series deleted by `deleteSeries` is tombstoned
([`DELETING.md`](DELETING.md)), so no scan or restore adds it again and its
highlights stay ORPHAN; an ADD the reader presses lifts the tombstones
(DELETING.md, "Adding it back"), and they rejoin the series it makes
(`tests/readd-db.spec.ts`).

The import's fold reaches highlights because their columns are named
`series_id` and `entry_id`, as every table its sweep re-points (`tablesWith`,
`import/fold.ts`): renaming either column would take highlights out of it.

`rejoin` is why only a re-added series takes back its lost entries: an entry
renumbered inside a series that never left (a book deleted, the rest
renumbered from 1) is never taken for a lost one.

### A move

MOVE and MOVE BACK keep every entry they match or keep as the same row
([`MOVE.md`](MOVE.md)), so a highlight on one needs nothing: its entry is
still there and its series' key follows by `highlights_series_rekeyed`, inside
the move's own transaction. What re-points by number is the case the
by-number map adds: an entry the move inserts (`plan.added`), which takes back
the ORPHAN (entry) highlights its series lost by that number and season
(`repointAdded`, `src/lib/server/highlights.ts`). MOVE deletes no entry, so
no highlight loses its way back in a MOVE; MOVE BACK deletes the chapters only
the source it leaves had and that have no file, and their highlights become
ORPHAN (entry), counted from the same plan (`ApplyResult.highlightsLost`).
The copy and the note never change.

MOVE's summary gets a **HIGHLIGHTS** row from that same plan
(`moveComparison().highlights`, `moveHighlights`): `6 FOLLOW`, and the ones on
a chapter the new source lacks named under it, `CH. 50 · P. 7 · NO CH. 50 ON
WEEB CENTRAL · KEPT FROM MANGADEX`. A chapter kept from the old source follows
rather than losing its way back, because MOVE keeps that chapter as the same
row with its file, so its highlight still opens; only an entry a move deletes
(MOVE BACK) counts as losing its way back. MOVE BACK has no summary screen; its
MOVED band says `2 HIGHLIGHTS LOST THEIR WAY BACK` when it took any (`?lost=`).

## Pages

The store is `src/lib/server/highlights/pages.ts`; the reader's rules are in
`src/lib/library/highlights.ts` (`cellState`, `spreadChoices`,
`pageTicks`, `ruleSide`, `pageSheetHead`, `pageSheetLine`). The reader's side
is in [`READER.md`](READER.md), "Highlights".

- **HIGHLIGHT** is a cell in the image reader's bottom row, before FULL
  SCREEN, **H** on a keyboard, and **HIGHLIGHT THIS PAGE**, the first row of
  the page menu (long press, OK held, MENU). One press keeps the page; nothing
  asks. The cell is the bottom row's own (24px sides, 14px type, a hairline on
  the right, as FULL SCREEN and SETTINGS ↑ beside it draw). The page menu's row
  is drawn as the menu's other rows are: a label cell (HIGHLIGHT), a line and
  the action (HIGHLIGHT THIS PAGE, or ✓ HIGHLIGHTED and OPEN on a kept page).
  The menu is the reader's own copy of the shared `PageMenu`
  (`src/routes/read/[entry]/ReaderPageMenu.svelte`), since the shared one is
  the PAGES grid's too and its rows are covers'. In the strip it opens on a
  page of the chapter above or below too, and knows that chapter's kept
  pages: the reader reads them as the chapter joins the strip, and again once
  a press there is answered while its list is not yet read
  (`GET /api/highlights/pages?entry=`, hidden rows left out without reveal, as
  the load leaves them), so a page kept there earlier, or just now, says ✓
  HIGHLIGHTED and OPEN as on the chapter shown.
- **A spread asks which**: the two pages in reading order (R→L: the right one
  first, `P. 14 · RIGHT`), then **BOTH · AS ONE**. A wide page shown alone is
  one page and does not ask.
- **The strip's page** is the one under the middle of the screen, the one the
  strip already reads as the page being read (keepPlace's `at`), outlined in
  ink (3px, inset) while the controls are up; the cell names it, `HIGHLIGHT
P. 23`.
- **A kept page says so off the art**: the cell reads **✓ HIGHLIGHTED**,
  inverted; the scrubber has a 4 × 8 yellow tick at each kept page (both pages
  of a BOTH); a letterboxed page has a 4px yellow rule in its gutter, 6px off
  its outer edge (away from the spine: the right in R→L, the left in L→R, a
  spread's page on the side it is drawn). With the controls hidden and no
  gutter (full bleed, or zoomed past 100%) nothing shows. A tap on ✓
  HIGHLIGHTED opens the page's sheet; it never unmarks.
- **A chapter come back to** without a reload (a turn or a crossing back, a
  jump, a step back) draws the list its load brings from the workstation, a
  page another tab or device kept meanwhile included, with what this reader
  changed since that load was asked made again on top. A load the device
  answers from its own kept copy may be older than what this reader holds
  there (a list it showed, read or changed), which stands instead.
- **The page's sheet**: the copy, NOTE (saved when the field is left or the
  sheet closes; a save the workstation refused says NOTE NOT SAVED · IT STAYS
  HERE and keeps the sheet open once with the words, closing again with nothing
  new typed lets them go, and BACK or the next chapter opening send them on the
  way out, unanswered; the three note sheets share one draft, `noteDraft` in
  `src/lib/reader/note-draft.svelte.ts`), `MADE 4 NOV · A COPY ON THE WORKSTATION · 1 MB` (the size is
  `sizeWord`, format.ts' `bytes` as every size is), **SAVE IMAGE** (the copy, `?save=1`)
  and **DELETE**, at once, with the band's **HIGHLIGHT DELETED · UNDO** (the
  same `UNDO_MS` as `/highlights`). On a TV the sheet is READING's 420px panel
  from the right, which the pad reaches, rather than the phone's bottom sheet.
- **The cell's states**, ranked: **INCOGNITO** (dimmed to 0.4, disabled:
  incognito makes none, and `POST /api/highlights/pages` refuses one with 403
  whatever the page thinks); **KEEPING…**, dashed, while the workstation makes
  the copy; ✓ HIGHLIGHTED; **○ HIGHLIGHT**, at 0.4, offline, where a press
  keeps the page on the device for the next connection (below); the cell then
  reads **KEEPING…**, dashed, and pressing it brings the band back; HIGHLIGHT.
  A browsing record (a series not in the library) has no cell, as it has no
  rating.

**A page kept offline** (the queue is [`OFFLINE.md`](OFFLINE.md), "Writes that
wait") waits on the device in IndexedDB, as its entry, page and `pageEnd`; the
workstation makes the copy when it arrives. The band says `WAITING TO BE SENT ·
P. 5 · AT THE NEXT CONNECTION` with **DON'T SEND**, which takes it back before
anything is asked. The page menu's HIGHLIGHT THIS PAGE is the same press: offline it stays
pressable wherever the cell's press may wait (a public series, reveal off),
and its offline line then says only `COVERS NEED THE WORKSTATION`; on a
hidden series or under reveal it is off, with `HIGHLIGHTS AND COVERS NEED THE
WORKSTATION`. A press waits like this when the device says it's offline,
and when the device says it's online but the POST comes back with no answer
(the workstation asleep, the tunnel down), or with none within 20 s
(`ANSWER_MS`, [`OFFLINE.md`](OFFLINE.md), "Writes that wait"). It goes with no further press, from
any screen: when the app is next opened, when the connection comes back, every
15 seconds while anything waits, and on return to the app, and appears in
`/highlights` as soon as it is sent: an open `/highlights` reads its list
again when a send lands, from this tab or another (`onQueueChange`, through
`refreshInBackground`: never while a navigation is on its way, since a
refresh would take it over and drop it, and this screen navigates within
itself, its chips, OPEN, ✕ and the search; that navigation reads the list
itself, and since the workstation may have answered it before the row was
made, the list is read again once that navigation lands; a clip made while
the screen is open is read the same way, "Clips" below). Two presses are
one, and a
resend (a tab that died between the POST and the removal, the same page kept on
a second device) is the same one highlight, by the one-per-page rule below. A
page refused on arrival (its entry gone, its series hidden since, a source that
didn't send it on three tries) comes back as `P. 5 NOT KEPT · ITS SERIES OR
CHAPTER IS GONE` at the next image reader opened, with DISMISS; several are `2
PAGES NOT KEPT`, and no refusal ever names the series, because a 404 can't say
which of gone or hidden it was. Pressed again, a refused page is a fresh item.
Nothing waits from a hidden series or with reveal on: those presses keep `○
OFFLINE · HIGHLIGHT NEEDS THE WORKSTATION`. Incognito keeps nothing, online or
off.

**In a tab and on THIS PHONE** the server is in the browser, so a press with no
network goes straight to it ([`OFFLINE.md`](OFFLINE.md), "Two questions"): a
passage is kept at once. A page is kept too: its copy is made in the browser by
the `sharp` stand-in (`web/sharp.js`). A page longer than WebP allows is drawn
straight at its fitted size, and a spread wider than WebP allows is fitted page
by page before it is composited, so no canvas larger than the copy is drawn and
a page or a spread past the browser's canvas is kept; each page is still
decoded whole, and whether a browser decodes a single page past its canvas's
limit was not measured ([`WEB-EDITION.md`](WEB-EDITION.md), "The stand-ins"). The lines
here that name the workstation say this browser or this device there
(`src/lib/web/words.ts`), and SAVE CLIP saves the MKV with its subtitles inside
("Getting them out"), since no ffmpeg makes an MP4.

### The copy, and one per page

`highlights/pages/<id>.webp`, WebP (quality 90) at the page's own size, made
by `sharp` from the bytes `readPage` serves the reader: the downloaded file,
or, for a page read online, fetched once from the source through the engine's
proxy (`readOnlinePage`, which asks for the list afresh once before it gives
up). A BOTH is one image, the two pages side by side as the reader draws them
(R→L: the later page on the left), the shorter scaled to the taller's height.
**WebP refuses a side over 16383 px**, so a page taller than that (a long
manhwa or webtoon strip page, an unsplit chapter) or a BOTH wider than that is
scaled to fit inside 16383 × 16383, keeping its aspect; `copy_width` and
`copy_height` are the copy's real size. Below the limit the copy is at the
page's own size. A BOTH that must be fitted is drawn page by page at each
page's share of the fitted spread, its widths adding up to the fitted width,
and only then composited, so it is the size the whole spread fitted would be
(`pageCopy`, `src/lib/server/highlights/pages.ts`); one that fits is drawn
whole, as before.

- **No row without its copy.** The copy is written under a scratch name first;
  the row is inserted and the copy renamed to `<id>.webp` in one transaction,
  and a failure (the source sent nothing, 502; not an image, 422; no such
  page, 404) leaves neither. The reader says ✓ HIGHLIGHTED only once the
  answer arrives, so it never says so of a page whose copy does not exist.
- **An id is never handed out twice** (migration 84: `highlights.id` is
  `INTEGER PRIMARY KEY AUTOINCREMENT`). A keep purges just before it inserts,
  and without it the purged top row's id went straight to the next highlight:
  another tab or device still holding the old id then drew the new page's
  copy, `<id>.webp`, under the old tick, and its PATCH or DELETE acted on the
  new highlight. The same holds for a clip's `clips/<id>.mkv` and
  `stills/<id>.webp`, and for UNGROUP, which puts a merge's journalled
  highlights back under their old ids. The rung rebuilt the table and seeded
  its sequence from the highest id stored then, so an id purged from the very
  top before the upgrade could still be handed out once; nothing recorded a
  higher one.
- **The same page twice is one highlight** (`kind = 'page'`, the entry, `page`
  and `page_end`, not deleted). An ask while the same page's ask is still on
  its way waits for it (the in-flight map), and the insert checks again inside
  its transaction, so two asks that slip past each other (two devices, two
  processes) end as one row and one copy. **A page deleted and kept again
  within its UNDO window is the same highlight brought back** (its `deleted_at`
  cleared, in the same immediate transaction as the check, and `made` false
  in the answer, its note and `made_at` with it), never a second row and copy;
  the UNDO the delete offered then finds nothing set aside and answers 404,
  which the reader takes as "kept either way" and `/highlights` as its band's
  message. **After the window it is a new highlight**: no note, `made_at` the
  keep's own time, whether or not `/highlights` has been opened since. The
  window is `UNDO_MS` from the last DELETE, its edge inclusive (a row deleted
  exactly `UNDO_MS` ago still comes back). A keep first purges every row past
  its window, with its copy, and the revive's select is bounded by the window
  too, both before the copy is made and inside the insert's transaction.
  **A deleted page whose copy file has gone is not brought back**: it would
  be a highlight with no picture. Its row is removed instead (its files after
  the transaction commits) and the page is kept anew, a new id and a new
  copy; its UNDO then finds nothing, so it cannot bring back a second live
  highlight of the page. BOTH and one of its pages alone are two.
- **A BOTH is two pages side by side.** `keepPage` stores the spread as its
  lower then its higher index whichever way it was asked, so 5 with 4 and 4
  with 5 are one highlight, and refuses (404) any second page but the next
  one. The reader always sends them in that order; only a hand-made request
  could ask otherwise.
- **A page's kind is `page`**, never the series' kind; `series_kind` is the
  snapshot, as for every highlight.
- **Hidden** is copied from the series when the page is kept; a hidden series'
  page is not found without reveal, as its reader is not.
- **After**: the triggers do the rest, as for every highlight. A series
  deleted after a page is kept leaves it ORPHAN (series) with its copy, and
  DELETE's line counts it; MOVE's line counts it (`6 FOLLOW`, and
  `CH. 50 · P. 7` named when the move takes its chapter away).

## Quotes

The store is `src/lib/server/highlights/quotes.ts`, its endpoint
`src/routes/api/highlights/quotes/`, and the rules that read a chapter are in
`src/lib/library/highlights.ts`; the reader's side is in
[`TEXT-READER.md`](TEXT-READER.md), "Highlights".

### The copy

The quote, its paragraph (the blocks it lies in), the block before, and 32
characters either side for re-finding it. All of it from the same **words of
the chapter**: a block's text with furigana out (`rt`, `rp`) and a wide block's
head out, every run of white space as one space, the blocks joined by a newline
(`flatten`). A block with no words (an illustration, a rule) is not in it, so
one added or taken away never moves a quote. The sides never split a character
in two, which SQLite's UTF-8 could not keep.

The place is the reader's own position (`block`, `block_offset`, `end_block`,
`end_offset`), a count of every character of the block's text, furigana included;
the words are what's compared. `src/lib/reader/text-marks.ts` turns one into the
other. Nothing about a kept quote is a file: no copy, no bytes on the disk line.

### The marker

The three colours and the ink drawn on them are tokens in
`src/lib/styles/markers.css`: a dark set and a light set
(`--marker-dark-y` … `--marker-light-ink`), mapped onto `--mk-y`, `--mk-o`,
`--mk-b` and `--mk-ink` by the app's theme, which is what `/highlights` reads.
The text reader has a theme of its own, so `.text-reader` maps the dark set
and `.text-reader.paper` the light one whatever the app's theme is (a paper
reader in a dark app draws the light marker), and its quote sheet inherits
them; the player is always dark, and its clip marks map the dark set. A vertical marker sits on the column's left
two-thirds. The 1 px padding either side of a marker has a matching negative
margin, so a marker is drawn without moving a word when one is made.

A mouse's drag on the words selects; off the words it still turns the page, as
the reader's drag-to-turn does for touch and the margins.

### One per place: which columns, and why

A repeat is recognised by `kind`, `entry_id`, `block`, `block_offset`,
`end_block`, `end_offset`, **not the words**: the same words twice in a chapter
are two highlights, and the numbers are the place. The same place again answers
the row already there (`made: false`) and writes nothing, whether a second press
or a resend (the offline queue resends when a tab dies between its POST and its
removal, and a second device sends the same), **except a note the row doesn't
have**. Those columns are migration 72's.

**The press's own repeat is the one exception, and answers `made: true`.**
`keepSpan` gives each press an id (`eventId`, 32 hex digits, as a reading event
has; `crypto.randomUUID` is missing on plain http), and every body built from
that press carries it as `press`: the POST the page sends, the item it waits as
when that POST got no answer, what a join covering it puts back, and UNDO's
requeue after a DELETE. The row its INSERT makes keeps it (`press_id`,
migration 105). A later try of that press, its first answer lost (a
navigation, a dropped connection, `send`'s 20 s limit), finds its own row on
the same place, or set aside inside its UNDO window and brought back, and is
told `made: true` (a 201, as its first try was): so the queue's `landed` sets
the row aside when the quote was taken back meanwhile, as it does for a POST
that made it. Anything else stays `made: false`: another press over the same
words (a second device, a later press here, the exact re-press of a waiting
quote, which rides the same item but is a press of its own, with an id of its
own), a body with no id (an item an older build queued, an older tab), a row
with none, and the fold and the covering row below, which this press did not
make whatever id it carries.

**The queue sends the id only where one sender is sure.** `landed` reads an
item gone as taken back, which holds while one tab sends at a time: the
outbox's lock, which a browser has only in a secure context. On a plain-http
address (a phone reading a computer's app) two tabs can send one waiting
quote at once, and the tab whose answer is read second finds the item landed
by the other; told `made: true` by the press's id, it would DELETE the
highlight just kept. So there the queue's POST leaves the id off
(`postBody`), the repeat is told `made: false` as before the id, and a quote
taken back during the repeat of a POST whose answer was lost keeps its row,
as it did. The reader's own POST still carries it: one page reads its answer.
(One narrower case stays without a lock, older than the id: the inserting
POST's own answer read after the other tab landed the item still DELETEs what
it made; doc/OFFLINE.md, "It sends once".) A body's id of
another shape is dropped, never refused: a 400 would refuse the item and lose
its words. No index: the row is found among the entry's live rows the keep
reads anyway, and one press may insert twice where its first row no longer
answers (moved by its chapter's text, DETACHED, purged), which a unique index
would turn into a 500 the queue retries for good.

### A note in the body is never dropped

A press can arrive for a row it didn't know of: a note written offline on words
already highlighted, or on a chapter whose markers hadn't loaded. On all three
paths that don't insert (the same place, a fold, a revive) `mergeNotes` decides:

- the body has none, or the row already holds exactly that note: no change, so a
  true resend still writes nothing;
- the row has none: the body's;
- the body only continues the row's (typing went on): the body's;
- **two different notes: both, the row's first, a blank line between**, cut at
  the note's 4,000 characters. Appending is the one choice that loses nobody's
  words; the reader can delete the half they didn't want.

The colour is not merged. A body's colour is often only the reader's current
pen, so on a row already there it is applied only if the reader chose it while
the press waited (the item's `revised`), by the queue's PATCH after the answer.
A press of exactly a waiting quote's span is that item again, not a new one:
what the reader changed while it waited rides the re-queued item, so a row the
workstation already holds is still patched to the chosen colour.

### A selection overlapping a highlight joins it

Every way to make one (the bar's HIGHLIGHT and NOTE, H and N, the lookup
panel's foot) goes through one function, so the rule is one rule. The reader
sends the span that covers the selection and everything it touches, and the
workstation folds every live quote wholly inside what it was asked for into the
oldest of them, which keeps its colour and `made_at`, and **the oldest note
there is**, so an older highlight with no note doesn't cost a newer one its
words (`keepQuote`, and `keepSpan` for what's drawn before the answer); the
others are removed (a quote has no file to unlink). A row only partly inside
the asked span is left alone: no reader that knew of it asks for that, and the
words of a union can't be made on the workstation, which has no chapter text. A
DETACHED row never folds: its numbers are where the words were before the text
changed.

**A body lying wholly inside a live quote is that quote.** The join can reach
the workstation before a waiting quote's own POST does, and then the body it
sent names words already in a row: it answers that row (`made: false`) with its
span unchanged and its note merged, as the fold merges one, rather than making a
second row over it. A DETACHED row is not answered this way, for the same
reason. The merge has one narrow side: a note edited or cleared on the join
before the late body arrives comes back merged, and the open reader is not
told, because the queue's answer draws nothing.

**A list taken early is asked again.** A chapter is drawn from its list of
quotes and from what waits on the device, read as it opens. The first chapter's
list comes with the page, and in SCROLL the next chapter's is fetched while the
reader is still above it. A quote this browser sends between that list and the
device's read is in neither: the list predates its row, and the device doesn't
hold it any more. So when the list was taken early and the reader is online, it
is asked again once the device has been read, and any row not drawn yet is
drawn. A waiting quote over exactly that row's words gives way to it: the
workstation answers that quote's POST with the same row. The chapter's other
read of its rows draws by the same rule (`adoptRows`), as the chapter opens and
at the re-read a refusal makes ("A quote waits on the device", below): one
marker stands over those words, the row's, never the row's beside the waiting
copy's. That marker is all the page draws of the quote, which still waits on
the device, so the row keeps the copies it was drawn in the place of
(`adoptedBy`), and its DELETE takes them off the device too. Before the
DELETE is asked, not after: the queue could send one in between, and its send
would find the place empty and bring the row back (the UNDO window), or make a
new one. A DELETE that fails queues them again as they were. A refused copy,
which has no body left to send, is simply gone, as DISMISS would have it. UNDO
is the DELETE's inverse: the row back first, then each copy queued again as it
was, its note, `covers` and `revised` with it, so the workstation answers its
send with this very row and only the row is drawn, one marker as before, with
nothing waiting twice. Re-queued rather than left on the device all along, so
that the DELETE and its UNDO each do one thing to the queue; the cost is a
fresh try count. The record is dropped as the chapter opens again, and once a
copy is sent or refused. A DETACHED row is never drawn in a copy's place: the
list carries those at their old numbers, and the workstation answers a send
only with a live one. One thing is left open: a copy whose POST is already out
when its row is deleted is taken back from the device, but that POST still
lands. Should it reach the workstation after the DELETE, it brings the row
back within the UNDO window, undrawn until the chapter opens again; and where
the row is that POST's own (the opened chapter's re-read drew it), `landed`
DELETEs it too, and should that DELETE land first, the reader's is answered
404 and read as not done (`src/lib/cache/` keeps no per-key send lock the
reader could wait on).

### DETACHED, and back

The words are only ever read on the device (the chapter is an EPUB parsed in
the browser), so the reader finds this and tells the workstation
(`PUT /api/highlights/quotes`). Each opened chapter's quotes are re-found (the
first with the page, a chapter opened since by `GET ?entry=`):

- **Still at its place** (the quote and both sides, character for character):
  nothing is written. Asked first, because the same words with the same sides
  twice are only a problem once the place is lost.
- **Moved**: the whole of it (32 either side, the quote) is searched for. One
  match re-anchors it and the new numbers are written. Never fuzzy.
- **None, or two**: DETACHED. Its words, note and colour stay; it is drawn nowhere
  in the chapter; on `/highlights` it says `DETACHED · THE CHAPTER CHANGED`, and
  its → opens the chapter at the paragraph where it was.
- **DETACHED, and found again** by the same search (the words came back): `ok`
  and its new place. That is every event the reader can tell apart, so each of
  them is the same check: the chapter's text changed, a re-import, a re-download,
  the same words twice in the chapter, a two-block quote whose second block went.
- **A note or colour on a DETACHED highlight** is an ordinary note or colour.
- **UNDO of a DELETE after the text changed** brings the row back as it was;
  nothing is told about it while it is set aside (`setAnchors` skips a deleted
  row), and the next open checks it like any other.
- **An orphan is left alone**: it has no entry to be re-found in.
- **Incognito moves nothing**: the reader finds and draws, and sends no PUT;
  `PUT` refuses it too. A quote re-found while offline isn't written; the next
  open finds the same thing again.

A chapter opened on two devices with two versions of a book could turn one
quote back and forth: the reader believes the text it has. The result is a
drawn or undrawn marker, never lost words.

### UNDO, and a quote kept twice

DELETE is at once, with `HIGHLIGHT DELETED · UNDO` for 6 s, against the same
`UNDO_MS` as `/highlights`. As for a page, **the same place kept again within
its UNDO window is the same highlight brought back**, its note with it, on the
words and in the colour just asked; after the window it is a new one. UNDO
after that finds nothing set aside and answers 404.

**A write that didn't happen says so.** The marker goes at the press, as DELETE
is at once; if the workstation doesn't take it (no answer or any non-2xx) the
marker comes back and the band says `NOT DELETED · THE WORKSTATION DID NOT ANSWER`
with no UNDO. A colour goes back to the last one the workstation agreed to, with
`COLOUR NOT CHANGED · …`. A failed UNDO says `NOT BROUGHT BACK · …`.

**A band outlives a chapter's turn, so what it does was decided at the press.**
UNDO names the entry it was pressed on: a waiting quote goes back in the queue
under its own chapter, and neither UNDO nor a POST answered late draws on a
chapter it isn't of. The reader's list of quotes is emptied as a chapter opens,
so nothing joins against the last chapter's numbers while this one's are on
their way, and a press made in that window survives their arrival.

### A quote waits on the device

Offline, or with no answer from the workstation, a quote is drawn at once and
goes in the same IndexedDB queue as a page, key `quote:<entry>:<span>`, its
body the words. `WAITING TO BE SENT` is in its sheet, and the note and colour
change the waiting item (`reviseHighlight`). Three ends:

- **Sent**: the marker stays, with the workstation's id; an open sheet follows it.
  Sent by another tab, it is told here with no row (`told`), so the chapter's
  rows are asked again and each waiting quote drawn here takes its row's id
  (`adoptSent`): it is drawn as its row in every tab that drew it waiting, and
  DELETE there takes the row.
- **Refused on arrival** (its entry gone, hidden since): the marker goes, and
  the band says `¶ 4 NOT KEPT · ITS SERIES OR CHAPTER IS GONE`, `2 HIGHLIGHTS
NOT KEPT` when several, with DISMISS. The row keeps no words (the queue's
  pass, `highlightPass` in `pending-highlights.ts`, drops the body), and no
  title, ever.
- **Deleted before it was sent** (`DELETE`, `takeBackHighlight`): nothing is
  asked; UNDO puts it back in the queue. **Deleted while its POST is out** is the
  same promise kept the hard way: a POST that fails isn't queued, and one that
  succeeded has its row set aside (the reader's own POST by DELETE; the queue's,
  only when that POST `made` the row, so a press answered by an existing row
  leaves that row alone). `made` covers the press's own repeat too: a press
  whose first POST made the row and lost its answer waits on the device as the
  same press, its id in the body, and the queue's repeat, which sends that id
  where the outbox has its lock ("One per place"), is told the row is its
  own, so a DELETE pressed while that repeat is out still sets it aside. Nor
  is that row drawn again on the page that deleted the quote: the opened
  chapter's re-read (`redrawNewer`) can answer between the POST and the DELETE
  its end sends, naming the row by an id the page never had, the queue's POST
  of a waiting quote and the reader's own of a press alike. So the reader keeps
  the words of each quote it took back (`takenBackHere`): a waiting one's at
  its take-back, and a press's whose POST is out at its DELETE, before that
  POST answers. A re-read leaves a row over exactly those words undrawn, until
  the DELETE fails or UNDO puts them back, a press covers them, or the chapter
  opens again. That holds at the other re-read too, the one a refusal makes: a
  refused quote of the chapter, told at the end of the queue's pass, has the
  chapter's rows read again (`loadMarks`, to put back what a refused join
  covered), and that list is held to the same words. The cost: a row over the
  same words that this page did not make (another device's, or one that stood
  there already, which `landed` leaves standing) stays undrawn until then too.
  Once UNDO puts the words back, the next read of the chapter's rows draws
  such a row in the waiting copy's place ("A list taken early is asked
  again").

**A waiting quote joined by a selection is superseded, not deleted, and only
once the join is kept.** The join's own press is what is sent (`keepSpan`), but
the waiting item stays on the device until that press is kept somewhere: written
to the device (`queueCovering` writes the press, then supersedes what it covers)
or answered by the workstation (`sendQuote`). A press kept nowhere (a device
that refuses the write, a refused POST, a reader in reveal) leaves the quote
waiting as it was, note and all, and draws it again. The exact re-press of a
waiting quote is one write over the item, so the item is never absent. Only then
is the waiting item taken back with `supersedeHighlight`, which records the
item's key and `at`. When the queue's POST then finds that item gone, `landed`
consumes the record and sends no DELETE: the workstation folded what that POST
made into the join's row and kept its id, so a DELETE would take the joined
highlight and its note away. A genuine DELETE or DON'T SEND keeps
`takeBackHighlight` and still sets aside what its POST made. The record is the
tab's own, and it only matters to the page that was running `landed`: a reload
ends that page, so no DELETE is sent at all and the row is left for the join to
fold; only a second tab holding the queue still sends it.

**A join that waits carries what it took in.** Once a join waiting on the
device is written, the quotes it covered leave the device, so if the join is
later refused the covered quote would exist nowhere. The join's queue item
therefore carries each covered quote (key, body, entry, label, and what the
reader changed of it while it waited) and the queue's pass (`highlightPass`)
puts every one back, with its note, **before** it records the join refused,
and records it refused only once every one is on the device. A device that
will not write one (storage full), or will not write the refused join, keeps
the join waiting as it was, carrying them all; what that pass had put back is
taken off again, so no words wait twice, and nothing is told as refused. The
next pass, a `RETRY_MS` later, meets the refusal again. A refusal of the join is
reachable without a reader bug: the workstation caps a quote at 20,000
characters and its paragraph and context at 40,000 (`quotes.ts`), and a join
covers the union of every span it took in. Sent, the join absorbs them; DON'T
SEND and DELETE take them with it. A join deleted while its POST is out takes
them back too (`takeBackHighlight`, not a supersede), whether the join is then
refused or kept, so a POST of theirs already out has what it made set aside:
the reader deleted the highlight that held them. One the queue had already sent
while the join's POST was out is no longer on the device to take back, so its
row is DELETEd once the deleted join ends with no row of its own, refused or
never reaching the workstation (`dropCovered`, `TextReader.svelte`). This tab's
own send was heard with its row when it landed (`landedWhileJoined`); another
tab's comes with none (`told`), so the reader asks the chapter's rows then and
DELETEs the one over exactly that quote's words. Asked at the end, not when the
send is heard, it holds whichever comes first, and costs a GET only on this
path. A quote another tab is still sending when the join ends is still on the
device: taken back, it leaves that tab's POST to set aside what it made, as
above. The cost of asking by the words: a row over them that stood there
before the quote's POST (the endpoint answers with it, its `same` branch) goes
too, as it did when this tab's own answer named it. A kept join folded it
already.

**UNDO is DELETE's inverse.** `takeBackHighlight` hands the removed item back,
`covers` and `revised` with it, so an UNDOne join is queued as it was and a later
refusal still restores the quote and its note. The same holds for a join deleted
while its POST is out and then found unreachable: what it covered is still in
the reader's map, and the UNDO carries it from there. That includes a DELETE
that lands while the device is still writing the join down: its entry is left
for the same code to read, so the UNDO has the covers there too, whether the
device then keeps the write or refuses it (storage full).

What's typed or chosen while its POST is out is not lost either: the queue reads
the row again just before the POST and just after, and sends the difference to
the row the answer named (`landed`). If that can't be sent the item goes on
waiting, and the next pass carries it. A note written in the moment the item
left the queue finds the row by its own id, or, when the chapter's re-read
had already drawn the row in the waiting copy's place, through the copy's map
to that row (`settledAs`), since no answer settles a copy no longer drawn; if
nothing took it, the sheet says `NOTE NOT SAVED` rather than claiming it.

**Every way of closing the sheet sends the draft**: ✕, the scrim and DELETE wait
for it, and Escape, BACK and a chapter's opening send it on the sheet's way out,
unanswered (`keepalive`; the sheet's teardown, which holds the quote rather than
asking which is open). **A save that fails keeps the sheet open once** with the
words and NOTE NOT SAVED · IT STAYS HERE; closing again with nothing new typed
lets them go, as the page's sheet and a clip's do (`noteDraft`,
`src/lib/reader/note-draft.svelte.ts`).

**Hidden means hidden on the device too.** A press in a hidden series or with
reveal on is not queued (the words would stay behind): the band says
`○ OFFLINE · HIGHLIGHT NEEDS THE WORKSTATION` and no marker stays. Incognito
keeps nothing, online or off, and a highlight made before still draws and opens.

## Hidden means hidden

`hidden` is **copied from the series when a highlight is made, and kept**: a
hidden series' highlights stay hidden after the series is gone, and `/reveal`
shows them with the HIDDEN badge in magenta, the one place a highlight uses it.
While the series exists the flag follows it (HIDE, UNHIDE, a hidden root,
PUBLIC). Every list, count, disk line and export reads the stored flag, in SQL
(`shown()`, `src/lib/server/highlights.ts`). DELETE THEM TOO removes only what
the viewer can see.

## The copies

`highlightsArea()` (`src/lib/server/data-dirs.ts`): `TSUNDOKU_HOME/highlights`,
or `HIGHLIGHTS_DIR`, with `pages/`, `clips/` and `stills/` under it. Outside
the library folder, so a delete's trash never takes a copy and a scan never
reads one as a book. Its own function, as `importArea` is, so `dataPaths`'
shape does not change. A copy is served by `/api/highlights/<id>/copy` (the
page, the clip) and `/still` (a clip's first frame), only from inside the
folder and only when the viewer may see the highlight, as `private, no-cache`
(a copy never changes, but who may see it does, so a highlight hidden since
never shows from the browser's cache); `?save=1` names the
file (`kaze-no-tou-no-shoujo-ch42-p14.png`). They are backed up beside each
snapshot ([`BACKUPS.md`](BACKUPS.md), "Highlights' copies").

**A clip's MKV answers byte ranges**, as an episode's file does: one range
with a start, an end or both is a 206 with its `Content-Range`, a start past
the end is a 416 (`bytes */<size>`), and no range, or several, is the whole
file. Every answer keeps `private, no-cache` and SAVE CLIP's name. SAVE CLIP
of a clip whose subtitles are kept beside it is not the kept file: it is made
whole and sent with its length and no ranges ("Getting them out"). **Where a
tab relays the answer** (the web edition, and THIS PHONE, whose WebView runs
the same relay), nothing on the way waits for its reader, so an open range
(`bytes=N-`, what a `<video>` asks to play and to seek) is answered with **one
slice of 2 MB** at most and the file's true length, and the browser asks again
from where the slice ended, as for an episode from the engine
([`ANIME.md`](ANIME.md), "How a video travels"); answered to its end, each play
and each seek would hold the rest of the clip in the tab, a 3-minute 1080p
clip's 100 MB. On a computer the server's stream waits for its reader, so there
an open range runs to the end. A page's image and a still are answered whole,
with no ranges: nothing seeks in one.

**A tab's clip's subtitles** are served by the same route, as
`/api/highlights/<id>/subtitle-<n>`: the nth sidecar beside the copy in the
order they were kept (`clipSidecars`, by `sidecarsOf`: by number, then by
language, so `en`, `ja`, `en.2`), as `text/vtt` and `private, no-cache`, under
the same hidden rule, and a 404 past the last, for a page, or for a clip with
none. They are found by the copy's name in its folder, never listed in a
column, so a clip made before they were served and one a library file brought
in have theirs. A route of its own would be one more address with a `[param]`
for `tests/visibility-guard.spec.ts` to hold.

## /highlights

Every highlight, newest first, by day (`TODAY`, `5 NOV`). The filters, the
search and the open item are in the URL (`kind`, `series`, `lost`, `q`,
`open`), so a reload, ← and a link land on the same view:

- **ALL, QUOTES, PAGES, CLIPS** with their counts, **SERIES · ALL ↓**, and
  **NO WAY BACK** with its count while there is an orphan.
- **Search** over quotes and notes, and series' names, as titles are
  compared (`pokemon` finds "Pokémon", `re zero` finds "Re:Zero"): the match
  in full ink, weight 600, covering the words it was found in, accents and
  punctuation included (`foldSplit`), and `IN THE NOTE` when that is where it
  was.
- **The open item**: beside the list (560px) where the sidebar is, from
  1024px with a fine pointer; the whole screen below that. A quote opens
  with its paragraph and the one before, dimmed, the marker drawn over the
  quote's words, ≡ when it has a note; the colours, NOTE, the line it was made
  on, and **CH. 3 →**, COPY, DELETE. A page opens large (a click opens the
  image alone), SAVE IMAGE. A clip plays in place with its subtitles (a
  computer's inside its MKV, a tab's beside it as `<track>`s: "In a tab"),
  SAVE CLIP (the MKV, or an MP4 with a track burned in: "Getting them out").
  On the desktop its height is `panelFit`'s `--panel-room`, which ends at its
  column's end or at a failed save's stack, whichever comes first, so the
  stack is taken off once, and a band that comes or goes is measured again
  with no scroll ([`WAITING.md`](WAITING.md), "The stack covers nothing:
  sheets sit above it").
- **Orphans and DETACHED** are said, not hidden: a dashed tag, and no →. An
  orphan names its entry by the registry's unit, so a novel's says `FROM A
VOLUME NO LONGER IN THE SERIES` (`kindFacts('novel').unit`).
- **DELETE** is at once, with **HIGHLIGHT DELETED · UNDO** in the band; the
  row waits ten minutes (`UNDO_MS`) and then goes with its copy, at the
  next listing of `/highlights` or the next page kept from the reader,
  whichever comes first (`purgeDeleted`, which picks and deletes in one
  immediate transaction, so a keep reviving a row in another process cannot
  land between the two). **The band lasts the window and no longer**: the
  action answers `undoMs` beside the id, and the band ends that long after
  the answer arrived (a duration, since the phone's clock is not the
  workstation's), as its own ✕ ends it. **An UNDO past the window is
  refused**: `/highlights`' `?/undo` checks the row was deleted no more than
  `UNDO_MS` ago, the purge's edge, so a tab that slept through its band's end
  says `THAT HIGHLIGHT HAS GONE FOR GOOD` rather than bring back a row the
  next keep or listing would have purged. The reader's UNDO goes through
  `/api/highlights/<id>`, which checks the same window and answers 404 past
  it: its band is 6 to 10 s, well inside the window, but a tab that slept
  under that band would otherwise still bring the row back.
- **The disk line**: `ON THE WORKSTATION · PAGES 14 MB · CLIPS 412 MB · QUOTES
TAKE NONE`, of what shows, and **EXPORT →**.
- **`?series=`** (the series screen's row, or SERIES ↓) reads in reading
  order, by chapter or by season and episode, with **EXPORT**.
- **Empty**: `00 — NO HIGHLIGHTS YET` and where they're made.

It is reached from the desktop sidebar's foot, **HIGHLIGHTS** after HISTORY
with its count, from **MORE** on the tablet, phone and TV (the same row), and
by **`/highlights`** in any bar that parses commands (`parseSearch`,
`src/lib/library/search.ts`): `/highlights lamp` lands with the word in its
search. The row is absent while there are none, and a hidden series' are not
counted without reveal. On a TV it is the same page as elsewhere.

## The series screen's row

**HIGHLIGHTS · 14 · 3 NOTES →** after ABOUT, above the phone's DETAILS fold
(on a TV, under the block); after LISTS on the tablet and the desktop. Only
when the series has one. A book's quotes are counted bare (`14`), a manga's
pages and an anime's clips by their word (`6 PAGES · 1 NOTE`, `4 CLIPS`): `seriesLine`,
`src/lib/library/highlights.ts`. It opens `/highlights?series=<id>`. The row
is in the markup twice (after ABOUT, and in LISTS' group), one shown per
layout, because the screen places rows with CSS `order` and the phone's fold
and the tablet's order want different places.

## DELETE's line

The series screen's DELETE and a book's DELETE say **14 HIGHLIGHTS ARE KEPT**,
why, and **DELETE THEM TOO** as a switch under it, off each time the sheet
opens; on, the action reads **DELETE WITH 14 HIGHLIGHTS** and posts
`highlights=1` (`deleteSeries(ids, reveal, { highlights: true })`). The sheet
is `series/[id]/DeleteSheet.svelte`, a copy of the shared `ConfirmSheet` with
the row after its lines, drawn with the screen's mono labels in capitals as
every other confirmation is. The library's bulk DELETE
(`src/routes/search/SelectionBar.svelte`) draws the same row for its
selection, `31 HIGHLIGHTS IN 4 SERIES ARE KEPT` (`keptAcrossLine`), with the
same switch.

## Getting them out

- **EXPORT** on a series' list, and the page's **EXPORT →**: a sheet with the
  Markdown that leaves (a panel at the side, keeping a sheet's keys: Escape or
  BACK closes it, and focus stays in it while it is open), COLOURS (LEAVE OUT, AS A TAG), **COPY ALL**
  (`COPIED · 14` in the band, over a plain-http address too: every COPY is
  `copyText`, `src/lib/clipboard.ts`) and the file (`/api/highlights/export`,
  `hoshizora-no-shisho.md`).
  Quotes as block quotes, notes as plain paragraphs under them, one heading per
  chapter in reading order; the page's export groups by series. Both are
  `toMarkdown`, one pure function.
- **SAVE IMAGE**: the page as kept. **SAVE CLIP** opens a sheet with two
  shapes (Out X2): **MKV · SUBTITLES AS TRACKS**, the clip as kept with every
  track, the subtitles kept beside it carried inside too, and its size as
  kept, saved by the copy's own `?save=1`; and **MP4 ·
  SUBTITLES BURNED IN**, made on the workstation when asked ("The MP4"), with
  **BURN IN** offering the clip's subtitle tracks (its own, then those kept
  beside it) and NONE, and SAVE
  naming the file `toudai-no-mukou-ep07-1204.mp4` (`copyName`). On a phone or
  a tablet, where the browser can share a file, the MP4 goes to the share
  sheet; on a desktop (`desktop`, a fine pointer from 1024px) it downloads even
  though Chrome, Edge and Safari there say they could share it, and so it does
  anywhere a browser cannot. It is saved as every file a page saves is
  (`saveBlob`, `src/lib/web/download.ts`), so inside the phone app, on a paired
  computer's page, it goes through the app's door to Android's "save to" sheet
  ([`ANDROID.md`](ANDROID.md), "Saving a file"), where the app's WebView would
  download nothing (it has no Web Share either, unchecked, so that page never
  shares). `saveBlob` does not wait for Android's sheet, so the sheet says SAVED
  · NAME as the file is handed over, as every save through the door does
  (`tests/browse-player-clip.e2e.ts` stands the door in).
  Where no ffmpeg runs (a tab) there is no sheet: SAVE CLIP is a plain link to
  the MKV, with its subtitles inside ("In a tab").
- **The MKV saved carries its subtitles.** A clip whose subtitles are kept
  beside it (a tab's, or one a library file brought in) is saved with each
  inside as a SubRip track, as the lane writes subtitles and every player
  reads them: in the order kept, tagged in ISO 639-2 (`iso3`; `und` for a
  language the source didn't name), named by its label (EN, EN-2), and the
  one `/highlights` plays by default (the first of the language shown at KEEP,
  `clipSubtitles`) the only default, so a clip kept with none showing has
  none. The packets are copied, never encoded (`savedClip`, export.ts):
  mediabunny in a tab, in the media jobs' turn (`inTurn`, `withSubtitles`),
  the room asked first; ffmpeg (`-c copy`) on a computer, the file's own
  tracks as they are and its own default subtitle, if it has one, still the
  default. It is made whole before a byte is sent, into a `.part` in `clips/`
  held from the sweep and removed once sent, cut short or failed, and sent
  with its length and no ranges, since a range of it is not one of the kept
  file (NO ROOM answers 507, another failure 500). A sidecar with no cue is
  left out; a clip with none is its kept file, byte for byte, ranges and all.
  The sidecars stay beside the copy, the kept form. mediabunny 1.66.7 writes
  subtitles only as WebVTT (`S_TEXT/WEBVTT`), which ffmpeg n9.0.2 does not
  read (ffprobe names no codec, and ffmpeg will not take the track out), nor
  the players built on it: each track's entry is rewritten in place to
  SubRip (`S_TEXT/UTF8`), its two spare bytes and its `CodecPrivate` (the
  WebVTT header) made Void elements, so no byte after them moves
  (`asSubRip`). A block of either is the cue's text, its time in the block.
  Read back by ffprobe and ffmpeg in the tab spec and the export spec, and
  by a walk of the file's EBML in both browsers (`web/tests/anime.e2e.ts`).

## The way back to a clip

EPISODE · 12:04 → opens the episode at the clip's in point, by `?t=<seconds>` on
the player's URL (`wayBackHref` writes it, `startSecond` reads it, both in
`src/lib/library/highlights.ts`). The rules, for anything else that links there:

- **It wins over the saved place once.** The URL loses it as the player spends
  it, so a reload opens at the place the episode has reached, and NEXT and
  PREVIOUS never carry it. A failover or TRY AGAIN keeps the second it was
  heading for. A `?t=` beside a saved place draws no RESUMED band: the band says
  the saved place won.
- **Only plain seconds count** (`734`, `734.5`). Anything else, and a second at
  or past a known length, is no place: the saved place and its band stand. A
  length the catalogue didn't give is checked against the file's when it comes.
  A second the file itself refuses makes this the plain open it would have been,
  from the saved place, showing and recording its place as any other does.
- **It is not progress until the viewer plays from it or seeks.** Nothing is
  saved while the picture sits where the link put it, by a seek's own
  `timeupdate` or by leaving; a refused autoplay leaves the saved place where it
  was. A full second played from there makes it the viewer's, and so does a
  seek by hand, paused or not (the scrubber, ←/→ and the ±10 and ±1m cells,
  FROM 0:00, SKIP INTRO or SKIP ENDING, a kept clip's box on the scrubber): that
  open records the place the seek landed on, as a plain open does. An in point
  past the ending does not mark the episode watched on arrival.

## Clips

MARK IN, MARK OUT and KEEP in the player's bar (I, O, ENTER), on a desktop,
a tablet and a phone; a TV makes none ("Limits"). On a phone held upright they
are a row of their own, three cells under the scrubber and above what scrolls
(A10), and ✕ is the IN cell pressed again. The range follows the playhead with its
length, stops at 3:00 (`3:00 · AT MOST · OUT m:ss`), and an out before the in
swaps them (`clipRange`). A range past 3:00 asked of the server is cut at 3:00,
and an out before the in is put in order (`clipAsk`). Kept ranges are boxes above
the track; a click on one seeks to its start. Offline and incognito dim MARK IN
with their words, and the server refuses a KEEP from incognito. BACK and ESC drop
the range before they do anything else. A tab makes clips of the episodes it
has kept, by its own way ("In a tab", below); THIS PHONE makes none.

**The job** (`src/lib/server/highlights/clips.ts`) is in memory, one at a time, in
a lane of its own, never behind an episode download. A row is written only when
the clip exists; a job is forgotten by a restart, and its partial files are
`.part`, swept at the lane's first use (with any file no row points at), so a
restart mid-cut leaves neither a row nor a file. Being in memory, a clip being
made is lost to a restart without a word: the owner marks it again.

- **A downloaded episode** is cut from its file in one step, with every subtitle
  track. Text tracks (SubRip, WebVTT, an MP4's mov_text) are read out as WebVTT
  up to the out point first, cut and shifted to zero (`cutCues`, as a streamed
  episode's), and written as SRT: Matroska cannot hold mov_text, so a copy of
  one failed every clip from such a file, and a cue that began before the in
  point is kept, cut to the range (an input seek keeps it with its whole
  length, running past where it ends). SubStation stays itself, in band, for
  its styling; a picture track (PGS, DVD, DVB) is copied as it is, so a picture
  shown across the in point is lost with the seek, since it has no text to
  cut. A text track that won't read out is left out, and the clip still is.
- **A streamed episode** is fetched first (`FETCHING 1:32 FROM THE STREAM · 1 OF 2`),
  then cut (`CUTTING · 2 OF 2`). The playlist is read through the loopback proxy
  and trimmed to the segments covering the range, so ffmpeg asks for those and
  nothing else: handed the whole list it opens the first segment to probe the
  stream, whatever `-ss` says. The trimmed list is served over http for the one
  fetch, because ffmpeg's HLS reader carries the proxy's secret to a segment only
  from a playlist it opened over http, and for that reason a key's or an init
  segment's `URI=` is made absolute too (the list is served from another port,
  where a root-relative one answers 404). `#EXT-X-MEDIA-SEQUENCE` is rewritten as
  the first kept segment's own number, because an AES-128 key with no IV decrypts
  by it. Subtitles are fetched, cut and shifted to zero here (`cutCues`), each as
  its own track, with the one showing at KEEP as the clip's default.
- **Audio: a clip keeps every track, as it does subtitles, with the one heard at
  KEEP as its default** (with none matched, the track the master calls DEFAULT,
  else the first). The one heard is the track the element plays, not the one
  chosen: after a downloaded file's copy failed, the file plays its own track,
  and the clip names that one (`clipAudio` in `src/lib/library/player.ts`). A
  downloaded file's come with the file, and the player sends the heard
  track's place among them beside its code (`audioAt`), since two tracks of
  one language (ES and ES-2, both `spa` in the file) are not told apart by
  the code alone; the place wins where the file's tag there agrees with the
  code, else the language decides, as it does for a page that sends no
  place. A stream's tracks are named by their language alone: its renditions
  are the master's, not the quality's list, so the player sends no place for
  one. A streamed episode's
  separate tracks (a master's `#EXT-X-MEDIA:TYPE=AUDIO` for the chosen variant's
  group, including the masters `serveMaster` makes, else the quality's own `audio`
  list when a master names none) are each fetched as an input of their own, trimmed
  to the same range. Each input keeps its own start, because a video's and an
  audio's segments begin at different seconds, and each is sought by it at the cut,
  which is what keeps them in step. **A track the stream names and does not deliver
  fails the attempt**, and so does one that ends more than a second before the
  picture: a clip that says made and is silent is worse than one that says why it
  wasn't. Separate tracks replace what the video carries, as in a download; a
  rendition with no URI is inside the video and is kept beside them.
- **A variant that isn't a playlist** (`serveMaster` wraps a hoster's plain file the
  same way, so the master names something that is really an episode) is noticed from
  its first bytes and never read whole, then cut as a file by range, with its audio
  beside it.
- **Exact to the frame** means the video is encoded: a stream copy can only start
  on a keyframe. (The handoff's Main 05 says the clip copies the video; the two
  cannot both hold, and exact won. It costs a few seconds per clip.) The release bundles an **LGPL ffmpeg with no libx264**
  (`ops/release/versions.json`), so the encoder is chosen at run time: libx264 if
  this ffmpeg has it, else libopenh264 (the bundle's), else libvpx-vp9. What
  this ffmpeg has is read in one place, `src/lib/server/encoders.ts`, which the
  player's converted copy reads too (doc/ANIME.md, "A downloaded
  copy always wins"); the lane keeps its own pick and settings, and never takes an encoder
  on a graphics card, which is the player's alone. The
  lane's spec (`tests/highlights-clips-db.spec.ts`) runs on either binary by
  `FFMPEG` and `FFPROBE`, and has been run whole on n8.1.3-25, the earlier pin,
  and on n8.1.3-1018, the pin since (each extracted from its archive): every case
  passes there, frame-exact downloaded and streamed cuts past the first minute,
  every track with its default, and the still included, and a made clip's
  video says `ENCODER=Lavc62.28.103 libopenh264` (`Lavc63.1.101 libx264` on
  this box's n9.0.1). The row's `quality` says which it was: `mkv h264` for
  either H.264 encoder, `mkv vp9` for the fallback (`/highlights` prints it).
- **A stream that stops answering** is noticed even though ffmpeg's HLS reader
  skips a segment it can't get and exits 0: its warning is read, and a file
  shorter than its segments add up to is a hole. A range ending past the last
  segment is the clip that exists, and `clip_out` says where it ended; a range
  wholly past the stream makes nothing. A downloaded episode's MARK OUT past
  its end is cut at the **picture's** end, and `clip_out` says so: the
  episode's video stream's length, read once per job by ffprobe
  (`pictureLength`: the stream's duration, else its DURATION tag, else its
  last packet's end, read from the file's last minute), never the file's own,
  which a subtitle cue or a sound past the last frame stretches. A Matroska
  file mediabunny wrote (a tab's kept episode) has a length and no tag, so
  ffprobe reads only its last minute's packets (`-read_intervals`); one with
  no length either (ffmpeg writing to a pipe) is read whole, once per job.
  The file's subtitle tracks are cut to that
  end too. A second KEEP of the same past-end range is the clip already kept:
  before the cut the lane asks for a row ending where the cut would
  (`keptToEnd`, the same reading), since `keepClip`'s own look compares the
  range asked. A row kept before this, whose `clip_out` is the MARK OUT asked,
  is still found by that look. The job keeps the MARK OUT asked until
  its row is written (`Made.end` carries where the stream ended), so a clip
  that fails after its fetch shows, and TRY AGAIN asks, the range asked.
- **Why it wasn't made**: THE STREAM STOPPED ANSWERING AT m:ss, THE WORKSTATION
  ISN'T ANSWERING (the engine down, or a KEEP nobody answered), NO ROOM ON THE
  DISK, and two the handoff doesn't name: THE FILE COULDN'T BE READ (a local file
  that won't read is not a stream), THE EPISODE IS GONE (deleted mid-cut).
  TRY AGAIN keeps the range and asks the stream afresh. Any new ask of a
  range, TRY AGAIN or a plain KEEP, **replaces** that range's failed job on
  the workstation (a failure of another range stays), so a poll, a reload or
  a second device can't read the old failure as the newest word on that range;
  the page that asked lets go of its own copy too once the workstation has
  answered (the same range read as the workstation reads it, `clipAsk` within
  0.05 s), so the failure's dashed box does not stay under the made clip's. The
  player also won't take back an id it has let go of, for a poll already in
  flight.
- **A KEEP that got no answer, or a refusal**, is drawn over whatever job the band
  holds. No answer (or a 5xx) is THE WORKSTATION ISN'T ANSWERING with a TRY AGAIN
  that asks afresh; a 400 is THAT RANGE CAN'T BE KEPT, a 403 INCOGNITO KEEPS NO
  CLIPS and a 404 THE EPISODE IS GONE, with ✕ and no TRY AGAIN, since the same ask
  gets the same no. The band stays until the next KEEP or ✕; a poll answering for
  another job says nothing about that KEEP.
- **In a tab** the server answering is the tab's own, so where the band would
  name the workstation it says what `noAnswer` says (TSUNDOKU DID NOT ANSWER),
  and the KEEP a tab refuses is THIS PHONE's 501, NOT ON THIS PHONE, with ✕
  and no TRY AGAIN. A tab takes a streamed episode's KEEP as a kept one's.
- **ENTER is KEEP only when no other control has focus** (nothing focused, the
  track, or KEEP itself). A focused ✕, TRY AGAIN or transport cell keeps its own
  Enter. A kept box is no stop for a TV's pad (`data-focus-skip`), so ↑ from
  the cells lands on the track there.
- **The 3:00 is measured from the IN**, on whichever side the out went, so a range
  always contains the point the viewer marked (`clipRange`).
- **A second KEEP** of the range already being cut is that job; of another range
  it waits its turn; of a range already kept it answers the clip that exists.
- **Leaving or NEXT** does not stop a job; `/highlights` says KEEPING until it is
  made, and then reads its list again for the clip's row as it does for a
  page sent (`refreshForNewRow`, "Pages" above): never over a navigation on
  its way (a chip, OPEN, ✕, the search, a step back), which a refresh would
  take over and drop, and once more when that navigation lands, since the
  workstation may have answered its list before the clip was made. A dropped
  link would be pressed again (`retryDroppedLinks`, doc/NAVIGATION.md), but a
  step back and the search's `goto` would not. A series hidden while its clip is cut is hidden in the row (read at the
  end) and off the poll with reveal off.
- **CLIP KEPT's band** (A7) reads `CLIP KEPT · 1:32 · EP. 7 · 12:04–13:36`, then
  **NOTE**, then **OPEN →**, and stays 6 s while the controls are up (it waits
  for them otherwise). **NOTE** opens a small sheet over the picture
  (`ClipNoteSheet.svelte`, on the same note draft as the page's and the quote's
  sheets, `noteDraft`) with the
  clip's note in a textarea, empty for a clip just made, and pauses the episode;
  closing it plays the episode again only if it was playing when NOTE was
  pressed. The note is saved by `PATCH /api/highlights/<id>` `{ note }` when the
  field is left and on closing. A save that fails keeps the words in the sheet
  and says NOTE NOT SAVED · IT STAYS HERE; closing again with nothing typed
  since lets them go, so a workstation that is away cannot hold the episode. A
  series hidden while the sheet is open answers that PATCH 404, which is the
  same failure.
- **The sheet is its own state, not the band's**, so the band's 6 s does not
  take it. ✕, ESC, BACK and the scrim close it, saving first. A new KEEP's band
  closes it at once, and NEXT or leaving the episode take it with the player;
  in those three a note not yet saved is sent on the way out (`keepalive`) with
  nobody to read the answer. While it is open every key is the note's: letters
  (I, O, F among them), space, ENTER (a new line) and the four arrows reach the
  textarea and none of the player's keys fire; ESC closes the sheet and does
  nothing else (not the range, not the bar). On a phone held upright the sheet
  rises from the foot of the screen over the marking row. A TV makes no clip,
  so it has no band and no NOTE.

### In a tab

A tab has no ffmpeg, so its clip is not encoded: `cutInTab` in `clips.ts`
loads `src/lib/server/media/clip.ts` by `await import`, only where ffmpeg does
not run (the self-hosted server never loads mediabunny), and in the media
jobs' turn (`media/turn.ts`: never beside an episode kept or a sheet drawn).
It cuts a kept episode from its file, and a streamed one from its stream.

- **The packets are copied from the key frame at or before MARK IN** to MARK
  OUT, never decoded, into an MKV through the writer a kept episode goes
  through (`media/write.ts`: the head in memory, the body on disk, joined at
  the end, since a tab's file is written from its start to its end). A copy
  can only start on a key frame, so **the clip begins up to a key frame's
  distance before MARK IN** (an episode's GOP, two seconds in the web suite's
  videos), and **the row says so: `clip_in` is the key frame's second**, the
  file's real start. The kept box over the track, the way back (`?t=`), the
  band's `CLIP KEPT · 0:07 · … · 0:12–0:20` and the length all agree with the
  file. A KEEP of the same range again is the clip already kept: the lane
  finds the key frame first and asks for a row from it to where the cut would
  end (`keptFromKey`: `keyBefore` answers the key frame and the episode's
  length, and `clipEnd`, `cutClip`'s own rule, says the end, so a MARK OUT
  past the episode's end finds the row whose `clip_out` is the episode's
  length). It looks only when a kept clip starts before MARK IN and ends at
  MARK OUT, or inside the range, where the episode's end would be: a first
  KEEP looks for nothing, nor one beside a clip that ends before its MARK IN
  (a second clip further on in the episode); over a stream the
  look is a slice or a few of the host's, asked of the first stream a cut
  would read (the episode's length may ask its last segment too). The clip
  found, the job says what its row does, as a cut one does. The episode's
  streams are resolved once per job, for the look and the cut alike
  (`picksOf`): TRY AGAIN asks the source afresh once, since a source asked
  again too soon answers with fewer videos, and a first resolve that fails
  fails the cut rather than being asked a second time.
- **The job keeps MARK IN and MARK OUT as asked until its row is written.**
  The key frame and the clip's real end ride in `Made` and reach the job beside
  each other once the row is in (`runJob`). A MARK OUT past the episode's end
  is cut at the end, and the row's `clip_out` is the episode's length; a clip
  that fails after the cut (the row refused, the series gone) still shows the
  range asked, TRY AGAIN posts it, and a new KEEP of it replaces the failure.
  The sidecars are cut to the clip's real end, not to the MARK OUT asked.
- **Measured** (mediabunny 1.66.7, Node, Chromium 153 and Firefox 155, on the
  web suite's MP4 and HLS kept as a tab keeps them): trimmed from the key
  frame's own timestamp, with no shift (`shiftTolerance: 0`) and the `shrink`
  boundary, the picture starts at 0, the sound at its first frame inside the
  range, and the length is MARK OUT less the key frame by mediabunny, ffprobe
  and both browsers' `<video>`. Trimmed from MARK IN, the key frame lands
  before zero; a shift tolerance moves the picture a frame late; the `expand`
  boundary starts the sound 0.4 s before zero, which a browser counts in the
  length. Each clip took 2 to 55 ms.
- **A streamed episode is cut from its stream**, read as a tab keeps one
  (`keep.ts`): `whatItIs` reads the first slice (a playlist's master to the
  variant nearest the quality on the screen, then the media playlist), and `inputOf` hands mediabunny a
  `UrlSource` whose every read is `askingFetch`'s, a range of at most a slice
  (`SLICE`, the engine port's 2 MiB) of the server's own media route, asked in
  the process (`askRoute`, a tab's keep's own, exported from
  `anime/download.ts` for both), so the host is asked through the same relay
  the player's requests take. The packets are copied as
  they come: reading the stream is the job's fetch, so the band says FETCHING
  … · 1 OF 2 while it reads and CUTTING · 2 OF 2 while the still is drawn. The
  episode's streams are tried in turn, nearest the quality on the screen first
  (`streamsToTry`, as a download tries them); an HLS master is read at the
  variant nearest that quality too (`nearestVariant`, by the rule a computer's
  clip reads a master by, `pickVariant`: a tie goes to the first, a variant
  with no `RESOLUTION` reads as 0), so a tab and a computer cut the same
  variant of the same KEEP, where a tab's keep of the episode takes the best
  (`bestVariant`). The key frame a TRY AGAIN beside a kept clip looks for
  (`keptFromKey`) is read through the same `streamed`, on the cut's variant.
  Its subtitles are the stream's tracks, asked of
  the server's subtitle route (`serveSubtitle`), cut and shifted from the key
  frame as the sidecars are. ✕ stops the reading at the next ask, not at the
  copy's end. Offline a stream can't be read, so its MARK IN says NOT KEPT
  HERE then (`clipReason`); a kept episode's clip is cut as well offline as
  online.
- **What a stream's clip asks of its host** (mediabunny 1.66.7, measured in
  Node through `askingFetch` on the web suite's video made four minutes long
  and weighed as its host weighs it, and in both browsers on the suite's own):
  the first slice, to know what the video is, then **from the range's place
  on**, never what lies before it, as a playlist or an MP4's index says where
  (`web/tests/anime.e2e.ts` holds the MP4's to it). A 3-minute range is its own
  bytes over a slice, plus the first: about (MiB a minute × 3) / 2 slices, 48
  at the web host's 4.5 Mbit/s, about 90 at 8 Mbit/s, 27 at 2.5 Mbit/s; the
  Node run asked 57 for 30 to 210 s at 32 MiB a minute, and 49 for 60 to 240,
  a range late in an episode costing its own bytes and not the episode's.
  Every count is one variant's: of a master, the one nearest the quality on
  the screen, which is the one a clip reads. In
  Firefox, on the same four minutes weighed the same way, 30 to 210 s asked 52
  slices, 104 MiB, in 6.6 s, its 96 MiB share with the first slice and a few
  read ahead. Past MARK OUT mediabunny reads ahead, at most as far as its
  cache (`CACHE`, 16 MiB), while the copy runs: Node, quick to answer, read
  on to the file's end (9 slices for 30.5 to 37 s of a 32 MiB minute); a tab,
  one engine call at a time, had finished before it (each browser asked 4 or
  5 for the same range). An HLS is asked by segment, the first and last of
  the episode a slice each for where it starts and ends, the one before the
  range for its key frame.
- **Firefox's memory while a stream is cut** (Firefox 155, by hand: the PSS
  of each of the browser's processes every 250 ms, on the web suite's world
  with its MP4 made four minutes long by `make.sh`'s commands and weighed to
  32 MiB a minute, 128 MiB; KEEPs asked straight with no player open, 8 s
  apart, then the whole episode kept as the reference). The tab's content
  process, which runs the page and the tab's server, is the one that moves.
  Each line: the last sample before, the peak, and the lowest in the 7 s
  after.

  | Range         | Asks, read  | Took   | Content process          | All of Firefox              |
  | ------------- | ----------- | ------ | ------------------------ | --------------------------- |
  | 30 to 60      | 12, 24 MiB  | 1.9 s  | 179, 306, 216 MiB (+127) | 1674, 1904, 1797 MiB (+230) |
  | 30 to 120     | 28, 56 MiB  | 3.5 s  | 207, 370, 253 MiB (+163) | 1789, 1993, 1868 MiB (+204) |
  | 30 to 210     | 52, 104 MiB | 6.6 s  | 255, 461, 390 MiB (+206) | 1870, 2087, 2022 MiB (+217) |
  | 30.5 to 210.5 | 52, 104 MiB | 6.7 s  | 391, 615, 142 MiB (+224) | 2026, 2235, 1664 MiB (+209) |
  | 31 to 211     | 52, 104 MiB | 6.5 s  | 142, 390, 285 MiB (+248) | 1664, 1952, 1760 MiB (+288) |
  | keep, whole   | 64, 128 MiB | 53.1 s | 317, 492, 180 MiB (+175) | 1804, 2095, 1652 MiB (+291) |

  **The peak grows with the range**, less than in proportion: +127 MiB for
  30 s, +163 for 90 s, +206 to +248 for 3 minutes. None of it is the clip
  (the copy keeps mediabunny's cache and `write.ts`' head, and writes the
  rest to the body on disk): it is the slices' garbage, each crossing the
  engine port as base64 text held whole and copied on its way, and it stays
  until Firefox collects. Two 3-minute cuts 8 s apart stacked to 615 MiB
  before a collection took it to 142. **Keeping the episode climbs the same
  way**, through the same relay at a quarter of the speed: +175, to 492 MiB,
  before a collection mid-keep took it to about 210. So a 3-minute clip's
  peak from a quiet start, 390 to 461 MiB (all of Firefox, 1952 to 2087), is
  the keep's (492, and 2095), and the most measured, 615 (2235), was two
  clips back to back. What bounds it is where Firefox collects, which a tab
  meets keeping any episode; a range is never longer than `MAX_CLIP_S`
  (3:00), and at 1080p (about 180 MiB) it reads what keeping a 6-minute
  episode of the suite's does. The build stands on these numbers. On the
  suite's own 60 s file (an earlier run) 7.5 s cuts rose about 29 MiB and
  57 s ones 115 to 125, while keeping that 32 MiB whole, slowly (35 s), rose
  43: a keep that slow was collected before it climbed far.

- **A stream it can't read is said so.** One whose host failed on every
  server is THE STREAM STOPPED ANSWERING AT where the last server's copy had
  got to (the episode second every track was copied to, `cutClip`'s progress
  from mediabunny's processed time), or at MARK IN when it failed before a
  packet inside the range, as no stream at all does. An engine that is not
  answering, before the copy or in the middle of it, is the engine's and not
  the stream's: TSUNDOKU DID NOT ANSWER, with no other server tried. The
  relay's 503 is any `EngineError` (`serveMedia`), so `askRoute` reads it as
  the engine down only while the engine client's mark stands (a refused or
  reset connection sets it, an answer clears it), and throws `EngineError`
  'down'; a 503 with no mark, the client's 60 s timeout of a slow source, stays
  the stream's and the next server is tried. A tab's keep meets the same throw
  where it met the 503, and still tries each server (its error text is the
  engine's words). An HLS of a kind no tab reads (MPEG-TS segments, encrypted, or with its audio
  apart: `keep.ts`' `NotKeptYet`, before a byte is written) is THE FILE
  COULDN'T BE READ, since the stream did answer; no room is NO ROOM ON THE
  DISK, before a byte, from the host's size (or a playlist's likely one) in
  the clip's share of the episode, twice, and asked of nothing when no size is
  known, as a tab's keep isn't.
- **Its subtitles are the episode's sidecars**, cut and shifted to zero from
  the clip's real start (the key frame, not MARK IN), and kept beside the copy,
  named from it by `subtitleSidecar`'s rule: `clips/<id>.<lang>.vtt`, and
  `clips/<id>.<lang>.<n>.vtt` for a second of a language. The lane's sweep
  keeps a row's sidecars, and a highlight gone for good takes them with it
  (`removeHighlightRows`). A subtitle inside the kept MKV (a file kept on a
  computer and brought over) is not copied: mediabunny's copy takes the picture
  and the sound. **`/highlights` plays them**: each is a `<track
kind="subtitles">` of the clip's `<video>`, served beside the copy ("The
  copies"), labelled as the player names tracks (`EN`, `JA`, `EN-2` for a
  second English, `langCode`), and listed by the page's load from the folder
  for the open clip only (`clipSubtitles`). **They travel with the clip**:
  SAVE THIS LIBRARY carries them after its copy, an open names them from the
  clip's new id, REPLACE sets them aside with it and UNDO brings them back
  ([`LIBRARY-FILE.md`](LIBRARY-FILE.md)), and the backup's mirror keeps them
  with its copy ([`BACKUPS.md`](BACKUPS.md), "Highlights' copies").
- **The subtitle showing at KEEP is the default.** KEEP sends the track the
  player shows, and `writeRow` keeps the matched sidecar's own language in the
  row's `track` (`sameLang`, as the computer's clip marks its default track
  with it), or null when none showed or none matched; `/highlights` marks the
  first sidecar of that language `default`, so the browser shows it at once
  (both browsers, `web/tests/anime.e2e.ts`). Each open clip gets its own
  `<video>` (`{#key}` on its id): a reused one keeps the last clip's showing
  track, and the browser picks a default only for tracks added to a new element,
  so moving from one clip to another in the list would show the first's choice.
  A clip made before the column was
  written has `track` null and plays with none showing until one is picked. A
  computer's clip keeps `track` null: its MKV carries its own default inside.
- **Its still** is the clip's first frame, drawn by `media/frames.ts` where the
  worker has a decoder (`drawsFrames`), and written as WebP by the tab's own
  `sharp` (`convertToBlob({ type: 'image/webp' })`; both browsers give WebP,
  measured by the web suite). A browser that gives PNG under that type gets a
  `stills/<id>.png`, which the copy route types by its extension. **With no
  `VideoDecoder` the clip is made with no still**: the cut needs no decoder,
  and `/highlights` draws a clip with no poster.
- **The facts** (`copy_width`, `copy_height`) come from mediabunny's primary
  video track, and `quality` says the picture was copied, by the track's codec:
  `mkv vp9 · copied`, `mkv h264 · copied`.
- **Room**: twice the clip's likely size (the episode's bytes in the clip's
  share of its length) is asked of the browser's storage (`roomFor`, as every
  lane asks) before a byte is written; with too little the job fails as NO
  ROOM ON THE DISK and leaves no part. The parts are `<tag>.mkv.part`,
  `<tag>.mkv.body.part`, `<tag>.still.part` and `<tag>.s<n>.vtt.part`, held
  from the sweep while they are written (`holdPart`).
- **Every track of sound is copied, with its own default.** mediabunny's copy
  gives each output track its input track's disposition (measured in the tab
  spec: an episode of two sounds, the second the default, gives a clip of two,
  the second the default; the web suite's one sound stays the default). There
  is no sound to choose at KEEP in a tab: a kept file's sound tracks are not
  listed there (`fileTracks`), so the player sends none, and the clip has the
  episode's own default, which is what played.
- **SAVE CLIP hands the MKV over**, with its subtitles inside ("Getting them
  out"): the MP4 is the computer's ("The MP4").

### On THIS PHONE

MARK IN says NOT ON THIS PHONE (one line in a third of a 360 px row), I, O and
ENTER mark nothing, the poll never starts, and the KEEP route refuses with 501,
so no other door makes one.

## The MP4

`src/lib/server/highlights/export.ts`, served by `GET /api/highlights/<id>/mp4`.
Bare, the route answers what the sheet offers: the clip's subtitle tracks as
ffprobe reads them off the stored MKV (language and title, in the file's
order), then the subtitles kept beside it (a tab's clip's, brought in by a
library file), labelled as `/highlights` labels them (EN, EN-2), the clip's
default track (the file's own, else the one `/highlights` plays by default;
chosen first; NONE when there is none),
whether this ffmpeg makes H.264, the MKV's size, and the percent of an export
of this clip under way (MAKING THE MP4 · 40%, polled by the sheet each
second). `?burn=<track>` or `?burn=none` makes the file and answers it. Hidden
means hidden exactly as the copy is (`getHighlight(id, reveal)`, the same 404),
only a clip, only a track the file has (400 otherwise), `private, no-cache`,
and `content-disposition` with the name. A route of its own beside `[file]`,
not a third `file` value: it answers JSON as well as bytes, and takes a query
the copy does not.

- **Encoded with what ships**: H.264 by the lane's own rule (`h264Args`, the
  video half of `encodeArgs`: libx264 where present, else libopenh264), never
  VP9; an ffmpeg with neither makes no MP4, and the sheet says so and offers
  only the MKV. AAC audio, **one** track (the clip's default, which the lane set
  to the one heard at KEEP), `yuv420p`, `-movflags +faststart`, and no subtitle
  or data stream left in the file.
- **The filter string.** `subtitles=` takes a filter string, where `:`, `\`,
  `'` and `,` in a path break it, and every Windows path has `C:\`. So ffmpeg
  runs with its working folder the clip's folder and the clip by its bare name
  (`<id>.mkv`, digits), `si=<n>` naming the track; nothing is escaped. The spec
  runs with a highlights folder whose path holds a space, a `'` and a `:`.
- **The look of the day** ([`ANIME.md`](ANIME.md), "The look"). The line is
  burned in the library's subtitle look as it is when the MP4 is made, as
  libass's `force_style` (`forceStyle`, `burnFilter`), quoted inside the
  filter string since it holds `,` and `=`. Sizes are the frame's own pixels
  (`PlayResX`/`PlayResY` from the probed video): the size is the look's step
  of 4.2 % of the frame's height (a picture alone, as our picture-in-picture
  window and a tablet see one; never under 12), the colour the line's, a box
  as `BorderStyle=3` in black at the box's opacity, else the outline's width
  round the letters (THIN 5 %, THICK 9 % of the size) or a soft shadow, and
  BOTTOM and RAISED along the bottom, TOP along the top, at 7 % or 18 % of
  the frame from that edge. libass draws a box or an outline, not both, so a
  boxed line has no outline. The sheet's MP4 foot says it while a track is
  chosen: `BURNED IN AT 100% · WHITE · BOX 60%`. **The face is the
  app's, IBM Plex Sans, shipped beside the bundle's ffmpeg**: libass finds
  faces through fontconfig, which reads TTF and OTF and not the app's WOFF2,
  so the release writes Plex's Latin regular, italic, bold and bold italic as
  TTF into `ffmpeg/fonts/` (`ops/release/fonts.ts`, unpacked from
  @fontsource's WOFF, the same Plex the app draws with, with its OFL licence
  beside them). Where that folder sits beside the ffmpeg the export runs
  (`bundleFonts`), the burn's `FONTCONFIG_FILE` is a file of its own in the
  highlights area (`.fontconfig/fonts.conf`, `fontConfig`) that names the
  folder first and then includes what the machine read before: the file
  `FONTCONFIG_FILE` already named, else `/etc/fonts/fonts.conf`, or Windows'
  font folder. So a machine without Plex installed burns Plex, and a
  character outside Latin-1 (Japanese, Cyrillic) still falls back to the
  machine's own fonts. Only the `latin` subset ships: @fontsource cuts Plex
  into subsets that are each a font of the one family, and libass chooses
  among a family's files by weight and slant, not by which holds a
  character. An ffmpeg that isn't the bundle's (a development box's) finds
  the machine's fonts as it always did. Measured on this box's n9.0.2 with no
  Plex installed: libass logs `fontselect: (IBM Plex Sans, 400, 0) ->
…/IBMPlexSans-latin-400-normal.ttf` and draws it; the release's pinned
  build was not run (its archive's address answers 404). A clip played on
  `/highlights` is a plain `<video controls>` and promises nothing of the
  look.
- **Track kinds.** A streamed clip's tracks are SRT (the lane writes
  `-c:s srt`), and so are a downloaded episode's text tracks; its ASS stays
  ASS and its picture tracks (PGS, DVD) are copied, so both reach a clip too. Text tracks (SRT, ASS, WebVTT and
  the other text codecs) are burned by libass. A picture track is listed dimmed
  with its word (`EN · PICTURES`) and refused by the route: burning one would
  need an `overlay` graph scaled to the picture, and no ffmpeg can make a test
  file of one from text to prove it.
- **Fonts.** libass draws nothing without a font. The release ships Plex's
  Latin faces (above), so a Latin line always has one; a line in another
  script needs one of the machine's. `tests/highlights-clip-export-db.spec.ts`
  burns a clip with fontconfig told of nothing but the bundle's folder, and
  reads the line in the pixels. Measured on n8.1.3-25, the earlier pin, with `FONTCONFIG_FILE` at an empty config: ffmpeg
  exits 0 and the MP4 carries no text (its frame byte-identical to NONE's), and
  its log says `Failed to load fontconfig fonts!` and `fontselect: failed to
find any fallback with glyph`. So the export runs at `-loglevel info`, reads
  those words, and fails with NO FONT ON THE WORKSTATION TO DRAW THE SUBTITLES
  rather than say made. The same words come when a font exists but has none of
  a track's glyphs (Japanese on a box with only Latin fonts): failed, not made
  with holes. NONE needs no font. Windows' font lookup is not measured ("Limits").
- **Not kept, and nothing left behind.** The MP4 is written as `<hex>.mp4.part`
  in the highlights area's `clips/`, so a crash's leftover is removed by
  `sweepClips` at the lane's first use (a part being written is held from that
  sweep, `holdPart`), and the backup mirror, which goes by the rows, never takes
  it. It is served only after ffmpeg exited 0 and ffprobe read it as H.264 with
  no subtitle stream, and removed when it has been sent, when it fails, and when
  the asker goes away: the request's abort kills ffmpeg. No row, no column.
  A subtitle kept beside the clip is burned from a copy with a bare name
  (`<hex>.vtt.part`, held and removed as the MP4's part is): its own name
  holds its language as the source gave it, whose `,` or `'` would end the
  filter string.
- **Bounded, one at a time.** A 3:00 clip at 1080p with a track burned in took
  110 s and 114 s on the pinned build with libopenh264 (a 12-thread Ryzen 5
  5600X at a load average of 40), so an export is stopped after ten minutes
  (`EXPORT_LIMIT_MS`, about five times that). One export runs at a time, in a
  slot of its own beside the clip lane, so a cut never waits behind an export;
  a second ask while one runs is answered BUSY at once (ANOTHER MP4 IS BEING
  MADE · TRY AGAIN IN A MOMENT).
- **What the sheet says**: MAKING THE MP4 with its percent, then SAVED · NAME;
  a failure in the player's words (NO FONT…, IT TOOK TOO LONG, NO ROOM ON THE
  DISK, THE WORKSTATION ISN'T ANSWERING, THE CLIP IS GONE) with TRY AGAIN. ✕
  and ESC while it is made stop it on the workstation. A share sheet wants a
  fresh tap, and a wait of a minute spends the first, so when the browser
  refuses the share the sheet offers SHARE NAME to tap again. The foot says
  MP4 IS MADE ON THE WORKSTATION · UP TO A FEW MINUTES, not the handoff's "a
  few seconds", which the measurement above does not support.

## Limits

- **A TV makes no clip.** Its bar is eight cells (▶❚❚, −1m, −10, +10, +1m,
  ← EP., the stream, EP. →), and MARK IN and MARK OUT beside them do not fit
  its 960 px inside the 28 px safe margin. Measured in the `tv` project, the
  row is 864 px; with no range, ten cells want 938 px with the stream reading
  `JA · EN SUBS · 1080P · 1.25×` (187 px) and 988 px with `JA · SUBS IN THE
PICTURE · 1080P · 1.25×` (237 px), so the stream cell is cut to 110 px.
  With a range (`IN · 1:23:45` 131 px, `OUT · 1:26:45` 140 px, `KEEP 3:00`
  107 px, ← EP. giving way) they want 1035 and 1085 px. The handoff's A9 drew
  MARK IN and MARK OUT over the six-cell bar the minute cells have since
  grown to eight. So a TV shows the kept ranges on its scrubber and the clips
  on `/highlights`, has no MARK cells, and I, O and ENTER are not its keys
  (its KEYS list leaves them out). Its layout is the owner's to choose.
- **The MP4's burn-in on Windows is unmeasured.** The Windows bundle's ffmpeg
  finds fonts by its own fontconfig, and whether it finds any on a friend's
  Windows is not known: no VM ran this. The bundle's Plex is named to it in
  a config file of the export's own, with Windows' font folder after it
  (`WINDOWSFONTDIR`), so a Latin line should find Plex there; that is not
  measured either. A machine with none fails the export
  with NO FONT ON THE WORKSTATION TO DRAW THE SUBTITLES rather than make it
  textless ("The MP4"); the next release's smoke test is where to read it.
- **An ffmpeg that does not start is named nowhere a person reads.** When
  `FFMPEG` or `FFPROBE` names a binary that is missing or will not run, the
  lane fails each clip at once, and what the player says depends on the
  episode. A downloaded one's cut fails as THE FILE COULDN'T BE READ (why
  `file`). A streamed one's fetch is ffmpeg's and its part is read by
  ffprobe, so every pick of the stream fails, and the player says THE STREAM
  STOPPED ANSWERING AT the MARK IN (why `stream`, stopped at the in point),
  which points at the source rather than at the workstation. SAVE CLIP with
  `FFMPEG` missing, or set but empty, offers the MP4 (a binary that lists no
  encoders is taken to have libx264) and then says THIS WORKSTATION CAN’T
  MAKE H.264 (501 `encoder`): Node's spawn refuses an empty name at once
  rather than failing to start it, and the export takes that as a missing
  binary, as the lane does. With `FFPROBE` missing, or set but empty, the sheet's first ask, the
  clip's facts, answers 500 `file`: it says THE CLIP COULDN’T BE READ as it
  opens and offers neither the MP4 nor the MKV. The server logs nothing of a
  spawn's error. A self-hoster looks at `FFMPEG` and `FFPROBE` in the
  server's environment instead. The
  launcher fills each on its own (`ops/release/launcher/plan.ts`): either
  one, unset or empty, is the bundle's own in its `ffmpeg/bin/`, so an empty
  one never reaches a server the launcher starts, while a server started any
  other way (a checkout's `yarn dev`, `node build`) takes it as it is. The
  lane's downloaded half, the export with either binary missing or `FFMPEG`
  empty, and the route's 501 for `FFMPEG` missing or empty are pinned in
  `tests/highlights-clip-export-db.spec.ts` ("a binary that does not start"
  and the route's own cases), and the lane's streamed half in
  `tests/highlights-clips-db.spec.ts` ("a streamed episode"); an empty
  `FFPROBE` is not, nor the lane with an empty `FFMPEG`.
- **A picture subtitle track (PGS, DVD) is not burned** into an MP4; it stays
  in the MKV.
- **The open clip is not the player.** It is the stored copy in a `<video>`
  with its still: a computer's clip plays its MKV's default subtitle only if the
  browser renders it, and a tab's plays its sidecars as `<track>`s, which the
  browser draws in its own style. The player's picture and its subtitle
  renderer live in `VideoPlayer.svelte` (the reader's), and should become one
  shared piece.
- **A chapter's highlights while offline** come from the page's load or a fetch;
  a chapter opened offline that the page did not bring shows only what waits on
  the device.
- **A chapter come back to while the workstation is out of reach and the
  device online** (asleep, the tunnel down) is answered from the device's
  kept copy, and the image reader takes that for the workstation's answer: it
  tells the two apart by `offline.serverOut`, which only the device's network
  moves. A page this reader kept there since the copy was made then reads
  HIGHLIGHT until the next load from the workstation.
- **Two devices overlapping the same words** while neither knows of the other:
  partly-overlapping rows stand as two, drawn over each other, until one is
  deleted; a selection made knowing both joins them.
- **No pinch on a page's copy**, in the sheet or on `/highlights`.
- **The TV has no layout of its own** for `/highlights`: no grid of copies, no
  tile sheet.
- **`cover` in the snapshot is never filled**: neither a page nor a quote
  writes it (a page's copy is its own picture).
- **A tab's clip starts on the key frame before MARK IN**, not on MARK IN
  ("In a tab"), and a stream's is cut only while the tab is online, and only
  of a kind a tab reads: an HLS of MPEG-TS segments, encrypted, or with its
  audio apart is not, as for a tab's keep. A tab's SAVE CLIP is the MKV,
  with its subtitles inside; a tab makes no MP4.
- **The saved MKV's subtitles are SubRip**, not the WebVTT kept beside the
  clip: each cue's text and timing, with no markup. None is lost there: a
  kept sidecar holds none (the KEEP writes it through `parseVtt`, which
  strips a voice or a class around the words and unescapes the entities),
  and SAVE CLIP reads it through `parseVtt` again.
- **THIS PHONE makes no clip.**

## Tests

- `tests/migrations-db.spec.ts`, migration 72: the table on a v71 library,
  nothing moved, no foreign key, the CHECKs.
- `tests/highlights-db.spec.ts`: the life through the app's paths (the
  cascade measured, delete.ts with and without DELETE THEM TOO, a book, a
  fold, a re-add by the importer and by browse's ADD, a tombstone, hidden
  before and after a delete, MOVE and MOVE BACK), the note, the colour,
  DELETE and UNDO, and a tab's clip's sidecars going with it.
- `tests/highlights-clip-export-db.spec.ts`: the MP4 made from a clip the lane
  kept, with each track and NONE, the burn-in proven by pixels, one audio, the
  route's refusals and hidden 404, no font, the abort, the time limit, BUSY and
  the sweep; a clip with subtitles beside it (one named `Português, it's`):
  the sheet's tracks after the file's own, labelled, the default by `track`
  or the file's own, each burned (by pixels) and a track past them refused,
  and SAVE CLIP's MKV through the copy route with them inside as SubRip, the
  file's own default kept, and none made for a clip with none or only an
  empty one; and a binary that does not start: the lane fails the clip (why
  `file`, with no part and no row), the export answers `encoder` with `FFMPEG`
  missing or set but empty (`file` for a missing `FFPROBE`) and frees its
  slot, the route answers 501 for either, and both work again once the real
  binary is back. Runs on either ffmpeg by `FFMPEG` and
  `FFPROBE`, and has been run on the pinned n8.1.3-1018 and the earlier
  n8.1.3-25 as well as the system's. When `FFMPEG` or `FFPROBE` names a binary
  that does not start (missing, not executable, set but empty, or failing
  `-version`), the file stops at once in its `beforeAll`, naming the variable,
  its value and the last line the binary wrote to stderr (for a build missing
  a shared library, the loader's reason, which comes with exit 127), rather
  than failing each clip case on its own; a case pins those words. A binary
  that starts but cannot cut fails each clip case at once with the job's why.
  The pins' checks that no part, no row and (with `FFPROBE` missing) no slot
  is left cannot fail with a binary that never started, and say so beside
  them; the slot's check with `FFMPEG` missing or empty can.
- `tests/highlights-clips-tab-db.spec.ts`: the lane in a tab, with ffmpeg
  pointed at nothing: the cut from the key frame and the row's `clip_in`,
  facts and quality, the sidecars cut from the key frame and named from the
  copy, a MARK OUT past the episode's end that fails after the cut (the job
  keeps the range asked, the next ask replaces it, the row's `clip_out` is the
  episode's end, a sidecar's cue past it is left out), the still where frames
  are drawn, the same range twice, the same past-end range twice (one row,
  the job's end the row's), NO ROOM before
  a byte, the sweep keeping a row's sidecars, a delete taking them; a streamed
  episode cut from its stream (the stream's key frame, each ask a slice of the
  media route, the fetch step, read once on a first KEEP), its subtitle tracks
  cut from the key frame and one that won't come left out, the same range
  twice found by a key frame looked for over the stream, TRY AGAIN beside a
  nearby kept clip resolving the stream once for the look and the cut, a KEEP
  after a clip that ends before its MARK IN reading one first slice (no look), the
  next server after one that fails, THE STREAM STOPPED ANSWERING at MARK IN
  with none and past it where a weighed HLS lost its sixth segment mid-copy,
  the engine down before the copy (one server tried, `down`) and in the
  middle of it, a 503 with no down mark taken as the stream's, THE FILE
  COULDN'T BE READ for an HLS of MPEG-TS segments, NO ROOM before a byte, and ✕
  stopping the reading of a weighed HLS at the next ask; a tab's KEEP of a
  stream taken (202) and THIS PHONE's refused (501); and the copy route's
  ranges on a 5 MB clip of the case's own: a bounded one and a suffix in every
  edition, an open one to the end on a computer and a slice in a tab and on
  THIS PHONE, 416, the whole file with no range or several, the cache line on
  each, SAVE CLIP's name on a range, a hidden clip's 404, and a still answered
  whole; SAVE CLIP of a clip with three sidecars (the MKV read by ffprobe
  from the PATH: the picture and sound as kept, then three SubRip tracks in
  the kept order with their languages, names and EN the one default, their
  cues shifted as kept; made whole with no ranges, nothing left of it), of one
  kept with none showing (no default), and of one with none (the kept bytes,
  on the web edition and THIS PHONE); the subtitle showing at KEEP kept in `track` (EN, JA, none, one with
  no sidecar), the sidecars served by place byte for byte with their 404s
  (past the last, a malformed token, none, hidden, a page), the load's list
  with the default by `track` (JA second in the folder's order), and the sound's
  dispositions copied (one sound, and two with the second the default).
- `tests/web-media.spec.ts`: the writer a tab's MKV goes through, and the
  clip's copy in Node: from the key frame at zero, its length, its room asked,
  where the copy has got to handed on in the episode's seconds, a MARK OUT
  past the end cut at it with `keyBefore`'s length giving the same end by
  `clipEnd`, to the bit, nothing left of a failure; and from a stream, an MP4 and an HLS each segment
  past a slice: the stream's key frame, every ask a slice at most, the MP4's
  first slice asked once, the HLS's segments after the range never asked, the
  room from the host's size, a master read at the variant nearest the
  quality asked (the 360p set, never the 720p one worth more) for the cut
  and for the key frame, where a keep reads the best, an MPEG-TS playlist
  refused before a byte, and nothing left of a segment that wasn't there;
  and a playlist's variants with their heights, the nearest by a computer's
  rule.
- `web/tests/anime.e2e.ts`, both browsers: a kept episode's clip marked a
  second past a key frame, CLIP KEPT, `/highlights` with its WebP still and
  its `<video>` playing, the copy's ranges through the tab's relay (206 as
  asked, an open range, 416) and a seek played on from, its one text track
  (EN, the default, showing) holding `Line 2` alone and active at 3 s, SAVE
  CLIP's MKV read for its length and its one subtitle track (SubRip, `eng`,
  the default, by a walk of its EBML); a second clip kept with subtitles off
  (C), whose track is no default, and the list moving between the two in the
  page: the second's track not showing, the first's EN showing again, and the
  second saved, its track no default; a streamed
  episode's MARK IN lit online, its KEEP taken (202), and NOT KEPT HERE with
  the network off; a streamed episode's clip marked, CLIP KEPT from the
  stream's key frame, playing 8 s on `/highlights` with `Line 2` cut to it, and
  a KEEP asked straight read a slice at a time from its first and then from the
  range's place on, never between, never whole; THIS PHONE's NOT ON THIS
  PHONE, which makes none.
- `tests/browse-player-clip.e2e.ts`: MARK IN, OUT and KEEP through real ffmpeg,
  NOTE on the made band, and SAVE CLIP's sheet (the MP4 downloaded and read by
  ffprobe, the phone's share sheet).
- `tests/browse-player-languages.e2e.ts` (its two-track world): a clip kept
  by the keys after the chosen EN's copy failed names JA, the track heard, at
  place 0 in its POST, and the clip ffmpeg cut has JA as its default.
- `tests/highlights-clips-db.spec.ts`, among the lane's cases: a downloaded
  file of JA, ES and ES, the heard track the default by its place (ES-2 at 2,
  ES at 1), by its language where no place comes, where the place's tag is
  another language's or the place is past the last track; and through the
  POST, the place reaching the clip, and -1, 1.5, `'2'` and `true` taken as
  none; and a streamed episode with `FFMPEG`, then `FFPROBE`, naming a binary
  that does not start: why `stream`, stopped at the in point, no part and no
  row, and the same range made once both are back. A downloaded episode whose
  last cue runs past its picture (the file 26 s, the picture 20 s), its MARK
  OUT at 30: `clip_out` the picture's end, the clip's picture the row's range
  within a frame, its cue stopped at the picture's end; and a second KEEP of
  that range the clip already kept, one row. The same file written to a pipe
  (no stream length, no DURATION tag): `clip_out` its last packet's end, read
  once for the job. A tagless file of 144,000 video packets: an ordinary KEEP
  made, one row, where a spread of the packets' ends threw. The 90 s file as
  mediabunny writes it: `clip_out` its picture's end, from one packet ask over
  its last minute; and where that ask reads nothing (an ffprobe that refuses
  it), the whole picture read after it.
- `tests/player.spec.ts`, `clipAudio`: the track heard over the one chosen,
  the choice and then the first track where none is heard, and a place only
  for a marked file's own list.
- `tests/highlights-domain.spec.ts`: every line and order the screens derive,
  the search's mark on a row (the quote or the note it was found in, through
  the fold), and the quotes' rules: the words of a chapter, the 32 each side,
  `reanchor` against a naive search over every pair in a finite domain, spans,
  joins, the word, the page's end, the bar's place.
- `tests/highlights-flow.e2e.ts`: MORE's row, the page, search, the open
  item, DELETE and UNDO, reveal, the series row, DELETE's line, the desktop's
  sidebar row and two panes, the row's absence at zero.
- `tests/highlights-frame.e2e.ts`: the desktop page's frame ("The frame").
- `tests/highlights-pages-db.spec.ts`: keeping a page through the reader's
  own endpoint, the copy's size and format, the same page twice and two asks
  at once, a fetch that fails, a late answer with a retry, another writer's
  row winning, BOTH in both directions, hidden, DELETE and MOVE after; and
  the strip's read of a chapter's kept pages (`GET ?entry=`): 400 for no
  entry, an empty one, 0, a negative one, a fraction or words, and a hidden
  series' rows left out with reveal off, beside a visible one's, and answered
  with reveal on.
- `tests/highlights-manga-flow.e2e.ts`: the cell and its states, the tick,
  the sheet with NOTE, DELETE and UNDO, H, a late answer, a failure and TRY
  AGAIN, offline, incognito, the page menu's row, the strip's page, a
  spread's choice and the gutter rule. Its own database and preview.
- `tests/highlights-manga-frame.e2e.ts`: the page's sheet and the spread's
  chooser, generated and hand-edited (its preamble says how).
- `tests/tv-highlights-manga.e2e.ts`: the TV's OK on the cell, the spread's
  choice by the pad, and MENU's row.
- `tests/highlights-quote-db.spec.ts`: keeping a quote, the repeat, folding,
  the UNDO window, re-anchoring and its events, what a body must be; a press's
  own repeat answered `made` (on the same place and brought back inside the
  window) and every other repeat not (another press's, none, a row with none,
  a fold, a covering row), its id kept and never answered, the route's 201 to
  it; and both ends together, the queue's real pass on the real routes: a
  repeat whose first answer was lost, taken back during it, sets its row
  aside (with the lock, as Node has it), and two tabs without the lock
  sending one queued quote at once, the second answer read after the other
  tab landed it, delete nothing (neither POST carries the id).
- `tests/highlights-novel-flow.e2e.ts`: the long press, handles, tap and
  swipe, a mouse's drag and H, HOLD TO TURN, the marker in both themes, the
  sheet, DELETE and UNDO, NOTE with a late answer, joining at every entry
  point, DETACHED, incognito, a crossing's kept copy, offline and its three
  ends, Japanese; a press whose POST made its row and lost its answer, deleted
  while the queue sends it again with the same id, which leaves no row; a
  waiting quote deleted as its send lands, which the
  chapter's re-read does not draw again and UNDO puts back; a waiting quote
  deleted, then the re-read a refusal makes: another device's row over its
  words stays undrawn, a press over them is drawn again once a join that took
  that press's row in is refused, and after UNDO another device's row over
  them is drawn in the waiting copy's place, one marker, its sheet waiting for
  nothing (the copy kept back by a 502 in the same pass); a waiting quote
  whose row the opened chapter's re-read brings, drawn once, as that row, and
  one kept back by its source under another device's row, which the chapter
  opens with as one marker, the row's, whose DELETE takes the quote off the
  device too (so does the one a refusal's re-read drew), and whose UNDO puts
  the row back as that one marker with the quote waiting once, its note kept; a
  press deleted
  while its POST is out, which the re-read answering before that POST does
  not draw again, and whose row then goes; a note saved
  on a waiting quote whose send lands while the save reaches the device,
  which goes to the row the re-read drew (its device opening held); and a
  join deleted while its POST is out over a quote another tab sends: refused
  or unreachable, that row is DELETEd too (and so is this tab's own send's
  when the join is unreachable), a quote the other tab is still sending is
  set aside by that tab, and a join refused but not deleted brings the quote
  back as its one row.
- `tests/highlights-novel-frame.e2e.ts`: the phone's selection and sheet, and
  the desktop's panel.
- `tests/tv-highlights-novel.e2e.ts`: a TV shows and makes none.
- `tests/highlights-queue.spec.ts` and `tests/highlights-queue-flow.e2e.ts`:
  the offline queue's rules (among them a join refused on a device that will
  not write what it covered, or the join refused: it waits on, carrying its
  covers, with nothing of them waiting twice; and a quote whose first POST
  lost its answer, taken back during the repeat, which carries the same id and
  is answered as made, so its row is DELETEd), and a page kept offline end to end, from the
  cell and from the page menu's row; an open `/highlights` shows a page
  another tab sent with no reload, and a chip tapped while a send lands
  still lands; a chapter come back to without a reload draws a page another
  tab kept meanwhile, keeps what this reader kept when its load is the
  device's copy, and keeps a press answered while its load was out; in the
  strip, the page menu on the next chapter's page says a page kept there
  before is kept, and one pressed there is kept, with OPEN, and a read of
  that chapter's list answered after its own load does not undo it, nor, after
  two crossings, a first read of it still out when a press there was answered;
  and a press there whose answer is still out as the strip crosses into its
  chapter is still kept once that chapter's load lands; and an
  open `/highlights` whose chip or step back was answered before a send's
  row was made shows the row once that navigation lands, and the same for a
  clip made while that chip or step back is on its way (the clips poll stood
  in for), which lands where it was going.
- `tests/highlights-preview.spec.ts`: the e2e files' preview refuses a port
  someone else serves.
- `tests/backup-db.spec.ts`: the copies' mirror, a tab's clip's subtitles with
  its copy, set aside with it, and kept with it on a night the source lost it.
- `tests/library-file-db.spec.ts`, `tests/library-open-db.spec.ts` and
  `tests/library-merge-db.spec.ts`: a tab's clip's subtitles through the library
  file, the open, REPLACE, a sweep, UNDO and a killed process.
- `tests/search-commands.spec.ts`: `/highlights`.

### The frame

`tests/highlights-frame.e2e.ts` pins the desktop page's measurements (the bar,
the 420px search, the chips, the list, the 560px open item, its swatches, the
44px disk line). Its assertions are generated from the design's mock and
checked in deliberately, then edited by hand: the generator writes `import …
from '@playwright/test'`, changed to `./fixtures` as every e2e file takes it,
and a preamble seeds a database of its own (the shared seed has no
highlights) and serves the build on its own port. Regenerating drops both. It
runs in the desktop project and skips itself in the others. The frame files
pin the sheets and the chooser, not the reader's cell.
