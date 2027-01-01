# Duplicate books

The same book downloaded twice (from two sites, or once on the tablet and
once on the phone) is found by its cover and settled by hand, one pair at a
time. Nothing is ever removed automatically.

(Chapters duplicated by several scanlators are another thing, settled on
their own: [`DUPLICATE-CHAPTERS.md`](DUPLICATE-CHAPTERS.md).)

## Finding

`findDuplicates`, `src/lib/server/dupes.ts`; the rules are pure, in
`src/lib/library/dupes.ts`.

1. **Covers**, two ways, and a pair found both ways is one pair:
   - **Hentoid's hash.** Hentoid stores a 64-bit perceptual hash of every
     book's cover (`entries.cover_phash`, from the import). Two books that have
     one are a candidate at **8 bits apart or fewer** (`COVER_BITS`).
   - **Our own**, of every book's first page, Hentoid's books included
     (`hashCovers`), so a book from Mihon or any other importer is compared
     with Hentoid's and with each other. A candidate at **10 bits or fewer**
     (`OWN_COVER_BITS`). It is never put in `cover_phash`: the two are
     different algorithms, and a distance between them means nothing. The first
     page is hashed, not the cover's thumbnail, so both books give the same
     crop of the same picture.

   A blank or single-colour cover (a hash of all, or all but one, zeros or
   ones, such as Hentoid's `8000000000000000`) is never compared: it "matches"
   every other blank. Two books of one series are never a pair. Books aren't
   compared each with every other: a hash is cut into one piece more than the
   bits allowed, and two that are close enough have a piece in common
   (`candidatePairs`).

2. **Pages.** For the books in a candidate pair every page is hashed: a
   difference hash of the page's 9×8 grey thumbnail (`imageHash`, with sharp),
   the one our covers have, kept in `page_hashes` (migration 22; page 0 is the
   cover's). The two books' pages are then lined up (`matchPages`, a
   longest common run where "equal" is 12 bits or fewer), so a page one copy
   lacks, or a credits page one site added, shows where it falls.
3. **Same book, or alike covers.** A pair counts only when at least half the
   shorter book's pages match (`sameBook`): two books can share a cover
   template or the artist's same drawing.

Measured on a real library: 4,069 books with a usable hash, 150 candidate
pairs, **98 the same book** (69 likely, 24 maybe, 5 in two languages). Page
distances split cleanly: the same page lands at 0–12 bits, a different one at
23 and up.

**Our covers' line, 10 bits, was first measured on made-up covers**: 300 drawn
ones, each made smaller, re-encoded as JPEG and WebP, brightened, scanned grey
and cropped.

| What the other copy is   | 8 bits or fewer | 10 or fewer | 12 or fewer |
| ------------------------ | --------------- | ----------- | ----------- |
| smaller, or a worse JPEG | 99–100%         | 100%        | 100%        |
| WebP                     | 89%             | 96%         | 99%         |
| cropped 2%               | 93%             | 98%         | 100%        |
| cropped 5%               | 35%             | 57%         | 76%         |
| another cover (44,850)   | none            | none        | 1 pair      |

On a real library of 6,942 books, the pairs already decided left out, that line
gives 780 pairs, and Hentoid's own hash 16 more, none of them the same book. Every pair's pages were lined up:
**671 are the same book**, 1,192 books in 565 groups, nearly all of two.

| Bits between the covers | Pairs | The same book |
| ----------------------- | ----- | ------------- |
| 0–3                     | 587   | 559 (95%)     |
| 4–7                     | 112   | 82 (73%)      |
| 8–10                    | 81    | 30 (37%)      |

Past it the pairs climb fast (84 at 11 bits, 164 at 12, 421 at 13).

A line too loose costs time and never a wrong pair: the pages still settle it
(`sameBook`).

**Our covers are hashed a thousand books a pass** (`COVERS_PER_PASS`), one at a
time, giving way to whatever else asks between two. The next pass goes on from
the last book tried, so one whose page won't draw takes no turn from the rest;
it is tried again when the pass comes round to it. The log says how many are
left (`dupes: 1,200 covers not hashed yet`, without the comma). **No book is
downloaded for a hash**: one read online or kept in cloud storage isn't hashed.
A file written over, or another in its place, loses its hashes at the import
that sees it (`import/write.ts`).

It runs after every import (`startScan`, so the sync timer's too) and by hand
with `yarn run dupes`. For a pair that counts, it also makes every page's
thumbnail (`readPageThumb`, kept on disk), so the review never waits on them;
the review itself fetches the next pair's covers and first pages while the
current pair is being decided, and draws each pair afresh, so the last pair's
images never linger under the next one's text. Pages already hashed aren't
hashed again, and **a page that would not read or draw is tried again the next
time**, once a scan: no hash is stored for it, because its file may be whole or
its folder allowed by then. (It was stored as an empty hash and never tried
again; an empty one still in `page_hashes` counts as none.) Lining them up again is cheap and follows any change in how pages
are matched. It logs counts, never titles.

### A book with no language

A pair is offered as a fold, never a delete, only when both books say their
language. One that says none reads as a copy, so before the pairs are looked
for, `fillLanguages` (`src/lib/server/gallery-language.ts`; the rule is pure, in
`src/lib/library/gallery-language.ts`) gives it the language of **another copy of
the same gallery**:

- the gallery's number is the same: from Hentoid's address, an extension's
  `/g/1002/`, or the `[1002]` ending a downloaded folder's name;
- the title agrees too (one holds the other, brackets aside) and the page count
  within two, because a folder doesn't name its site and two sites can use one
  number;
- the copies that match all say one language. Two that disagree settle nothing.

**Never from a book that only looks alike**: a translation has the same drawings.
A book no copy speaks for stays without a language, since a wrong one is worse
than none.

It is written as a `language:` tag, as Hentoid's books have, and noted in
`language_found` (migration 101) with the gallery's number. A book is filled
once, so a tag the reader takes off doesn't come back, and a language found this
way is never evidence for another book. The note goes in a library file with its
book ([`LIBRARY-FILE.md`](LIBRARY-FILE.md)), so both still hold in another library. A book in a series of books is left
alone: its tag is on the series too, where it would speak for the others.

#### Asking the site

For the books no copy speaks for, `yarn run languages` asks the gallery's own
page, through an installed extension, never by a request of its own:

```sh
yarn run languages --source <id>              # an engine source's id, its site's /g/<number>/ pages
yarn run languages --source <id> --limit 20   # a try first
```

- **By hand only**, on the workstation: one gallery at a time, 2.5 s apart, so
  1,900 books take about an hour and a half.
- **The same rule as a copy's**: the title agrees and the page count is within
  two, and the page names one language (`languageFromPage`). A folder's number may
  be another site's, so the number alone gives nothing.
- **Each answer is written as it comes**, with `how` `site`. A gallery that
  isn't there, or doesn't agree, is noted with an empty language, so it isn't
  asked again; another copy may still give it one later.
- **It stops at the first refusal or silence** and at a page it can't read, and
  leaves those books to ask again. The next run goes on from there.
- **Ten missing galleries in a row** may be the site changed, so one it answered
  before is asked again: when that one is there, the ten are gone and it goes on;
  when it isn't, it stops and notes none of them.

It logs counts, never titles. Run `yarn run dupes` after it: the pairs found
before are read again with the new languages either way.

### In the web edition

The same finder, in the tab, after a scan of **the folder the reader picked**
([`WEB-FOLDER.md`](WEB-FOLDER.md)); sharp is stood in for, and its hashes match
the ones made on a computer ([`WEB-EDITION.md`](WEB-EDITION.md), "The
stand-ins"). It decodes one page at a time on the worker that answers the
screens: for two books of 30 full-size pages it took 10 s in Chromium and 15 s
in Firefox, and a screen asked meanwhile answered as fast as before (median 30
and 77 ms, worst 179 and 391).

**KEEP has no trash there.** A tab and THIS PHONE have no trash folder
([`DELETING.md`](DELETING.md)): the other copy leaves the library, a file of
the reader's own (the picked folder's) stays where it is, and one downloaded
into the tab is erased. So the review says so: the other side's tag is
`LEAVES THE LIBRARY` where a computer says `TO TRASH`, the band after KEEP
reads `KEPT A · B LEAVES THE LIBRARY · YOUR OWN FILES STAY`, and a KEEP the
library's state refuses says `A BOOK CAN’T LEAVE THE LIBRARY · THE PAIR ISN’T
WHAT IT WAS` (`toTrash`, `keptOne` and `keepRefused` in `src/lib/web/words.ts`).
THIS PHONE runs the same code and is given the same words, though DUPLICATES
is not offered there yet ([`PARITY.md`](PARITY.md)).

**Cloud storage is left out** ([`WEB-CLOUD.md`](WEB-CLOUD.md)): its scan does not
look for duplicates, because hashing would download every page of both books.
A folder's scan hashes no cover of its books either, so it never compares them.

## The pair

For each pair (`reviewQueue`):

- **Kind.** Two languages (the books' `language:` tags differ) are two
  **editions** of one book: a **fold** is offered, never a delete. Otherwise
  it's a duplicate.
- **Confidence.** LIKELY SAME when the page counts agree (within two pages, or
  a tenth of the longer book if that is more), MAYBE otherwise (often a volume
  and the collection that holds it), SAME BOOK · ENGLISH AND JAPANESE for a
  fold.
- **The pick** (`pick`): which copy to keep, by the first rule that tells them
  apart, with its reason in words. Resolution counts for more than a page or
  two, but not for a much shorter book:
  1. **Complete over partial**, when the page counts are far apart (past the
     line between LIKELY and MAYBE): the one with the pages the other lacks
     ("MORE PAGES · A IS MISSING P 31–96");
  2. **Sharper**: larger pages, by a tenth or more (the median page's size),
     when the counts are close; a credits page one site added doesn't beat a
     sharper scan;
  3. **More pages**, a few, when the pages are as sharp;
  4. **What you chose**: the one read, rated, FAV'd, shelved or in a series;
  5. **Older**: downloaded first.

## The review

`/duplicates`. One pair at a time, closest first, with how far along the
review is ("12 OF 98").

- **The two copies** as two columns where both fit (landscape) and one above
  the other where they don't (portrait): the sides wrap (`flex: 1 1 560px`)
  rather than switching at a breakpoint.
- Each side: cover, title, and the fields SITE, LANGUAGE, PAGES, PAGE SIZE,
  ADDED (the reader's own day, as HISTORY's: `dayKey`), RATING, FAV, READ,
  SHELVES and SERIES. **What differs is marked** in the accent with a square;
  what matches is quiet. Covers are the books' own (`/api/entries/<id>/cover`).
- **The pick comes selected** (KEEP · PICK); a tap on the other side selects
  it instead (KEEP · YOURS), and the reason line says so. The kept side says
  what it will take over from the other.
- **02 — PAGES**: the pages lined up, a pair of the pages' own thumbnails per
  row. A page only one copy has is shown alone and says ONLY IN A or ONLY IN B,
  one wording for both sides: saying what the page is ("missing", "credits")
  would need knowing it.
- **Actions:** KEEP BOTH, GROUP AS A SERIES, SKIP, and KEEP A or B. GROUP AS A
  SERIES isn't offered when both books are already in series of books: they
  can't become one without taking one apart. A fold: KEEP APART, SKIP, FOLD
  INTO ONE BOOK, and its detail line names the two languages and says nothing
  is deleted.
- **A book folded already** and a new language: SAME BOOK · A THIRD LANGUAGE,
  with KEEP APART, SKIP and ADD AS A THIRD LANGUAGE.
- **Part of a bigger book**: two languages where the longer has many pages the
  shorter's don't match (fewer than 6 in 10 of the longer's pages match;
  `partOfBigger`). The shorter is one story in a collection, so nothing folds:
  KEEP APART or SKIP only. The line says where the story sits in the
  collection.
- **The page scrolls, and the actions stick to the bottom.** The layout's
  reveal banner (always there for these pairs) or incognito band sits above
  the review, so a screen of fixed height would push the actions off the
  bottom.
- **On a phone** (under 600px) the heading says DUPLICATES and the actions set
  in 12px; the switch is a width, not a device.

### Deciding

`POST /api/dupes`. A decision is recorded in `dupe_decisions` (migration 22)
and **waits**: it's carried out when the next one is made, on leaving the
review, or when the library next loads (`settleWaiting`). So **UNDO** only
forgets it; nothing is deleted and then brought back. SKIP isn't recorded: the
pair goes to the back of this visit's queue and comes up again next time.

The decision's band has a ✕ after its UNDO ([`BANDS.md`](BANDS.md)): it clears
the band, and the UNDO with it, and leaves the decision waiting as it was, so
leaving the review still carries it out.

Once decisions are carried out, the covers of every series they touched are
remade from the files, off the request. That covers a new series of books (its
first book's cover), a fold, and a KEEP's series. A decision that was refused
touches nothing, so it asks for no cover.

**A decision the state refuses is dropped.** The library answers with the pair
and its own reason, the review says so in a band, and the pair comes back to
the review undecided (into this visit's queue at its back, and into the next
load's, if the visit has ended), while the UNDO that named it goes, since its
decision is gone. The band's words are the fold's, `A BOOK CAN’T FOLD ·
SOMETHING SITS BESIDE IT`; a KEEP or a GROUP has its own, `A BOOK CAN’T GO TO
THE TRASH · THE PAIR ISN’T WHAT IT WAS` and `TWO BOOKS CAN’T JOIN · THE PAIR
ISN’T WHAT IT WAS`, since neither refuses because something sits beside a book.
Dropping it matters because `reviewQueue` hides every decided pair, applied or
not: a refused decision left waiting would hide its pair with no reason given,
could not be undone once the review's session ended, and would be tried again,
with a cover refresh, on every library load.

A decision's carry-over is one transaction, so a KEEP refused halfway leaves
no shelf row behind. The delete that follows is its own transaction, after the
carry-over has committed: its two refusal checks are made when it is called,
with no `await` between them and the carry-over, so a refused delete cannot
follow a committed one. What can fail there is the file move, which is not a
refusal (the decision stays waiting, under `failed`). Only a refusal the fold,
the grouping or the delete actually raises is treated as one.

**UNDO takes back only the decision its band shows** (doc/UNDO.md). The
decision's answer carries `at`, the moment `decide` wrote into its row, and
the band posts it back with the pair (`{ undo: pair, at }`); the list's band
posts the `at` its load's `waitingNow` read. A pair is decided again only once
its decision is gone (another tab's UNDO, a refusal that dropped it), and the
next decision writes the same pair with a new `at`: an UNDO naming the first
is refused with a 409, `LINKED OR DECIDED AGAIN SINCE · NOTHING UNDONE`, the
newer decision stays waiting, and the band keeps its UNDO, as the links
review's does. A post with no `at`, or with one that is not a whole number
(an older page's, a script's), names no decision, and is refused the same way
whenever a decision of the pair is on record, so it can never take back a
newer one; with none on record it answers that nothing was undone, as UNDO
twice does. Two decisions of one pair in the same millisecond are one to it.

UNDO after the decision was carried out says so (`THE DECISION WAS ALREADY
CARRIED OUT · NOTHING CHANGED`) and takes nothing back; OPEN → after a fold
opens the book unless the refusal or failure names that fold's own pair. An
UNDO that gets no answer says so in a band of its own and keeps its own band
and UNDO, so it can be pressed again before the review is left, which would
carry the decision out (as the links page does); a band with nothing to take
back, OPEN → alone, gives way to the failure.

**A decision that fails for any other reason stays waiting.** A bug, or the
disk refusing a file move, is not the library's state and nothing is gained by
dropping the decision: the row is neither dropped nor marked applied, it is
logged, and the answer names the pair under `failed`, which the review draws
as `THE WORKSTATION COULDN’T CARRY THAT OUT · IT STAYS WAITING`. One such
decision does not abort the ones behind it (they are still carried out and
their covers remade), and it can never take the library's own load down: the
load settles what waits and answers even if it throws. A KEEP whose trash move
fails is the case: the carry-over is committed and the loser stays. A library
load leaves such a one alone, so a disk that refuses is not asked again at every
load: TRY IT AGAIN or the next decision does it.

| Decision          | Carried out                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| KEEP              | The kept copy takes over the higher rating, FAV, read state or the further page, the other's shelves, and its whole place ("What KEEP hands over", below). Then the other is **deleted** as any delete is: files to the trash, a tombstone ([`DELETING.md`](DELETING.md)). A tab and THIS PHONE have no trash: there the other leaves the library, a file of the reader's own stays, and one downloaded into the tab is erased ("KEEP has no trash there", above). |
| KEEP BOTH         | Nothing. The pair is never offered again, even after a rescan.                                                                                                                                                                                                                                                                                                                                                                                                     |
| GROUP AS A SERIES | The two become a series of books through the library's grouping ([`BOOKS.md`](BOOKS.md)), named by their titles' shared start. A book already in a series brings the other into it.                                                                                                                                                                                                                                                                                |
| KEEP APART        | As KEEP BOTH, for a fold.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| FOLD              | The two become one book in two languages ([`EDITIONS.md`](EDITIONS.md)): the folded side, else A, is the base. The band offers OPEN →, which carries it out now and opens the book.                                                                                                                                                                                                                                                                                |

### Many at once

`/duplicates/many`: every LIKELY SAME book in one list, a row each, settled
together. REVIEW → opens it from 10 rows on, and the one-pair review below that;
each has a door to the other. Rules: `src/lib/library/dupes-many.ts` (pure);
the batch and its files: `src/lib/server/dupes-many.ts`.

**What is in it** (`fitsBatch`): KEEP pairs that are LIKELY SAME. Left for ONE AT A
TIME: MAYBE THE SAME (it may be part of a bigger book), a fold, a book folded
already, and two copies each in a series, where the reader says which series the
kept one ends in. Three copies or more of one book are one row.

**Two parts**, the least alike first in each, since that is where a wrong one is:

- **SAME LANGUAGE**: every copy says its language and they agree. Ticked.
- **LANGUAGE NOT KNOWN**: a copy doesn't say, and a translation has the same
  drawings. Nothing is ticked, and each row shows a page of both copies, large
  enough to read the words on (`thumb?size=large`, [`COVERS.md`](COVERS.md)). It
  starts a third of the way in, past covers and credits; OTHER PAGE steps through
  8 matched pages. After each ten rows, TICK THE 10 ticks those looked at (their
  pages were drawn) and not left out.

**A row**: the copy that stays first, then those that go, why, and what the kept one
takes over. A press anywhere on it ticks or leaves out. KEEP THE OTHER swaps two;
CHOOSE WHICH STAYS asks among three or more. COMPARE → opens the one-pair review on
that row alone (`?pair=&row=`), where the answer changes the row and nothing is
decided. On a phone these are behind CHANGE, on a TV behind a held OK. The choices
live in the tab (`src/lib/web/dupes-many.svelte.ts`): a reload starts over.

**SETTLE asks once**, with how many books, copies and bytes, what happens to the
files, and how many have a language not known. A batch is ordinary KEEP decisions
with one number (`dupe_decisions.batch`, migration 103), so what KEEP hands over and
what can refuse it are the review's own. The server checks the whole batch against
the pairs as they are (`batchRefusal`) and records all of it or none.

**One UNDO for the batch**, until the reader leaves for the library or decides again.
Going between the list and the one-pair review is not leaving. Both screens turn off
the links' preloading: resting on ← LIBRARY would run the library's load, which is
what ends the UNDO.

The UNDO names its batch by number **and** moment (`{ undoMany: batch, at }`;
`settleMany` writes one `at` into every row of the batch, and the waiting band
reads it). A number alone is not a batch: it is the highest in use plus one, so
after another tab's UNDO a SETTLE again is the same number. An UNDO whose batch
is gone and whose number holds a batch of another moment is refused with a 409,
`LINKED OR DECIDED AGAIN SINCE · NOTHING UNDONE`, and the newer batch waits; so
is one that posts no `at` while a batch waits under the number. One whose batch
is carried out, or whose files have begun to move, or that finds nothing (UNDO
twice) answers `{ undone: false }`, and the list says `ALREADY BEING CARRIED
OUT · NOTHING TAKEN BACK`.

**The files move as a job** (`moveInBackground`), one move at a time with any other
decision (`applyPending` is serialised). The library shows how far it is
(`DupesMove`, polling `GET /api/dupes`), and says the result once, until dismissed.
A copy the state refuses comes back to the review. One the disk refuses stays
waiting, and the list then shows both kinds by name with TRY IT AGAIN. A
restart in the middle loses only the count: what waits is carried out at the
next load.

On THIS PHONE there is no folder to compare yet ([`PARITY.md`](PARITY.md)), so
the list is empty there.

### What KEEP hands over

The copy that goes leaves its whole place to the one that stays, in one
transaction, before anything is deleted (`keepOne`, `handRecords`, `handWork`):

- **Its place in a series of books**, when the kept copy is in none: it moves in
  at the same number, with its own title, rating and tags (`moveBook`). **Two
  copies each in a series**: a book is in one at most, so the review asks, B STAYS
  IN [COMETS · 02] [SPACE · 05], with the kept copy's own series chosen first.
  The series not chosen loses the book (`dupe_decisions.moves`).
- **Its place in a Work** ([`WORKS.md`](WORKS.md)), when the kept copy is in none.
  A kept single that moves into a series leaves that series its own place. One
  hidden and one visible refuse, as in a series of books.
- **Its reading history**, so the time read still counts, and **its highlights**,
  which open the kept copy from now on. Both keep the page they were made at,
  which can be a page off where the two copies differ.
- **Its tags and people**, added to the kept copy's, but not `language:` and
  `source:`: they say what a file is.
- **A series' cover chosen from it**, as the matched page of the kept copy.
- **How far it was read**, when that is further, also as the matched page, since
  that is where reading goes on.

### Deleting a copy by hand

DELETE on the series screen, on a book's sheet and on the reader's end page says
ANOTHER COPY IS HERE when the book is in a pair the review holds
(`otherCopies`), with a switch, IT TAKES THIS ONE'S PLACE: on for LIKELY SAME, off
for MAYBE THE SAME. With it on, the delete is a KEEP of the other copy, carried
out at once (`deleteForCopy`), since the confirmation did the asking. A refusal is
said in the sheet and nothing is deleted.

- An edition in another language is no copy, and is never offered.
- Two copies each in a series: REVIEW → instead of the switch.
- Deleting a whole series offers it only when the book is all the series holds.
- The library's selection, which deletes many at once, doesn't ask.

## The ways in

Only while there are pairs the viewer can see. **Hidden means hidden**: with
reveal off, a pair with a hidden book isn't in any list or count.

- **A band in the library**, "03 POSSIBLE DUPLICATES · SAME COVER, DOWNLOADED
  TWICE · REVIEW →" (the `action` Banner). From 10 rows on it opens the list
  ("Many at once").
- **A band on the series screen** of a book with a twin, the treatment
  MIGHT BE ONE SERIES has: "SAME BOOK AS … · LIKELY · 24 OF 24 PAGES MATCH"
  with **KEEP BOTH** and **REVIEW →**, which opens the review on that pair
  (`?pair=`).
- **FOLD AS LANGUAGES** in the library's selection brings in pairs the covers
  didn't find ([`EDITIONS.md`](EDITIONS.md), "The screens").

## Limits

- **A copy cropped harder than a few percent can be missed**, as can one whose
  first page is another (a credits page put before the cover).
- **A large library is compared over several imports**, a thousand covers each.
  `yarn run dupes` hashes them all in one go.
- **A manga series in two languages** is the same idea one level up, and is
  not handled.

## Tests

- `tests/dupes-domain.spec.ts`: distances, blank covers, candidate pairs (the
  same ones comparing each with every other finds),
  pages lined up, the rules of the pick, fold and confidence, carry-over, same
  book or alike covers.
- `tests/gallery-language.spec.ts` and `tests/gallery-language-db.spec.ts` (the site is a stand-in): the
  gallery's number in each shape, what must agree, and that a pair turns into a
  fold, a tag taken off stays off, and a series of books is left alone.
- `tests/keep-place-db.spec.ts`: all that KEEP hands over, a refusal that changes
  nothing, the choice between two series, and DELETE leaving the place to the
  other copy. `tests/keep-choose-flow.e2e.ts`: both on the screens.
- `tests/dupes-script-db.spec.ts`: `yarn run dupes`, run as its own process over
  more covers than an import's pass, leaves none unhashed.
- `tests/dupes-db.spec.ts`: hidden pairs hidden, finding again from the
  hashes, a decision waiting for UNDO, KEEP BOTH remembered, KEEP's carry-over
  and delete; and our own covers: paired with Hentoid's books, covers alike over
  different pages, an answered pair staying answered, the passes, cloud storage
  left out, a file written over. `tests/dupes-group-db.spec.ts`: GROUP AS A SERIES.
  `tests/duplicates-db.spec.ts`: the scanlator collapse, and a fold the state
  refuses (answered under `refused`, dropped, and not tried again).
- `tests/folder-import-db.spec.ts` ("duplicate books in a picked folder"): found
  after a picked folder's scan, and a page that would not draw hashed at the next.
- `web/tests/duplicates.e2e.ts`: in Chromium and Firefox, the same book twice in
  a picked folder, resized and re-encoded, found with reveal on and not said with
  it off; and the hashes each browser makes of PNG, JPEG, WebP and a turned JPEG,
  against sharp's.
- `tests/duplicates-flow.e2e.ts`: on the seed's hidden twins (Rakugaki
  Collection Vol. 3 and its [Digital] copy): no band with reveal off, the pick
  and its reason, choosing the other side, KEEP and UNDO, the series band,
  side by side in landscape and stacked in portrait, KEEP BOTH ending the band.
  Its last block runs a world of its own for a fold the state refuses: the
  third language a book already has, the band that says so, the pair back in
  the review on the next load, and OPEN → landing on the refusal.
- `tests/dupes-many-domain.spec.ts` and `tests/dupes-many-db.spec.ts`: what a batch
  may hold, rows of three, pages to look at, a batch recorded whole or not at all,
  its UNDO, and a move that fails halfway. `tests/dupes-many.e2e.ts`: the list on
  a desktop, a tablet, a phone and a TV, with real files that really move.
