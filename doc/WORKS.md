# Works and merged seasons

Two ways to make several series read as one run: a **Work** groups series so
finishing one leads into the next, and **merged seasons** turn an anime's
seasons into one series, so a show is one tile.

**Status.** Part A of the design's calls (merged seasons: ONE SHOW, ADD TO A
SHOW, SEASONS · EDIT and UNGROUP, the merged show's screen and MIGHT BE
SEASON N) is done.

## Two ways of grouping

- **A Work** is a level above series that merges nothing: a name, an order
  the user sets, and up to one Work per series. Each series keeps its own
  source, FOLLOW, link, folder, rating and FAV. Its point is continuity:
  finishing one series offers the next. Besides GROUP, the series screen
  offers it: OTHER FORMS' `GROUP AS A WORK`, on an IN LIBRARY row
  ([`SERIES.md`](SERIES.md), "OTHER FORMS"), opens the same sheet with both
  series picked, this one first.
- **Merged seasons** turn several anime series, one per season as
  KickAssAnime lists them, into one series whose episodes carry
  `entries.season`. Unlike a Work, this merges.

## The one rule

**Browsing shows the run; finding shows the series.** The grid, shelves,
CONTINUE, NEW and collections show a Work as one tile and one CONTINUE row;
search, tag filters and a person's page show the matching series as their own
tiles, each with `PART 2 · <WORK>` in its foot. Hidden stays SQL's job
(`src/lib/server/library.ts`): a Work is hidden or shown whole, and grouping
refuses to mix hidden and visible series. A Work whose parts diverged after
grouping (one hidden on its own, which no write makes, but a library from an
older version can hold) refuses every add, from every member, until HIDE
settles it (`HIDE ALL n`, or `TAKE OUT` then hide). With reveal on, such a
Work is one tile wearing HIDDEN when any of its parts is hidden: the mark is
the Work's, never the face's, so it does not depend on which part the tile
happens to show.

## A Work's rating and FAV

A Work has a rating and a FAV derived from its parts:

- **Rating.** A Work's rating is the **average of its parts' ratings**, among
  the parts that are rated (0 is unrated, `doc/RATINGS.md`). It is shown on
  the Work screen and in the tile's sheet, rounded as `ratingText` rounds.
- It can be **set** only while the parts agree: every part unrated, or every
  part the same rating. Setting it then writes that rating to **every part**,
  through each series' own rating path, so a linked part sends it to its
  tracker as its own row would. While the parts differ, the Work's rating is
  shown and not settable, so one tap never overwrites ratings given apart.
- **FAV** follows the same rule: settable while every part agrees (all FAV or
  none), and setting it sets every part. Mixed parts show the Work as not FAV
  and the control says how many are. FAV never goes to a tracker either way;
  only ratings do. The FAV shelf shows the Work tile when any part is a
  favourite.

The tile's foot shows part segments, not rating bars: the average is on the
Work screen and in the tile's sheet, not in the foot.

**With nobody answering**, the Work screen's RATING and FAV wait on the device
under the Work's own keys, `work-rating:<work>` and `work-fav:<work>`
([`OFFLINE.md`](OFFLINE.md), "Saves on it"): the item is the Work's request,
posted to `/work/<id>?/rate` or `?/favourite` with the moment of making
(`made`) the screen read, not one item per part. The value is drawn dashed,
the rating label WAITING TO SEND, after a reload too. Sent, the workstation
checks the agreement again, so the item ends one of three ways:

- the parts still agree and the Work is the same one: every part takes it;
- **a part's own rating or FAV waited too**, put earlier, from that part's
  series screen, the library or a reader: the outbox sends oldest first, so
  the part's goes before and the parts no longer agree, and the Work's is
  refused (`WorkError`, a 400) and told once, the part's value kept;
- the Work was ended or made again under its id since (`made` no longer
  matches, `StaleWorkError`): refused as stale and told once.

**Offline**, the Work screen opens from the copy the service worker kept of
it, as any screen does ([`OFFLINE.md`](OFFLINE.md), "What is kept"), and its
RATING and FAV wait there the same way, sent once the device is back online
(highlights-queue-flow's 'the Work screen opens offline from its kept copy,
and a RATING made there waits and is sent once the device is back online').
The copy is kept when the screen is opened online with the worker in charge,
so a Work never opened that way answers offline with the worker's plain
`offline` (a 503), not the screen.

A page that cannot see every part (one hidden, reveal off) has its cells off,
as before, and nothing waits from it; reveal and incognito never queue.

## Per-season sources

Each merged season keeps its own source entry, folder and AniList / MAL link,
which is that season's line on LISTS. The links are the per-season links
(`series_season_links`, [`LINKS.md`](LINKS.md)); the source and folder sit
beside them, and FOLLOW, refresh, downloads, MOVE and the AniSkip lookup
resolve a season's own source and link. One table of season facts, never two
link tables.

`series_season_facts (series_id, season, origin_key, folder, source_title)`
(migration 75) is keyed by series and season and holds **no link column**:
AniList and MAL stay in `series_season_links`. That table cannot carry the
facts: its key has a `part`, so a two-part season would keep one source on
two rows, and its `via` is `NOT NULL` with a `CHECK` over how a link was made,
so a season with a source and no link could not be a row at all. Facts beside
links is what keeps it to one table of links.

`src/lib/server/season-facts.ts` is the one answer to "where does this entry
come from", and every reader asks it. **A season with no row answers
`series.origin_key`**, as does a row whose key is NULL, so a series with no
rows (every series that was never merged) reads as a plain series. An entry
with a NULL season reads season 0's row (a flat list, the per-season links'
own rule). Two seasons of one series may share a key; two series may not hold
one (`heldByOther`, which MOVE and the writer ask). The merge, below, is what
writes the rows. Two readers that are easy to miss: the player
(`src/routes/read/[entry]/+page.server.ts`) names the episode's own season's
source (`entryOrigin`) for its opener and its NEEDS A CHECK line, while a
browsing record's preview stays the series' own key; and a delete buries
every season's key with the series' (doc/DELETING.md §3).
BROWSE's per-source counts (`sourceUse`, kept a minute) count a show once at
each source its seasons come from, so every season move (a merge, ADD TO A
SHOW, SEASONS · EDIT's ✕, their UNDOs and UNGROUP) has them asked again at
once (`forgetSourceUse`, `seasonsMoved` in `books.ts`).

## Grouping seasons into one show

The GROUP sheet's AS row has `ONE SHOW · SEASONS OF ONE SERIES` beside
`A WORK`, and it is the default answer when every selected series is video
(`isSeasonSet`, `src/lib/library/books.ts`; the library's and `/search`'s
selection bars prepend it to `groupAnswers`, which stays the books' rule).
`A WORK` stays for any selection. The rest of the sheet is the Work's shape:

- `INTO`: `NEW SERIES` / `ADD TO A SHOW · N`, N being the merged shows the
  selection could join (below, "Adding a season to a show"). `NEW SERIES`
  needs two seasons: one selected season can only be added.
- `NAME`: **the shortest title, with its trailing season marker taken off** —
  _Season 2_, _2nd Season_, _S2_, _Part 2_, _II_, and a numeral after a
  Season or Part word (_Season III_, _Part II_), with a Part after a Season
  taken as one marker (_Season 3 Part 2_). A bare numeral is a marker only as
  _II_: _Final Fantasy VII_ keeps its name. `defaultShowName`
  (`src/lib/library/season-name.ts`) is the rule, pure and tested by
  `tests/season-name.spec.ts`; migration 55's inlined SQL stays as it is,
  because a migration says the same thing in ten years. The label says which
  suffix the set is without: `WITHOUT “SEASON 2”`.
- `SEASONS · N` / `THE ORDER IS THE NUMBERING`, ordered `BY DATE ADDED`,
  `BY TITLE` or `BY HAND`, with `S1`, `S2`, … in the 52px number cell, a 34px
  cover, the season's title and its meta line. **The order is the numbering.**
- A season's row says `<SOURCE> · 12 EP. · 2026 · 6 WATCHED · 3 HERE`, read
  through `POST /series/facts` (`src/lib/server/season-facts.ts`): the
  library's load answers its own first page, each page after it is read as it
  arrives, and a by-id selection asks for the ids it holds. GROUP's sheet
  takes its rows once, on open, so SHOW and GROUP wait for those reads,
  bounded at 3 s (a by-id selection's read, up to 10,000 ids a chunk, at the
  library read's own 30 s, `LIBRARY_READ_WAIT_MS`), before the sheet reads
  the selection: a season past the
  first page draws its own line rather than the library's `ANIME · …
WATCHED`, and a read that fails or never answers still opens the sheet, with
  the line the row has. A person's or a tag's page draws the same
  line (`pickedOfItem`): its `TagItem` carries `readCount` beside the READ flag,
  and its load answers the facts of every series on it.
- `MERGE · N SEASONS INTO ONE SERIES`, with `UNDO AFTER` beside it.

### The merge

`mergeSeasons` (`src/lib/server/books.ts`, beside `groupIntoSeries`) does the
whole of it in one transaction, the first season's series row becoming the
show:

- **Every episode moves to the first season's series**, with its watched
  state, its position in the new run and its reading-log rows. `entries.season`
  becomes the season's number in the sheet's order; `episode_number` stays the
  source's, so a two-season show has two `EP. 1`s. `resequenceAnime` puts the
  positions in season order.
- **A moved episode's `entries.file` is named again from the show's folder**,
  as `nameFilesFrom` does, because the column is relative to `series.path`:
  without it seasons 2 and 3 would play season 1's file of the same name. An
  empty path at either end means "no file" (`episodeFile`'s own rule), so the
  file becomes `''` rather than a path under somebody else's folder. A
  take-one-out names its episodes back from the season's folder, and the
  journal restores the original.
- **Each season's source, folder and title go into `series_season_facts`**,
  one row a season, with a copy of the cover it wore (migration 98's
  `cover_file`; [`LIBRARY.md`](LIBRARY.md), "Grouped series"); its link (and `season_link_searches`, `season_link_*`,
  `season_tracker_*`) moves into the season rows with the same new season
  number. A legacy `series_links` row is the season's link when it has no
  season row.
- The show takes **the highest rating, FAV if any had it, every tag and
  shelf, S1's cover and the typed name**.
- A season's own **Work membership moves with it**: the show joins the Work
  the seasons were in. A Work left holding only the show ends, as any Work of
  one does (`series_deleted_ends_work`); UNDO brings the same Work back.
- **FOLLOW follows the last season** (`followOrigin`), and what that source
  lists lands in that season's number. The show takes the **last season's**
  `followed_at`: a last season nobody follows leaves the show unfollowed, and
  an earlier season's follow does not follow it.

It refuses an id no live library series holds: a merge's placeholder
(`reserve_at`) or a browsing record (`in_library = 0`), 'a season no longer
exists', by the test ADD TO A SHOW's `newcomerRefusal` asks (`isLiveSeries`).
No screen lists either. Only a hand-made `/?/group` can name a placeholder,
since UNGROUP's UNDO (`?/regroupSeasons`) asks `visibleSeries`, which refuses
one; a browsing record could also come through a hand-made `?/regroupSeasons`,
since `visibleSeries` finds a record on purpose. It refuses a selection that
is not all video (the registry's `medium`, never a kind's name), mixed
hidden and visible roots (`alike`), a mix of hidden and visible series in
effect (`isHiddenSeries`, `HIDDEN_SQL`: a series' own flag, or a hidden root
it is not public in; as ADD TO A SHOW's `appendRefusal` does, so a hidden
and a visible series in one root are refused too, from any door: the library's
`/?/group`, a stale one, or UNGROUP's UNDO after one split series was hidden
or shown), a series already part of a merged show, a selection touching **two Works**, and a series that
already holds more than one season of its own (its link and source would not
have one season number to take). The sheet offers ONE SHOW only for what the
merge would accept: two or more video series, all hidden or all visible, in
at most one Work (`isSeasonSet` reads `Picked`'s `hidden` and `work`), and none
of them already a merged show (`Picked.merged`, which the show facts carry:
the library's, a person page's and the search's `groupFacts`, and `/series/facts` for the pages
after the first and SELECT ALL's by-id read, all through
`showFactsWithMerged`). Where no show facts were read (a read that
failed) the page does not know, and MERGE's refusal says it. A
series that holds more than one season of its own is the one refusal the page
never knows before it posts. `?/group` posts `answer=show`, lands on the show's screen
with `?created=N&merge=1`, and that band's UNDO is **UNGROUP**. The band draws
only while the journal exists, and its form carries `show=1` so a second
press, or a tab left on the URL, is a no-op redirect rather than the books'
take-out (which would break the anime into doujin singles).

### UNGROUP, and taking a season out

**A merge's undo restores the merge's own picture exactly.** `season_merges`
(migration 77) keeps, as JSON, every series the merge touched and every row of
every table that names one — walked from `sqlite_master` and `PRAGMA
foreign_key_list`, plus any table with a `series_id` column and no foreign key
(`highlights`, measured: the only one) — plus each entry's own series, season,
position and file. UNGROUP restores each series **under its own id**, with its
own rating, FAV, tags, shelves, Work, links, folder and tracking state, and
deletes the journal. That is why it needs its own table: `series_season_facts`
and `series_season_links` know a season's source and link, but neither holds
an original series id, a rating or a FAV, and an id that changes breaks every
outside reference. `tests/seasons-merge-db.spec.ts` dumps every table before
the merge and after the undo and asserts deep equality over three seasons,
watched, partly watched and streaming.

**A hide made while merged is the show's, and survives the undo.** HIDE and
UNHIDE write the show's `hidden` and `public` (`library.setHidden`), while the
journal holds each season's own from merge time. The merged seasons share
hidden-ness **in effect** (`HIDDEN_SQL`: their own flag, or a hidden root they
are not public in), not the flag: the merge refuses a mix of hidden and
visible in effect (`mergeSeasons`' `isHiddenSeries` check, as ADD TO A SHOW's
`appendRefusal`), and nothing finer, so in a hidden root a season hidden by HIDE (`hidden = 1`) and one
hidden only by its root (`hidden = 0, public = 0`) merge together, and once the
show passes to a season whose flag differs, the show's flag changes with nobody
pressing anything. Privacy must not be undone by putting a show back together,
so the undo compares the show's live **effective** hidden-ness
(`isHiddenSeries`, read before anything is restored) with the effective
hidden-ness it had at merge time (`hiddenInEffect` on the journal, 1 or 0,
written by the merge and never by a take-out that hands the show on: a season
that joined later and now holds the show has its own snapshot, no picture of
the merge). Only when the two differ was a HIDE or UNHIDE made while merged,
and then **every season** gets the show's own live flag with `setHidden`'s own
rule: hiding takes back `public`, unhiding clears the flag and in a hidden root
makes the series public. When they agree, every season comes back as its
snapshot. A journal written before the field (every merge before it was kept)
has none; `readJournal` fills it once from the first merged season's snapshot
(`hidden`, `public`) with its root's `hidden` as it is now, which no screen
changes once a root is made. A season taken out takes the show's live hide
state too, by the same comparison. **Rating, FAV, FOLLOW and a RENAME made while
merged are the show's** and are not carried: the undo puts each season's own
back from the journal, exactly as the merge found them.

**The journal is a picture of merge time, and the show goes on being used.**
So an undo also carries what was written while merged to the series that now
holds it, instead of deleting and reinserting the journal's stale copy:

- a `reading_events`, `download_queue` or `episode_failures` row follows its
  entry's series, and a log row with no entry stays with the show;
- a `season_tracker_state` or `season_tracker_sends` row follows its sheet
  season to that season's series, under that season's own number;
- a `tracker_state` row, and every other row the show itself wrote, stays with
  the show;
- a highlight made since follows its episode; a highlight the merge orphaned
  is restored exactly, even though the app's own `highlights_entry_numbered`
  trigger would rejoin it when its episode comes back by number;
- an episode FOLLOW added while merged goes to the series of its season,
  under that season's own numbering, and the receiving series is resequenced.

The tables the merge writes itself — `series_season_facts`,
`series_season_links`, the `season_link_*` rows, the united tags, shelves and
Work — are the journal's and are not carried.

**An absorbed id is held open while the journal lives.** SQLite hands the next
row the largest id plus one, so after a merge the next series or Work added
would take a deleted season's id and the undo could no longer put it back. The
merge leaves a placeholder row in `series` (and `works` when the merge ended
one) with `reserve_at` set, and `season_reservations` binds it to the journal;
the placeholder is `in_library = 0`, hidden, keyless and pruned, so no listing
sees it, and a trigger takes it away when the merge is undone or the show is
deleted. `tests/migrations-db.spec.ts` proves the cascade; the merge spec adds
a series and a Work between merge and undo and watches both come back.

**A placeholder series' id is no series, with reveal on as off.**
`/series/<id>` answers it 404, and so does every form posted to it and every
other route that takes a series by id (the route guard, `seenSeriesOr404` in
`src/lib/server/seen.ts`, asks `reserve_at` before anything else; LIBRARY.md,
"Hidden means hidden"), the same 404 as an id nothing holds. Not a redirect to the show: the show may be
hidden, and a redirect would have to check it is visible under the current
reveal first, or `/series/<absorbed id>` becomes a way to learn a hidden
show's id. Before this the page's 404 rested on the browsing-record branch
(`in_library = 0` with no preview), and a form posted with reveal on wrote
onto the placeholder. GROUP AS ONE SHOW refuses it as a season too, as ADD
TO A SHOW does, so no id is held by two merges and no placeholder becomes a
show. `tests/seasons-merge-db.spec.ts` calls the route's
`load` and `?/hide` with reveal on; `tests/seasons-group-flow.e2e.ts` opens
and posts to both absorbed ids after its merge.

**A placeholder Work can hold a live series, and is still no Work.** Taking a
season other than the first out while merged puts that season's own
`work_series` row back, onto the Work the merge ended when there was one, so
the placeholder holds a member the user can see. It stays the Work the merge
ended until UNGROUP: every reader that names a Work to the user joins `works`
with `reserve_at IS NULL` (`workOfSeries`, behind the series screen's WORK row
and its actions, `workFeetFor`, `worksOnTagPage`, `workOfferFor`,
`workChoices`, and `addableSeries`' "in" line), so the season reads as in no
Work rather than "part 1 of 1", and `mustBeWork` refuses a form that names a
placeholder as stale. What still sees the row is what must: `workOfferFor`
offers such a season nothing, and an add or a group that takes it into
another Work moves it out of the placeholder as from any Work, and its UNDO
puts it back there (`putBack` finds the placeholder by `isSameWork`), so
UNGROUP still brings the Work back with it. The one difference is `endIfOne`:
it never ends a placeholder, which the merge ended already. Ending it again
took the id from the journal, told the user a Work they could not see had
ended, and the add's UNDO then made it again as a visible Work of one.
`tests/seasons-merge-db.spec.ts` ("a taken-out season and the journal") holds
each of those to it.

**A Work that was live at the merge is the journal's only while its id is its
own.** The merge writes no reservation for a Work that keeps two members
through it, so the user can still end that Work while the show is merged. If
it is gone and no one took its id, the undo puts it back under that id with its
members; if a new Work has taken the id, **the undo decides by the moment of
making (`works.created_at`) alone and leaves the newcomer alone**, because the
id is not the Work. A rename while merged is an ordinary action and the name
is no part of that identity: the Work comes back under the name it was given,
with the membership the journal holds (below, for the members grouped
elsewhere since). The journal's Work is lost for good only when a stranger
holds its id, and its membership is then not put back on the stranger; the
seasons themselves still come back. That comparison is `isSameWork`'s
(`src/lib/server/work-identity.ts`), the one check of a Work's identity that
`works.ts`' `mustBeWork` and UNDO and `books.ts`' `restoreWorkRow` all ask, and
`tests/seasons-merge-db.spec.ts` proves it through `works.ungroup` plus
`createWork` and through a `works.takeOut` that leaves the Work short of
members.

**The journal holds a Work's whole membership, not only the seasons'.** A
member outside the merge has no season snapshot, so the merge records every
`work_series` row and its position. A reorder, or a take-out of the show while
merged, therefore cannot lose that member's place: the undo puts the journal's
rows back, at the journal's positions. **A series grouped since stays where
it was grouped.** A `work_series` row goes back only where the series is in no
Work now, or still in the Work the journal names (then the journal's position
wins). The undo never takes a series out of another live Work (the merged show
itself included, when a Work was grouped around the show while it was merged),
and it never ends a Work as a side effect of putting rows back. A Work ended
while merged comes back only with two of its members or more, since a Work of
one cannot exist; if they have been taken elsewhere, it stays ended. A HIDE or
UNHIDE made while merged covers the Work's members that are still its own,
because a Work is hidden whole; a series grouped elsewhere is not one. A
season taken out of the show is dropped from the journal's membership too, so
the show's later undo does not reach the series since made of it.
`tests/seasons-merge-db.spec.ts` proves each of these through
`works.createWork`, `addSeries`, `takeOut`, `reorder` and `rename`.

The series screen's FILE row offers **UNGROUP** only while the journal exists,
so an ordinary anime that already holds several seasons (migration 55) never
draws it. The series screen's UNGROUP catches a `GroupingError` and shows its
message in the refusal band, so a restore that cannot put a series back says
so rather than answering 500.

`takeOutSeason(seriesId, season)` is the take-one-out server function,
SEASONS · EDIT's ✕ (below): a season becomes a series of its own again
with its source, link, files and watched state, and the show keeps the rest,
renumbered. Taking the **first** season out hands the show to the next
season's row, under the name and cover it was merged with, and puts the first
back as the series it was. The next season's row takes the show's cover
address and chosen picture but not its `cover_key`, since the file under its
id is still its own picture: the next pass that may ask the site makes the
show's ([`COVERS.md`](COVERS.md), "What keeps a choice"). The show's folder
is the first remaining season's that has one, so a streaming season beside it
does not erase the later files. A season
with no folder that holds a file takes the season's live folder where the file
lies under it (the downloader's `<library>/Anime/<Title>/Season 02/…`, named
`Season 02/…` from `Anime/<Title>`), else the file's own directory, and its
`anime_series` row names that folder: the show's own facts row for the season
is deleted before the season's files are named, so the folder is free for it
(`adoptFolder` refuses a folder another series' row holds). The
show's Work membership is the journal's here too: the next season keeps the
place it had, the taken-out first season keeps its own like any taken-out
season, and the take-out never fails on the Work it was in. **A Work made
around the show while merged follows the show**, as the show's shelves do: the
row that held the first season moves to the season that now holds the show, at
the same place, and the first season is left in no Work. A Work the journal
restores is the merge's own and is not moved, and a Work the show was added
to follows it the same way, since it is the Work that holds the show. Only one
Work can hold the show, so if the new show were already in another Work the
two are left as they are; the paths that make a Work refuse a merged season
outright (it is out of the library while merged), so that refusal is
reachable only through an id a stranger may hold.

### Adding a season to a show

**ADD TO A SHOW · N** is ONE SHOW's second INTO answer. Its design survives
only as the summary in commit `5ed307b2` (the handoff went to the design
repository with the public cut), and is built from it:

- **N counts the merged shows the selection could join, and lists nothing
  else.** `showsToJoin` (`books.ts`), asked by the sheet as
  `POST /series/<id>/shows` (the selection's first series in the path, the
  rest in the body), when ONE SHOW is offered: every selected series must be
  a newcomer the show can take (video, no show of its own, one season of its
  own), as hidden as the show (`HIDDEN_SQL`, beside the merge's `alike`
  roots), and in no Work but the one this show's merge holds for its undo. A
  selection any of whose series cannot join answers 0. With reveal off no
  hidden show is listed; since a newcomer joins only a show as hidden as
  itself, a hidden id asked with reveal off learns nothing.
- **The pick is a radio list, the closest title first, then the show watched
  most recently** (`rankShows`, `season-name.ts`: the most words a newcomer's
  name without its season marker shares, from the start, with the show's
  name or any of its seasons' titles), and it **folds to the picked row with
  CHANGE**.
- **The show's rows keep their numbers, with no ↑ ↓, and the newcomers go
  last**, numbered on from the show; they keep ↑ ↓ among themselves.
- **The foot names the show in full**: `ADD · 2 SEASONS TO <SHOW>`, posted
  to `/series/<show>?/addToShow` from the library, `/search` and the series
  screen alike, so no page needs an action of its own.
- **Shelves and tags join; rating and FAV stay the show's**, as do its name
  and cover. FOLLOW asks the new last season's source (`followOrigin`), as
  the merge's does; **the show keeps its FOLLOW**, and a show nobody followed
  takes the newcomers' (the last one's).

`appendSeasons` moves each newcomer exactly as the merge moves a season
(`absorbSeasons` is the one body for both): its episodes become the show's
next season numbers, `episode_number` the source's; its source, folder,
title, link and tracking rows go into the show's per-season rows; its log,
queue and failures follow; its series row goes, its id held by a placeholder.
Its snapshot joins the merge's journal, so **UNGROUP walks every append and
the merge back**, each series under its own id. The journal's `appends`
remembers what each append changed on the show itself (the tags and shelves
it gained, FOLLOW, a folder a show with none took), so **its UNDO
(`undoAppend`) takes out only what came in**: its seasons, the last first, as
the take-out does, then those changes, each only where nothing has changed it
since, and the journal's own picture of the seasons' highlights, as UNGROUP's.
A season taken out by hand since is not taken twice; an UNDO that would leave
a show of one refuses and says UNGROUP. A hide made while merged is compared,
season by season, with the show as it was when that season joined it
(`joinedHidden`: the append record's `hiddenInEffect`, the show's effective
hidden-ness at that moment, the same kind of value as the merge's), so an
UNHIDE made after a hidden season was added reaches that season too.

The append lands on the show with `?created=N&append=<moment>`, whose band,
`ADDED · 2 SEASONS · S3, S4`, draws only while the show still holds that
append; its UNDO posts `?/undoAppend`.

**✕ on a season that was in a Work, and its UNDO.** SEASONS · EDIT's ✕
(`takeOutSeason`) gives the season taken out its Work back, as it was before
the merge: the Work the merge held for its undo, or one the merge left live
because it also held the show and a member outside the show. The band's UNDO
(`putSeasonBack`) is an append of that one season, and an append takes no
series that is in a Work, with two exceptions it shares: the Work this show's
merge holds, and, for a take-out's UNDO only, a Work the show's journal names
that is still that Work (`isSameWork`: its id and the moment it was made). The
season's snapshot then carries its membership, the absorb's delete takes it
out of the Work again, leaving the Work as the merge had it, and UNGROUP gives
it back in its place with every other season's. A Work ended since and made
again around the season is another Work: the UNDO refuses, saying the season
is in a Work, and nothing changes. ADD TO A SHOW keeps the stricter rule: a
newcomer in a live Work is taken out of it first, since nothing in the
journal says where it would go back.

### A season added later

**MIGHT BE SEASON N OF <SHOW>** is MIGHT CONTINUE's band, for a show: on a
newcomer's screen, under ADDED TO THE LIBRARY and under CONTINUE, it reads
`MIGHT BE SEASON 3 OF <SHOW>` over `SAME SOURCE · THE SAME TITLE WITH
“SEASON 3” · THAT SHOW HAS 2 SEASONS, 40 EPISODES`. Nothing merges without the
sheet's tap. `seasonOfferFor` (`books.ts`) asks:

- **The newcomer** could join a show at all (`newcomerRefusal`: video, no
  show of its own, one season of its own), is in no Work, and has a source
  entry. A hidden newcomer with reveal off is offered nothing.
- **The show** is an anime in the library (`libraryWhere(reveal)`, so with
  reveal off no hidden one) from **the same source**: one of its seasons'
  source entries (`sourceOfKey`) is the newcomer's source. It is a merged show
  ADD TO A SHOW could take the newcomer into (`appendRefusal`), or an anime on
  its own, one season, whose title names no season marker, that ONE SHOW
  could merge with it.
- **The title** (`newcomerSeason`, `season-name.ts`) is the show's name, or
  one of its seasons' titles, with a season marker after it and nothing else:
  `Season 3`, `3rd Season`, `S3`, `Part 3` or a bare `III`. The marker must
  name **the next season**: a `Season 2` beside a show of two is likely a copy
  of the one it has, and a `Season 5` would skip two. Another show's title
  (`<SHOW> of the North Season 3`) never matches.

Of several, the closest title first, then the one watched most recently
(`rankShows`). **ADD AS SEASON N** opens the GROUP sheet titled `ADD AS A
SEASON · FROM MIGHT BE SEASON N`: on a merged show, ADD TO A SHOW with that
show picked, its seasons above, and the newcomer ticked and last (`.gr.new`,
`NEW ·`), its foot `ADD · SEASON N TO <SHOW>`; on an anime on its own, ONE
SHOW · NEW SERIES with the two. The add is the same `appendSeasons` or merge,
with the same band and UNDO, and the newcomer becomes the season FOLLOW
follows.

**NOT THIS dismisses for good**, from the band or the sheet: it posts
`?/dismissSeasonOffer` with the offer's key, `show:<the show's source key>`,
and is kept in `tmdb_offers_declined` (series, offer), the series' per-offer
NOT THIS table the backup already carries, beside the TMDB offers' own keys.
So the band does not come back for these two, while another show could still
be offered. Its band, `NOT THIS · WON’T ASK AGAIN`, has an UNDO
(`?/undoSeasonOffer`), and is drawn whenever NOT THIS was just pressed: when
another show also matches, the reload offers that one at once, and the band
stays above the new offer, so the UNDO of the first answer is still in reach. `work_dismissals` is not used: its keys are a Work's
and a series', and the backup reads them so.

Specs: `tests/season-name.spec.ts` (the title rule),
`tests/seasons-merge-db.spec.ts` ("MIGHT BE SEASON N OF <SHOW>", and FOLLOW on
append) and `tests/seasons-group-flow.e2e.ts` (the offer, ADD, NOT THIS and
its UNDO; NOT THIS with a second show to offer; and ADD AS SEASON 2 on an anime
on its own, posting the library's GROUP from the series screen).

### SEASONS · EDIT

A merged show's episode list carries **SEASONS · EDIT** in its head, beside
`#` (an ordinary anime with seasons of its own never draws it). It opens the
show's seasons in place (`SeasonsSheet.svelte`, the series route's own sheet,
in the GROUP sheet's row idiom): `S1`, `S2`, … with the source's title for
each and its `EP. · WATCHED` line. Each change closes the sheet and lands
with a band whose UNDO undoes only it. The rest of the merged show's screen
(the count, the list's heads, DOWNLOAD and SOURCE per season) is
[`ANIME.md`](ANIME.md), "A merged show's screen".

- **↑ ↓ swap a season with its neighbour** (`?/renumberSeasons`, with the
  season and `up` or `down`; ↑ on S1 and ↓ on the last are dim). It lands on
  the show, whose id never changes, with `?renumbered=3-2`, and its band
  says `S3 IS S2 NOW · S2 IS S3`; **UNDO is the same swap again**, posted
  with `undo=1`, which lands with no band, so UNDO is never offered an UNDO.

- **✕ takes one season out** (`?/takeOutSeason`, `takeOutSeason`), from
  three seasons up: two seasons are one show or none, and **UNGROUP**, the
  sheet's foot, splits them. The take-out lands on the show (the next
  season's id when the season was the show's own row) with
  `?out=<series>&from=<n>`, and its band's **UNDO puts the season back under
  the number it had** (`putSeasonBack`: it joins as a newcomer does, and is
  renumbered into its place). A put-back season may be in the Work this
  show's merge holds, since the take-out put its membership back there; its
  journal record is marked `back`, so no ADD band offers it, and the show's
  FOLLOW stays the show's unless the season is the last again.
- **UNGROUP from the sheet** (`?/ungroup` with `edit=1`) lands on what was S1,
  `?ungrouped=<ids in season order>&name=<the show's name>`, with the band
  `UNGROUPED · 3 SERIES, EACH ITS OWN AGAIN`. Its **UNDO groups them again**
  (`?/regroupSeasons`, `mergeSeasons` over the same ids in the same order and
  under the same name), refused whole when any of them can no longer be a
  season (gone, hidden, in another show) as GROUP AS ONE SHOW would refuse
  it. The show made again is a new merge: what UNGROUP put back is merged
  afresh, so ADD TO A SHOW's per-append UNDO is not carried across. FILE's
  UNGROUP lands on the library, as it always has, with no band.
- **`renumberSeasons`** permutes a show's seasons: every row keyed by a
  season (`series_season_facts`, `series_season_links`, the `season_link_*`
  and `season_tracker_*` rows, the episodes, and a waiting highlight before
  them so `highlights_entry_numbered` never joins it to another season's
  episode) moves with it through negative numbers, and the journal's order
  with them, so UNGROUP and a take-out still know which series each season
  was. The show's own row may then stand at any number: a take-out of it
  first renumbers it to S1, then hands the show on as the first-season
  take-out always has, and every other season goes through the ordinary
  take-out whatever its number.

## Schema

Migration 61 of `src/lib/server/db.ts` adds three tables and changes no
existing one.

- `works (id, name, created_at, order_mode)`, where `order_mode` is `hand`,
  `added` or `title`. `works.id` is a plain INTEGER PRIMARY KEY, so once the
  newest Work ends the next one made is given its id: a Work is known by its
  id **and** `created_at`, its moment of making, everywhere a write is named
  from a page or a band (below). The app's clock gives every Work it makes a
  moment no other Work made by the same process has had (`nextMoment` in
  `src/lib/server/works.ts`), so a Work ended and another made under its id in
  one millisecond are still two moments; a restart takes longer than a
  millisecond. A caller that passes its own `now` (a spec's fixed clock) is
  given exactly that.
- Migration 94 adds its other names (`other_names`), its cover's columns, as a
  series' are ([`COVERS.md`](COVERS.md), "Chosen") with `cover_part`, and when its
  name and its names were set ("Its names and its cover", below).
- `works_ended` holds those for a week after a Work ends, by its moment and name.
  Past its week a row names no picture, and the next Work's end or the next sweep of
  cover pictures clears it.
  UNDO's facts carry a Work's name, order and members, and travel in an address,
  where 500 names don't fit; and a trigger ends some Works with no code of the
  app's running. So a trigger fills it (`work_ended_kept`), and `restore` reads it.
- `work_series (work_id, series_id UNIQUE, position)`: positions start at 1 and
  a gap is harmless, because order is by position. A take-out leaves one, and
  UNDO puts the series back at its own position, so a part's number is never
  the column: `PART n OF m` is its place among the members (`partPlace`, and
  the same count in SQL for the finding lists' `workFeetFor` and the library
  card's `work_part`). `series_id` is UNIQUE, so a series belongs to at most
  one Work and adding one that is already elsewhere moves it; it cascades from
  `series`, so a deleted series can never leave a Work naming it. A Work is
  never left with fewer than two series: the migration's
  `series_deleted_ends_work` trigger ends a Work left with one after the
  cascade from a deleted series, wherever that delete came from, and the app's
  own removers (`endIfOne` in `src/lib/server/works.ts`) end it for the paths
  that never delete a series row. The UNDO facts carry its name, order and
  members.
- `work_dismissals (series_ids, dismissed_at)`: dismissed MIGHT CONTINUE
  offers, kept apart from the books' `suggestion_dismissals` because that
  table's reader parses every row's key as sorted ids, a shape a Work's key
  would not have. A Work's key is `work:<created_at>:<seriesId>`
  (`workDismissalKey`): the Work's moment of making, not its id, because an id
  is reused once the newest Work ends and an UNDO can bring an ended Work back
  under a new one.

Migration 75 adds `series_season_facts (series_id, season, origin_key, folder,
source_title)`, keyed by series and season, with `folder` unique and
`origin_key` deliberately not; it holds no link column (`series_season_links`
has one, keyed with a `part`). **Migration 77 adds `season_merges (series_id,
made_at, facts)`**: one JSON journal a merged show, written by the merge and
deleted by UNGROUP or a take-one-out. It references the show with CASCADE;
nothing else reads it. It also adds `season_reservations` and `reserve_at` on
`series` and `works` (above). A merge and its undo add no row to any other
table and change no existing one.

## Rules

`src/lib/library/works.ts` holds them and `tests/works.spec.ts` tests them;
`src/lib/server/works.ts` reads the facts they need.

- **CONTINUE's part** is the part opened most recently; when that one is
  finished, the next unfinished part after it in the Work's order. It is null
  only when every part is finished, so a finished later part never makes an
  unfinished earlier one unreachable.
- **A part's state** is not started, in progress, caught up (all of it read and
  the source still ongoing) or read through (all of it read).
- **The tile's face** is the cover of the part CONTINUE opens, or of the last
  part once the run is read. **Its foot** is one segment per part (done, now, to
  come) and `PART n OF m`, `UP NEXT · PART n` when that part has not been
  started, and nothing at all for a Work of one.
- **The rating rule:** the shown rating is the average of the rated parts,
  rounded. It is settable only while every part is unrated or every part shares
  one rating, and a set writes that rating to every part through each series'
  own rating path, so a linked part still sends its tracker. A read that can see
  only some of the parts (reveal off, a hidden part) is never settable, because
  it cannot know they agree. **FAV** follows the same agreement rule, and mixed
  parts say how many are.
- **Both numbers are of the parts given**: the average is of the rated parts
  the read can see, and `WorkFavourite` counts the favourites among those parts
  out of those parts (`count` and `of`). On a reveal-off read of a Work with a
  hidden part, the screen shows the visible parts' average beside `THIS PAGE
SEES ONLY SOME OF THE PARTS, SO IT CANNOT SET THEM`, never the Work's own: a
  Work-wide average or count would move when the hidden part is rated or
  favourited, which tells a reveal-off page what that part holds.
  `tests/works-db.spec.ts` rates and un-favourites the hidden part and asserts
  the reveal-off read unchanged. **FAV draws no count on such a read**: a
  fraction of the visible parts (`1 OF 1` when the one visible part is a
  favourite) reads as the whole Work's, so the button says only `FAV`,
  unpressed. The RATING label says `RATING` while the visible parts agree and
  `PARTS DIFFER` when they do not: visible parts that differ make the Work's
  parts differ whatever the hidden part holds, so the label reveals nothing
  about it. The `.mix` line says why neither is settable. **The panel's place
  drops its `OF m` on such a read** for the same reason: `PART n, MADE <date>`,
  where a whole read says `PART n OF m`. Its `n` stays the place among the
  visible parts (with the first part hidden, the second is `PART 1`), since a
  `PART 2` with one part drawn would tell the page a part is hidden. **So does
  every place a part's place is drawn** (`partWords`): the library tile's foot,
  the end page's and the player's next part, the series screen's WORK row and
  its sheet. The reads keep `of`, the count of the visible parts, because the
  run's last part is `part === of`, and carry `partial` beside it, never the
  whole count. Finding's `PART 2 · <WORK>` feet count among the visible parts
  too (`cardQuery`; `workFeetFor`, which takes `reveal` with no default):
  search, a person's or tag page, and OTHER FORMS' `IN THIS WORK` row on the
  series screen, where a form behind a hidden first part is `PART 1`.
  `N OF M` stays on the button for a whole read whose parts differ, where `M`
  is the Work's every part (`tests/works-flow.e2e.ts`, "FAV on a read that
  sees only some parts").
- **The default name** is the words every title starts with (`sharedStart` in
  `src/lib/library/books.ts`), or empty when they share none, which
  `defaultWorkName` (`src/lib/library/works.ts`) checks before keeping it. The
  AS sheet's NAME is that default, or empty with `THE TITLES SHARE NO WORDS`,
  and its CREATE cell waits for a name.
- **Kinds and the verb:** `WORK · MANGA + ANIME`, each kind once in the parts'
  order, and CONTINUE says WATCH for an anime and READ for anything else.
- **A merged show is one series**: one tile, one CONTINUE, `entries.season`
  is its seasons' numbering, and every source, folder, link and tracking row
  hangs off a season. Its seasons are ordered by the sheet's answer, which is
  the numbering. UNGROUP is its undo and only its own (the journal's presence
  says so); an ordinary anime with several seasons has no journal and no
  UNGROUP. Take-one-out is the same rule for one season.

## The library and the Work screen

### Browsing and finding

`listTiles` is the browse list: one unit per Work whose any part is on the
shelf, and one per series in no Work, paged and sorted by that unit. The
Work's face is the picked part CONTINUE would open (a part on the shelf
first, unfinished before finished, then the one opened most recently:
`unitQuery`'s `face`), so on MANGA a Work of a manga and its anime wears the
manga's cover and on ALL it wears the part CONTINUE opens. Finding reads
series, not tiles: search (`search`), the person and tag page (`tagPage`) and
the Work feet the page asks for in one query (`workFeetFor`), so a part found
there keeps its own tile, wearing its Work. The one Work tile finding draws is
a Work whose name, or one of its other names, contains what was typed: `search` returns it in
`SearchResult.works`, before its parts. Every card the card query builds
(`toCard`) carries its Work as `work: { id, name, part, of }` for the
`PART 2 · <WORK>` foot. `listSeries`, a per-series shelf list, has no caller
in `src/`; it returns `LibraryCard[]` and is kept for the twelve db specs that
read a shelf series by series, `library-db` the most
(`rg -l '\blistSeries\(' tests`).

- **Counts count tiles** everywhere the sidebar, a tab or `44 OF 188` shows a
  number: `countTiles` / `countListed` / `listShelves` count units, and a Work
  of three parts is one of each.
- **CONTINUE** groups by Work in `continueReading`: one row per Work, the
  part CONTINUE opens, or `UP NEXT` at the next part's first chapter. A Work
  is a candidate when any part has ever been opened (a part read through and
  the next one never started is exactly the row `UP NEXT` is for), and its
  `total` counts rows. The card query carries each series' last open and no
  LIMIT, and `withEditions` runs over every open series; sorting and slicing
  to `limit` happen before `entryLine`/`resumeEntry`, so only those two
  prepared reads per row are spent on the rows the section returns. A Work's
  place and whether it is a row come from one grouped query of keys, and only
  the Works the section shows have their parts read (doc/LIBRARY.md,
  "Works").
- **A Work sorts by its most recent part**, as aggregates over every part
  (`keys` in `unitQuery`): latest read (or, never opened, its add:
  `touched`), newest chapter, latest added. The order lives in SQL rather than
  a `sortKey` on the part facts, because the page sorts units before it knows
  which tiles they are; there is no `works.updated_at`.
- **The reads are the same few, whatever the page's size**: the units, the cards of
  the parts drawn, every part of every Work on the page in one grouped
  pass (`partsOfWorks`), and those Works' covers and whole counts (`workCovers`,
  `partialWorks`). `workParts` is never called once per tile. They are
  separate statements, so a series another connection deletes between the
  units and the cards (a script, a spec's own connection) has a unit and no
  card: `listTiles` and `tilesOf` leave that unit out, as `search` leaves out a
  Work whose face it cannot read. `listTiles` then reads the page again, once,
  so a page holds what it asked for: the grid reads a page shorter than it
  asked for as the end of the shelf (`loadMore` in `src/routes/+page.svelte`),
  and a page one short would leave every tile after it undrawn. The delete has
  landed by then, so the page read again is the one a read just after the
  delete gives: the Work under its next face (a Work left with one part has
  ended: `series_deleted_ends_work`), or the unit after a gone series. A second
  delete landing in that read leaves the page one short. `tilesOf` is not read
  again: the ids it did not answer stay selected, and are asked again. A delete
  between the cards and the parts draws the Work once more under the face it
  had, whose cover is gone (its stripes), over the parts that remain.
- **A Work tile's foot** is `workFoot`: one segment per part (done grey, now
  ink, to come dark) and `PART 2 OF 3`, `UP NEXT · PART 2` when CONTINUE's
  part has not been started. The phone's foot says `2 OF 3` / `NEXT`, in CSS.
  On a partial read both say `PART 2`.
- **SELECT on a Work tile selects its parts**: the bulk bar's actions all act
  on series, and a Work is one tile over them.

### Its names and its cover

EDIT in the Work screen's bar opens `/work/N/edit`: a series' edit page
([`SERIES.md`](SERIES.md), "The edit page") with three groups, NAME, OTHER NAMES and
COVER, and the same SAVE, CANCEL, leaving question, band and UNDO (`EditPage.svelte`
is one component; `factsOfWork` gives a Work's facts the shape its rules read). A Work
has no kind, synopsis or source of its own, so nothing says FROM. A name it had joins
the others, and **search finds it by every one**. Its order, the offers and the sheets
read its name alone. The TV has no EDIT, and the address opens the Work in the TV app.

**Its cover** is automatic, its face's, until one is chosen: a picture, an address, or
ONE IT HAS, which is its parts' covers as their tiles show them. The fourth way stays,
dimmed: its parts have their own pages. The chosen one shows on the Work's tile, in the
search's rows and on the Work screen, alone in the place of the fanned covers.
CONTINUE's row is about the part it opens, and keeps that part's.

**With reveal off, nothing hints at a hidden part.** A Work is normally hidden or shown
whole, but a part can be hidden alone (`workVisibility`: `mixed`). Then:

- the picker offers the shown parts' covers, and no count says otherwise;
- **a cover taken from a part that is hidden now isn't served**, on any screen or at its
  own address: the Work has its automatic one. `cover_part` says which series it was
  taken from, and it is asked each time, so hiding the part after the choice counts;
- the page then says AUTOMATIC. Saving the name leaves the hidden choice as it is; a
  cover of the viewer's own replaces it, with no conflict said, and its UNDO goes back
  to automatic;
- a part deleted while hidden leaves `cover_part` at -1, drawn with reveal on alone; one
  deleted while shown leaves the cover the Work's own;
- **of the cover the Work wears, the row says which part** (`originFor`), whatever the
  picker's file says: a trigger keeps the row right when a series is deleted. Any other
  picture, one an UNDO puts back or one not saved yet, is told from that file, which
  keeps the part's id **and when it was added**. A series given the id later is not it:
  the part is then nobody's (-1), even if it was shown when it was deleted. Nobody's
  stays so through a new cut, and ends when the same cover is taken in the picker from
  a part that is there: it is that part's, hidden and shown with it;
- a band saved with reveal on isn't drawn once it is off.

A picture of the reader's own is served while any part shows, as the name is.

**Every way a Work ends keeps them**: UNGROUP, a take-out or a move that leaves one
part, and a GROUP that takes its parts all come back with their names and cover.

### `/work/N`

`src/routes/work/[id]/` is the series screen's frame: the 440px panel (352
on a TV, the header in portrait) with THE RUN beside it. `workPage` returning
null is the 404, for a missing id and for a hidden Work with reveal off.

- **The panel**: the parts' covers fanned, `WORK · <KINDS>`, the name, `N
SERIES · N CHAPTERS · N READ` (or `ALL READ`), `PART n OF m, MADE <date>`
  (`PART n` on a read that sees only some parts), RATING and FAV, CONTINUE across the Work, ORDER, SHELVES (the union of the
  parts' this read sees), and FILE with UNGROUP.
- **RATING and FAV are derived** ("A Work's rating and FAV", above).
- **THE RUN** is a 128px row per part in the Work's order: the number cell
  inverted on the part CONTINUE opens (`NOW`), a 68px cover, the title, `KIND
· SOURCE · STATUS · N CH. · ALL DOWNLOADED` (or `0 OF N DOWNLOADED · READS
ONLINE`), a progress bar, and the status column: `READ ✓ · FINISHED 12
MAR`, `CH. 15 OF 205 · OPENED 2 H AGO` (`EP.` on an anime part), or `NOT STARTED
· +4 NEW`. A never-opened part has no last open of its own, so its NEW is
  counted from the Work's last open: chapters that arrived since any part of
  the run was last read. A series tile keeps the library's rule that a
  never-opened series has only unread (`doc/LIBRARY.md`, "New chapters"). A tap
  opens the series with `?from=work:<id>` (which the series screen's ← reads);
  ▶ continues the part CONTINUE opens. On a phone the rows are 104px and the
  status column folds into the meta line. The rows have no download cell: a
  tap opens the series, where DOWNLOAD's NEXT 10 lives.
- **ORDER** is the books grid's idiom: drag a row or focus it and use the
  arrow keys, BY DATE ADDED / BY TITLE, DONE saves, ✕ discards.
- **SELECT → TAKE OUT** with a band and UNDO. Taking out the second-to-last
  ends the Work: the screen is gone, so the library shows `<NAME> IS NO
LONGER A WORK · ONE SERIES WAS LEFT` with UNDO, which restores the same id,
  name and order, or the same name and order under a new id, when a Work made
  since has been given the old one (`works.id` is a plain INTEGER PRIMARY
  KEY). UNGROUP goes the same way (`UNGROUPED · <NAME>`). Both replace the
  gone screen in history (`replacing`), so the system's back returns to the
  library and not to a 404.
- **Every form names the Work by its id and its moment.** The screen's
  writers (ORDER's DONE (`?/reorder`), TAKE OUT, + ADD A SERIES (`?/add`),
  UNGROUP, RATING (`?/rate`) and FAV (`?/favourite`)) each post the
  Work's `created_at` as `made`, and the write refuses a Work under the URL's
  id made at another moment, or none, as `THAT WORK HAS CHANGED · LOOK AGAIN`
  with nothing written (`StaleWorkError`; the band says `NOTHING CHANGED`). A
  tab left on `/work/1` after its Work ended, with a newer Work given id 1,
  would otherwise reorder, rate or ungroup the newer one. A post with no
  `made` cannot say which Work it means and refuses the same way. The
  edit page's SAVE and its band's UNDO (`?/undoEdit`) post it too and refuse the same
  way; TAKE OUT's and ADD's UNDOs find their Work by its moment (`locate`,
  below). The library's ADD TO A WORK (`?/addToWork`, the GROUP sheet's
  existing-Work mode) posts the moment too, from `workChoices`. The db cases
  are `tests/works-db.spec.ts`, "the Work screen refuses a Work its id now
  names": each action's old form against a newer Work holding the same
  series, so only the moment tells them apart. The **series screen's** Work
  controls post it the same way: HIDE ALL n (`?/hideWork`), UNHIDE
  (`?/showWork`), MOVE (`?/moveWork`) and TAKE OUT (`?/takeOutWork`) carry the
  Work's `created_at` from the row the screen drew, and a Work under that id
  made at another moment, or a post with none, is refused as the same
  `THAT WORK HAS CHANGED · LOOK AGAIN` with nothing written. The HIDE sheet's
  HIDE ALL n posts it too (`workMade`); the library's bulk HIDE acts on ids,
  not on a Work, and posts none. A refusal there re-reads the screen, so the
  band is drawn over the Work the series is in now and the next press posts
  that Work's moment; the WORK row sheet closes on it, as GroupSheet does on
  the Work screen's refusal. It closes only once the page has been read
  again: a sheet re-opened while the read was still out was drawn on the old
  moment and refused a second time. A Work that simply **ended** is the case before
  that check: the series is in no Work, so the four actions answer
  `THIS SERIES IS IN NO WORK` with nothing written, and that refusal says
  `stale: true` as well: the screen re-reads, both the WORK row's sheet and
  the HIDE sheet close, and the row and UNHIDE are no longer drawn.
- **+ ADD A SERIES** opens a library picker; a series already in another Work
  says `IN <WORK> · MOVES HERE` and moves, ending that Work if one is left.
  The picker reads its own page when it opens (`GET /work/N/addable?q=&offset=`,
  `GRID_PAGE` rows at a time), so the screen's load never carries the whole
  library. A query is found as the library search finds a name: narrowed in
  SQL by the wide pattern, decided by the search's fold (case alone, an
  accent kept: [`I18N.md`](I18N.md), "The library's search folds case
  alone"), then counted and paged, so the sheet's `N TO OFFER` and its pages
  agree.
- **A Work whose run is read** puts `THE RUN IS READ · FINISHED <date>` and
  READ AGAIN in place of CONTINUE, and + ADD A SERIES stays.

### The rating and FAV row

The shown rating is the average of the rated parts (`workRating`), and it is
settable only while every part agrees: every part unrated, or every part one
rating. A set writes that rating to every part through `library.setRating`, so
a linked part still sends its tracker. FAV follows the same rule and never
goes to a tracker; mixed parts show `PARTS DIFFER` and say how many are. A
page that can see only some parts (reveal off, a hidden part) shows and does
not offer: `workPage.total` is what tells it so. What it shows is the visible
parts' average, under `RATING` while the visible parts agree and `PARTS
DIFFER` when they do not (true of the Work whatever the hidden part holds), and
FAV with no count (as the panel's `PART n` has no `OF m`), beside the line
`THIS PAGE SEES ONLY SOME OF THE PARTS, SO IT CANNOT SET THEM` (the Rules
above).

### Making one

GROUP opens the AS sheet (doc/BOOKS.md, "The AS row"). The bulk bar offers
GROUP for any selection, and the sheet's first row says what the selection
can become: `ONE SERIES · BOOKS`, `ONE SERIES · VOLUMES` (doc/BOOKS.md's),
`ONE SHOW · SEASONS` on an all-video selection (above), and `A WORK · SERIES`,
which is always one of the answers. A Work takes any series; the other three
take only the selection they fit.

For a Work the sheet reads `NEW WORK` or `ADD TO A WORK · N`, a NAME (the words
every title starts with, or empty with `THE TITLES SHARE NO WORDS`), ORDER
(`BY HAND` first, the selection's own order, then BY DATE ADDED and BY TITLE),
numbered rows with ↑ ↓, and the line that matters: `EACH KEEPS ITS OWN RATING,
FAV, FOLLOW, LINK AND FOLDER`. A series already in another Work says `IN
<WORK> · MOVES HERE`: a series belongs to one Work at most, and moving it in
ends the Work it left when one was left behind, with the same facts UNDO reads.
The create's band names the Work and offers UNDO, on the page the sheet was
opened from, so making one never replaces the library with the Work's screen.

`ADD TO A WORK · N` counts only the Works this selection can join, because
`addSeries` refuses the rest: a selection whose every series is hidden is
offered the hidden Works, one whose every series is visible the visible ones,
a selection that is itself mixed none, and a mixed Work (one part hidden on
its own) never, until HIDE settles it. At none the choice is drawn but cannot
be taken. With reveal off the page is not sent a hidden Work's name at all:
`workChoices(reveal)`, the one query both the library's load and `/search`'s
`GET /search/selection` send, leaves out every Work whose parts are all hidden,
and a merge's placeholder Work in either mode. It keeps a mixed Work, whose
visible parts the page draws; only the sheet leaves it out. Its count of a
Work's series is what the viewer may see: with reveal off it counts only the
visible parts, so a Work of two with one part hidden on its own is sent
`series: 1`, and nothing on a page with reveal off says a hidden part exists;
with reveal on it counts every part. So that count is not what HIDE ALL hides,
and the bulk bar's HIDE sheet gives no Work a number, in either reveal state:
its HIDE ALL names the Work (`HIDE ALL`, over `Every part of the Work`), and
when the selection also holds series in no Work, which `?/hideAll` hides as
well, it counts those, which the viewer sees (`Every part of the Work, and the
2 on their own`, `the 1 on its own`); and
its TAKE OUT says what happens to the rest without counting it (`THE REST STAY
· ONE LEFT ALONE ENDS THE WORK`: a Work left with one part ends, hidden part
or not). The series screen's sheet, drawn on one Work, keeps its `HIDE ALL n`
and `THE OTHER n STAY A WORK` with reveal on, where `work.of` counts every part;
with reveal off it draws the same words with no number as the bar's, because
`seriesWorkRow` counts only the visible parts there and `?/hideWork` hides the
hidden ones too (a half-hidden Work of two said `HIDE ALL 1` and hid two).

`?/work` is the sheet's own action. It refuses a selection that touches **two
or more** Works, which is what a whole-shelf SELECT ALL would be, so one Work
can never swallow another by accident; any caller that does not identify as
the sheet gets the general refusal (_A WORK KEEPS ITS PARTS · MOVE ONE FROM
ITS OWN SCREEN_) whenever the selection holds a Work's part at all.

**From a person's page** it is the same bulk bar over the person's items, and
that is the common way an author's Work is made. The page then says the run
exists, once per Work, without pulling the Work's other series in: `WORK ·
<NAME> · 3 OF 3 HERE · UP NEXT: <part> · OPEN →`, from `worksOnTagPage`: one
query for the page's Works and one grouped pass over their parts, never one
read per row.

### HIDE on a part

A Work is hidden or shown whole. HIDE on a series in a Work therefore asks:
`HIDE ALL n` hides the Work, every part, with a band and UNDO; `TAKE OUT`
takes this series out first and hides it on its own, and the rest stay a
Work. The bulk bar asks the same way when its selection holds part of a Work:
HIDE ALL covers every Work touched, TAKE OUT hides exactly what was selected.
The bulk bar's sheet says `HIDE ALL` with no number (see `workChoices` under "Making one" above):
its count comes from `workChoices`, which with reveal off counts only what the
viewer may see. A series in no Work keeps the plain HIDE, and the bulk bar's UNHIDE is the
same rule backwards (`?/showAll`): one hidden part of a hidden Work selected
anywhere (a person's page draws the parts as their own tiles) shows the Work
whole, with its own band and UNDO. Each answer's UNDO both shows the series
again and puts back any take-out, including a Work that ended because it was
left with one.

**An UNDO puts back only what its press changed, and only where the library
has not moved on.** HIDE's and UNHIDE's facts name the series whose
visibility the write changed, read inside its transaction, so a series that
was already hidden is never shown by UNDO. A plain HIDE that changed no Work
has no band, as the HIDE of series on their own has none. HIDE ALL (the
bar's, or the series screen's HIDE ALL n), which asked about a Work, answers a band whenever it hid anything its UNDO may
show: beside a Work it only settled, the loose series it hid get `HIDDEN · 1
SERIES · SHOWN AGAIN BY UNDO`, and its UNDO shows them and leaves the Work
hidden. HIDE ALL on a Work hidden in part settles it hidden and offers no
UNDO for it: an UNDO could only leave it half-hidden again or show the part
that was hidden on purpose, so when in doubt it stays hidden. On the series
screen such a press, or one on a Work hidden whole already, draws no band at
all, and with reveal off goes back to the library with none, rather than a
`HIDDEN` band over an UNDO with nothing to undo.

For the same reason HIDE's UNDO shows a part only while every hidden part of
its Work is one that HIDE hid. Every UNDO that puts a series back into a Work
(`putBack` and `restore` in `src/lib/server/works.ts`: TAKE OUT's, ADD's,
GROUP's and UNGROUP's) refuses, whole, when the series has joined another Work
since, has left the library, or the Work it goes back to has ended or changed;
and one that is not about to show anything refuses a result hidden in part.
An id alone does not name a Work: once the newest Work ends, the next one made
is given its id, so an UNDO knows each Work by its id and the moment it was
made (`created_at`, carried in the facts) and refuses a different Work under
the same id. An ended Work it brings back under a new id takes the rest of the
same UNDO with it: a second take-out, add or GROUP move in that press goes into
the restored Work, never into the newer one holding the old id. A later,
separate UNDO finds it too: each fact carries the Work's name beside its id
and moment, and `locate` (`src/lib/server/works.ts`) resolves a Work whose id
now names another by the one Work made at that moment under that name, so an
earlier band's UNDO pressed after the restore writes into the restored Work
rather than refuse it as ended. It still refuses when no such Work exists, or
when two could be meant. An add's UNDO also refuses when a take-out since has
left the Work only one other part (`<WORK> WOULD BE LEFT WITH ONE SERIES ·
TAKE <SERIES> OUT ON ITS SCREEN INSTEAD`), since taking the series out would
leave a Work of one, and when the series is no longer in that Work at all.
The route answers with the reason (`… IS IN <WORK> NOW · TAKE IT OUT THERE
FIRST`), never a 500, and never an `INSERT OR REPLACE` that would take the
series from the Work it has joined and leave that Work with one member.

An UNDO also shows a Work that was hidden again, part for part, after the
press: telling that later hide from the one the UNDO reverses would need a
`hidden_at` column, which the schema does not keep.

**The facts a band posts back are read before anything is written.** On the
series screen, every UNDO that posts facts (`?/undoTakeOutWork`,
`?/undoAddToWork`, `?/undoHide`, `?/undoEdit`) reads them through
`src/routes/series/[id]/posted-facts.ts`: not JSON, not an object, a field
missing or of the wrong type, or facts that are another series' (a take-out,
add or rename of another; a HIDE that neither hid nor took out this one; an
ended Work whose members lack it) answer 400 `NOTHING TO UNDO`, writing
nothing, rather than a 500 or a write over another series' facts. Facts that
are well formed and this series' own, but name a library that has moved on,
are the writers' to refuse, as above.

**The rule sits at the write, not at the screen.** Every path that hides or
shows series by id goes through `setHiddenWhole` (`src/lib/server/works.ts`),
which takes each part's Work with it, every part, in either direction: the
library's plain `?/hide` (the long-press series sheet's, on the library and on
the search page, where any hit opens it, a Work's part included), `?/bulk`'s
HIDE and UNHIDE, `?/hideAll`, `?/showAll`, both UNDOs, TAKE OUT's own hide
on both screens, an import's fold, and a source's CONCEAL and its UNDO
(`src/routes/browse/conceal.server.ts`). A series in no Work is written as a
plain hide. The series sheet does not ask a new question: on a part its cell
says `HIDE ALL n` (or `UNHIDE ALL n`), the HIDE sheet's words, with reveal on;
with reveal off it says `HIDE ALL`, because its count is every part, hidden
ones too, and a number past the parts the viewer sees would tell that a
hidden one exists. And the band
says the Work went whole: the library's own, and on the search page the same
band and UNDO (the sheet hands the answer to the page that opened it, since
SvelteKit applies an action's answer only on the action's own page). The
series screen's plain `?/hide` refuses a part outright (`A WORK IS HIDDEN
WHOLE · HIDE ALL OR TAKE OUT`), because that screen always asks. So nothing
the app offers leaves a Work half-hidden, in either direction. Nor does an
import's fold (`foldSeries`, `src/lib/server/import/fold.ts`: a Mihon backup
that names a series the library already holds under another key folds one
into the other): when either side was hidden, the survivor is hidden through
`setHiddenWhole` and takes its Work with it, rather than merging `hidden` by
hand, which could make the survivor a hidden part of a visible Work. A fold
never shows anything.

**The bands say how many Works** (`wholeBand`, `src/lib/library/works.ts`):
`HIDDEN · THE WORK, WHOLE` for one, `HIDDEN · 2 WORKS, WHOLE` for a selection
that touched two, with the Works' own series counted in the detail and the
selected series in no Work named apart (`4 SERIES · 6 MORE ON THEIR OWN ·
SHOWN AGAIN BY UNDO`). UNHIDE's band is the same with `SHOWN`. Every count is
of series the press changed, which is what its UNDO puts back.

A HIDE band that hid no Work's part says only what the press did:
`HIDDEN · N SERIES` for the series it hid, `TAKEN OUT OF THE WORK · A SERIES
ON ITS OWN AGAIN` (or `… OF 2 WORKS · 3 SERIES ON THEIR OWN AGAIN`) only when
TAKE OUT, THEN HIDE took something out, and `SHOWN AGAIN BY UNDO`, or `PUT
BACK BY UNDO` when it hid nothing (a part hidden already, taken out). It never
says `HIDDEN · 0 SERIES`; the series screen's TAKE OUT of a part hidden
already says `TAKEN OUT · ALREADY HIDDEN`.

**A refused UNDO is said where it was pressed.** On the library, an UNDO the
library has moved past answers `workMessage`, and the refusal is a band of
its own in the shape the series and Work screens use (`<REASON> · NOTHING
CHANGED`), drawn whatever SELECT is doing: the bands (`made`, `addedWork`,
`hideFacts`, `showFacts`) stay up while a selection is open, so their UNDO
can be pressed then too. Each refusal stays where it was answered, and only
until the user moves on: the band draws only an answer a band's UNDO brought,
and a refusal answered over the bulk bar (FOLD AS LANGUAGES, GROUP's stale ADD
TO A WORK) stays in the bar's `.fold-refused` line and goes with ✕, never
turning into a band. The page keeps both apart itself, since SvelteKit keeps
an action's answer in `form` until the next one (`src/routes/+page.svelte`,
`passed` and `undoAnswer`).

Which submits retire a refusal? **Every form sent on the library page**
(`<svelte:window onsubmitcapture>` sets `passed` to the `form` of that moment),
plus SELECT and ✕ (both go through it as well). That is deliberate: an answer
belongs to the press that asked, and the next press (even one the page's
enhance later cancels, or one in a sheet that never answers) means the user
has moved on. So a refusal is never carried across an action; a refused fold
or a stale ADD is re-read from its own answer, never from the one before. A
reload is SvelteKit's own: `form` is gone with the navigation.

With reveal off, the series screen no longer exists after either answer, so the
library carries the band: `HIDE ALL n` says the Work was hidden whole, and
`TAKE OUT` says `HIDDEN · TAKEN OUT`: one series hidden, on its own again,
naming the Work it left if that Work ended.

### The end of a series

The one place continuity is won. The rule is `nextPart(parts, seriesId)` in
`src/lib/library/works.ts`: **the part after this one in the Work's order**,
never the next unfinished one, so finishing part 2 of 3 leads to part 3 even
when part 3 was started out of order. `partPlace` gives `PART 2 OF 3`;
`workEndMode` says what the end offers: `next` (the block), `meanwhile`
(caught up on an ongoing source: a row, not a block), `read` (every part
finished: the run is read) or null; `workHeld` builds the run's `2 SERIES ·
227 CHAPTERS · MONSTER 10, PLUTO UNRATED` line. The series screen's WORK row
reads the same rule.

- **The end page** (`src/routes/read/[entry]/EndPage.svelte`, the
  `variant: 'series'` page) draws **NEXT IN `<WORK>` · PART n OF m** between
  the title and the rating: the next part's cover, its title, its own
  `KIND · N CHAPTERS · ALL DOWNLOADED · SCROLLS` (an anime next part says
  EPISODES), the accent `▶ START · CH. 1` and `WORK →`. The kicker names the
  series that ended (`END · THE BREAKER`) instead of `END · LAST AVAILABLE`,
  because something follows; the foot gains `<WORK> · WORK` beside LIBRARY.
- **The rating stays below, compact, only while this series is unrated**, and
  still never asks twice: the block sits above it, and a rated series has no
  row. The note says the next part opens on a tap, never a swipe.
- **A tap, never a swipe.** A chapter boundary swipes on because the next
  chapter is the same thing; the next series may read the other way (a manga
  after a manhwa) and this is the one moment the rating is asked. A swipe or a
  key at the end page stays where it is; only the block's own cells cross.
- **Caught up is not read through.** An ongoing part with everything read
  keeps `END · LAST AVAILABLE` and offers the next part as a MEANWHILE row
  with START →, because the reader may rather wait for chapters. The row
  carries the block's states too: a next part with no file says `○ NOT
DOWNLOADED` and dims its cell, and offline and not cached it says `○ OFFLINE
· NOT CACHED`, rather than a START → that lands on the reader's IS NOT
  DOWNLOADED page. Such a row is a `role="group"` named for why it cannot open
  (`NEXT IN <WORK>, NOT DOWNLOADED`, or `NOT CACHED`), not a bare `div` a
  screen reader reads as text. With no file it offers the block's DOWNLOAD
  FIRST 10 in place of its dimmed action, which is also the pad's one stop on
  a TV; offline it has no cell (a queue with no network is a lie), so the pad
  passes it, as it passes any text. Only the offline row is `aria-disabled`:
  on the one with a cell it would disable the cell inside.
- **Not downloaded vs offline.** A next part whose first chapter has no file
  but a source an installed extension serves says `○ NOT DOWNLOADED · READS
ONLINE FROM <SOURCE>` with `▶ READ ONLINE · CH. 1` and DOWNLOAD FIRST 10
  CHAPTERS, which posts the next series' own `?/download` (`which=first`:
  the part's first ten unread entries in reading order, whatever is under way).
  Offline and not cached on the device it says `○ OFFLINE · NOT CACHED` with
  START dimmed; a cached one opens as usual.
- **The next part speaks its own kind**, in every word beside its verb and
  unit, from `nextPartWords` in `src/lib/library/works.ts`, which asks the
  registry's medium and unit, never a kind's name: a manga `READS ONLINE FROM`
  and is `STREAMED PAGES`, a novel `STREAMED TEXT`, an anime `STREAMS FROM` and
  is `STREAMED VIDEO`, and DOWNLOAD FIRST 10 names its unit (`CHAPTERS`,
  `VOLUMES`, `EPISODES`), so an anime next part is never offered ten of
  nothing. An anime next part with no file is online when its first episode
  streams: `○ NOT DOWNLOADED · STREAMS FROM <SOURCE>`, `▶ WATCH ONLINE · EP. 1`
  over `STREAMED VIDEO`, which opens the player, and DOWNLOAD FIRST 10
  EPISODES. `workEndOf` asks `readsOnline` for a chapter and `streamsOnline`
  for an episode (`src/lib/server/pages/online.ts`), two questions on
  purpose: the image reader's online manifests ask `readsOnline`, and an
  episode is never a page list it can read. `streamsOnline` asks what the
  player's `episodeStreams` asks before it calls the source: no file, an
  Aniyomi key, the episode's own address at the source, and an installed
  extension serving its source (the episode's own `origin_source` when it was
  kept from a source the series left). With none of that it shows `○ NOT
DOWNLOADED`, a dimmed `▶ WATCH · EP. 1` and DOWNLOAD FIRST 10 EPISODES.
- **DOWNLOAD FIRST 10 says when nothing was queued**: `NOT QUEUED · TRY THE
SERIES`, and stays pressable, so a retry is a second press. A SvelteKit
  action called with `x-sveltekit-action` answers HTTP 200 even when it
  fails, so the cell reads the answer's `type`, and a success that queued
  nothing and found nothing under way (no chapter the source lists is left to
  fetch) is no queue either. A success that queued something says
  `QUEUED ✓`; one that queued nothing because everything it would ask for is
  already in the queue (a second press after a reload, or while the first
  chapter downloads) says `ALREADY QUEUED`, from the action's `already`, the
  count of the chapters asked for that are queued, downloading or waiting to
  be imported (`queueSeries`). Both are done: the cell is no longer
  pressable. The cell asks for the part's **first ten** (`which=first`), the
  same ten on every press, not the series screen's NEXT 10 (`which=next`),
  which skips what is under way: on a part of more than ten chapters, a press
  after a reload would otherwise queue chapters 11-20 as well. Some of the
  ten queued now and the rest already under way says `QUEUED ✓`: something
  was queued by the press.
- **The last part** says `THE WORK IS READ · n OF m` (no `n OF m` on a partial
  read), the Work's name, what it
  held, and WORK → in place of START, never an empty block. An earlier part of
  a run that is read through is the series' own end page, with the foot still
  offering the Work: `THE WORK IS READ · 1 OF 2` would read as its own
  contradiction, so the state is drawn at the last part only.
- **Incognito still offers it**, and writes nothing either way.
- **A novel's last volume** is the same page, so it gets the same block, in
  either layout: PAGED turns past the last page to it, and SCROLL reaches it at
  the bottom of its last volume, and at the bottom of a last volume too short
  to scroll, by the wheel or key that would have scrolled it. A volume that
  isn't the last ends with `TextScreen`'s own copy, naming the chapter that
  isn't downloaded. The text reader's true end renders `EndPage`, so a novel
  asks for its rating once, not twice.
- **The player** (`VideoPlayer.svelte`): on the last episode the card the
  player draws at the ending turns into the Work's next part:
  `NEXT IN THE WORK · READ|WATCH`, `PART n OF m`, the next part's title and
  meta, `▶ READ · CH. 1` and WORK. No countdown and never an autoplay into
  another series; the end-of-episode page keeps `END · LAST AVAILABLE` and
  gains the same card. A Work of an anime and its manga says READ.

### The series screen's WORK row

One row for a series in a Work, between CONTINUE and DOWNLOAD, because it
answers the same question, what after this (doc/SERIES.md, "The WORK row").
It shows the Work's name over `PART 2 OF 3 · NEXT · <next part>`, or `PART 2
OF 3 · YOU'RE IN <part>` once the run has moved into another part it has
already begun; the two 52px ← → cells (44px on a phone) open the neighbouring
parts, dimmed at the ends; a tap on the name opens `/work/N`; a long press,
MENU or a held OK opens the row's sheet: OPEN, MOVE ↑ ↓, TAKE OUT with a band
and UNDO.

`workRowLine` (`src/lib/library/works.ts`) decides that line and the accent:
when this part is done (read through, or caught up) and the next part has **not
been started**, the row becomes the accent row `NEXT · <next part> · IN <WORK> ·
PART 3 · 98 CH. · ▶ CH. 1`, one tap into the next series' first chapter, and
CONTINUE above it goes quiet as `↺ READ AGAIN`. A next part already begun is
not offered as an accent (the plain row says `YOU'RE IN` it), so there is
exactly one accent on the screen and it is the run's. `seriesWorkRow`
(`src/lib/server/works.ts`) reads the row, its neighbours and the next part
once; `workEndMode` is what the end page and the player read.

`?from=work:<id>` on the series screen (set by the Work's run rows) makes ←
name the Work: `backTo` validates the id, checks the series really is that
Work's part, and falls back to `← LIBRARY` otherwise (doc/NAVIGATION.md).

### MIGHT CONTINUE <WORK>

A series in no Work whose title continues a Work's name, or one of its parts'
titles, shows `MIGHT CONTINUE <WORK> · AS PART N` under CONTINUE on its own
screen, with why on the line below (`ITS TITLE STARTS WITH THE WORK'S NAME ·
THE WORK HOLDS 2 SERIES`, or `… WITH PART 1'S TITLE · …`), then REVIEW → and
NOT THIS. The ADDED TO THE LIBRARY band a source search leads to is on the
same screen, above it.

- **The stem rule** is `continuesStem` (`src/lib/library/works.ts`): the
  stem's words are the title's first words, whole, the title has more after
  them, and the stem has at least six letters, the books' own floor
  (`stemKey`), so a part called _Akira_ never offers itself to _Akira Part 2_.
  _The Breaker: Eternal Force_ continues _The Breaker_; _Boruto: Naruto Next
  Generations_ never continues _Naruto_. A title equal to the stem is never
  offered: that is two sources of one work, the duplicates review's.
  `offerMatch` takes the longest stem, then the newest Work, and
  `tests/works.spec.ts` asserts the rule over a table of titles against
  stems, every pair.
- **Which Works** (`workOfferFor`, `src/lib/server/works.ts`): none for a
  series already in a Work, a browsing record, or a hidden series with reveal
  off; and only Works the series could join (hidden the same way it is, never
  mixed), so a visible series' screen never names a hidden Work, and none
  that has been answered NOT THIS. The GROUP sheet's own ADD TO A WORK list
  holds to the same rule ("Making one"): only Works the selection could join,
  and with reveal off no hidden Work is sent to the page at all, and a Work
  hidden in part is sent with only its visible parts counted (`workChoices`),
  so the bulk bar's HIDE sheet names the Work without a number.
- **REVIEW →** opens the GROUP sheet in ADD TO A WORK (`GroupSheet`'s
  `offer`): `INTO <WORK> · AS PART N`, the run numbered and without ticks,
  the newcomer last and ticked, `ADD 1 TO THE WORK` and NOT THIS. It has no
  ORDER or ↑ ↓: the add always puts the newcomer last, and the Work's own
  screen reorders. The add is the series screen's own `?/addToWork`, which
  takes this series and only it, and checks the offer's Work by its moment of
  making, not its id: the sheet posts the offer's key
  (`work:<created_at>:<series>`), and the add goes through only while
  `workOfferFor` still offers that Work with that key. `works.id` is reused
  once the newest Work ends, so a page loaded before an ungroup would
  otherwise add the series to whatever Work holds the id now; an offer
  dismissed, or a Work that stopped matching, since the load refuses too, as
  `THAT WORK HAS CHANGED · LOOK AGAIN`, writing nothing. That refusal says
  `stale: true` beside its words, and on it the sheet closes and the page is
  read again: the screen's band says why, and MIGHT CONTINUE shows the offer
  there is now (a newer Work's, under the same id or not) or none. Every
  other refusal keeps the sheet open on its reason, since a second try from
  the same sheet can succeed. The library's ADD TO A WORK answers a stale
  Work the same way, and its sheet closes on it too, with the selection kept
  and the Works listed again. The band says `ADDED TO <WORK> · PART N` with
  UNDO (`?/undoAddToWork`), which undoes this series' add only and answers
  malformed facts with a band, not a 500.
- **NOT THIS** stores `work_dismissals` (`?/dismissWorkOffer`), from the
  band or the sheet, with `NOT THIS · WON'T ASK AGAIN` and UNDO. The offer's
  words, the two bands', the sheet's title, its second line and MIGHT BE ONE
  SERIES' count are messages (`offer_*` in `messages/`,
  [`I18N.md`](I18N.md)): `offerReason` keeps its shape and calls
  `offer_why_name`/`offer_why_part` and `offer_holds`, and the count is the
  plural `offer_suggestion_books`. It holds for good, across an UNDO that
  brings the Work back under a new id, and never silences a newer Work given
  the old id (the key names the moment of making).
- **Never on its own**: nothing groups, adds, reorders, renames or carries
  FOLLOW, a rating or a link without the sheet's tap. `tests/works-offer-db.spec.ts`
  snapshots every Work, membership, rating, FAV, `followed_at` and link before
  and after a load and each action, and asserts that only the one membership
  the tap asked for changed.
- **On a TV** the offer is one more band under CONTINUE, its two cells
  focusable as the books' MIGHT BE ONE SERIES are.

### The phone

On a phone (measured at Pixel 7, 412x915), `/work/N`'s bar has the name in
mono capitals at 13px, `WORK · 3 SERIES` at 11px without the order (ORDER's
row says it), the run's head and its cells at 16px padding, and + ADD A
SERIES a 104px row like the parts above it. The bar has no `⋯` cell: EDIT is in the
bar and UNGROUP in the FILE row, and a menu with nothing new in it would be a
second way to the same two.

**CONTINUE rows and tile titles on a phone** follow Work-Phone (`wk.css`,
`.phone .cr` and `.phone .grid .tile .tt`), for a Work's row and a series'
alike: the row is 79px, 10px top and bottom and the page's 16px at the
sides, a 12px gap, a 40px cover at the board's 2:2.9 (58px tall), a 15px title
and a 12px meta (`ContinueRow.svelte`'s phone block; the band's margins and
padding follow, so the link still runs from the row's edge to ▶). The grid's
tile titles are 12px on a 15px line (`--type-tile` in
`src/lib/styles/typography.css`, written `12px/1.25` so the line grows with the
phone app's text zoom), in the board's 32px box. The ended series' title on
the end page is the reader's (`EndPage.svelte`). `tests/works-library-frame.e2e.ts`'s
"on a phone" describe measures each value at 412x915.

### The frames

The seed holds one Work (`WORK_NAME` and `WORK_ROWS` in
`src/lib/server/fixtures.ts`): _Kamome Tetsudou_, three invented manga parts
in the main root, part 1 read through, part 2 in progress and part 3
unstarted, with no hidden part, since a Work is hidden or shown whole. Its
parts are rows of their own rather than seed series grouped, because a Work
takes its parts' tiles off the grid and the specs on the shared database find
the other series by their tiles. Part 2 was opened 400 minutes before the
seed's moment, after _Hoshi no Umi no Tabibito_ and before _Kusuriya no
Hitorigoto_, so the Work is CONTINUE's fourth row and Kusuriya is fifth, off
the library's four; it is never the newest read, so the reading log's binge
stays Drawing's. `seedSample` writes the two rows `createWork` writes for it,
and `tests/works-db.spec.ts` holds the seeded Work to the one `createWork`
makes of the same series.

`tests/works-library-frame.e2e.ts` and `tests/work-screen-frame.e2e.ts` pin
the library's Work tile and CONTINUE row, and the Work screen, to the
design's measurements, and both measure the seed's Work: each case finds it
by its tile on the library, and neither file writes (UNGROUP is
measured, never pressed) or makes a Work. `work-screen-frame` does that on
the shared preview every project reads. `works-library-frame` serves a fresh
seed of its own instead, because CONTINUE draws only four rows by last read,
and the flow specs on the shared database read other series while it runs,
which pushes the Work's row off the four; `continue-row.e2e.ts`'s "a Work’s
row" does the same for the same reason. `tests/work-end-frame.e2e.ts` pins
the end page (its four states are hand-written cases in the same file). The
generated tests compare the first match where a region repeats per row. What
the generator cannot see is hand-written, and **regenerating the files drops
it**: the lookup of the seed's Work and a file's own preamble, the width and
shadow assertions (the 440px panel, the two hairline frames behind a Work's
cover), and per-row layout cases such as the height and top case at the end
of `work-screen-frame.e2e.ts` (`UNGROUP fills the FILE row`). No
tracked script puts them back, so regenerate to a scratch file and carry
over only the assertions that changed, by hand (doc/TESTING.md, "Regenerating
the frame spec"). The files run in the `works-frame` project (1280x800, one
worker).

The other three frames keep a world of their own too, each because it needs
Works in states the seed's one Work cannot also be, or none. Each file with
a world of its own seeds a database and serves the same build on its own
port: `PLAYWRIGHT_WORKS_PORT` pins that port when the gate assigns one; with
the variable unset each file takes a free port from the OS (`node:net`'s
`listen(0)`), so the repo's own `npx playwright test` runs them and two
concurrent runs do not collide.

`work-end-frame.e2e.ts` reaches the end of a part in nine Works of its own,
each with its next part in another state (the end page's four, a novel, a
scroll read, a stalled run and two anime), where the seed's one Work has one
state; it also seeds an anime series of its own, whose episodes are the
fixture clip as downloaded files, so the player's last episode is real
without the browse world's fake engine or its shared database. Its nine Works
are made through the app and renamed in SQL, and its "reads online" state is one
`engine_sources` row for a source nothing calls.

`tests/work-group-frame.e2e.ts` pins the AS sheet for a Work: the AS row, the
INTO row, NAME, ORDER, the numbered rows with the line that matters, and the
create foot. It selects three doujin singles, since that is the only
selection whose AS row has exactly two answers, and fills a name: the sheet
is drawn over a selection, which a frame on the shared preview would leave
in no state another spec expects if it ran out halfway. The
design's cell tracks are its 556px side sheet's, so the frame asserts the
cells equal rather than 254px wide.

`tests/work-row-frame.e2e.ts` pins the series screen's WORK row, and
measures its three states on the screen that draws each: a part mid-run
(the plain row, both cells live), a part read through with the next one
unstarted (the accent row and a quiet CONTINUE), and a first part (← dimmed).
It makes two Works in SQL (one caught mid-run, one with its second part read
through), and its hand-written cases walk the row's links, ← from the Work, a
stale `from=work:` id, MOVE and TAKE OUT with its band and UNDO. The seed's
Work is caught mid-run, but not with its second part read through and the
next unstarted, and MOVE and TAKE OUT write, so the file keeps its own.

`tests/seasons-group-frame.e2e.ts` pins the ONE SHOW sheet: the AS row's two
answers, NAME and its `WITHOUT “SEASON 2”` label, SEASONS' order, the 52px
number cell and 34px cover of its rows, the explanation and the merge foot.
It is pinned by hand rather than regenerated, because the generator would
write `@playwright/test` back (doc/TESTING.md, "Regenerating the frame
spec"), and those cases run once, in `tablet-landscape`, skipping the other
device projects. Its second describe is the merged show's series screen
([`ANIME.md`](ANIME.md), "A merged show's screen") on all four device
projects, each at its own size: the count line, the heads and folds, DOWNLOAD
and SOURCE per season with MOVE →, SEASONS · EDIT's ↑ ↓ and UNGROUP with
their UNDOs, and an anime of one season unchanged. It seeds anime of its own
(two seasons for the sheet, a made-up show of three and a one-season anime
for the screen), because the seed holds no anime, in a database per worker.

### The flow

`tests/works-flow.e2e.ts` is the Work end to end: the offer (REVIEW, the
sheet, the add and its UNDO, NOT THIS from the band and from the sheet), the
offer gone stale under an open sheet (the Work ungrouped, and made again
under the same id, in a second tab) and the whole run: three series grouped
from an artist's page, part 1 read to its end, START on the end page into
part 2, CONTINUE and the tile on part 2, a take-out, the second-to-last's
take-out and its UNDO, and UNGROUP. Before that: the tile, the CONTINUE row,
the Work's screen, ORDER, TAKE OUT and its bands, ADD A SERIES, the derived
RATING and FAV, the hidden 404, paging and SELECT ALL, then GROUP AS A WORK
from the library and from a person's page, ADD TO A WORK, `IN <WORK> · MOVES
HERE`, both HIDE answers (on a part and in the bulk bar), and the refusal
that keeps SELECT ALL from collapsing two Works. Every case groups series into
a Work, and a Work takes its parts' own tiles off the grid while it exists, so
a spec that finds one of those series by its grid tile, running beside this
file on the shared database, would time out (the reader's `seriesId()` is the
arrangement that does). So although the seed now holds a Work, the flow
still seeds a database of its own, because it writes: its own preview port
taken from the OS, and the `works-flow` project, one worker. Nothing it
writes can be seen by another spec, and a case that fails halfway leaves the
suite's database as it was. Its seed holds the seed's Work too, beside every
Work a case makes; the file's last case proves that Work ends as it started
(name, parts and order).
The one destructive step that is not a browser case (SELECT ALL under a kind
of the KIND band takes a Work's part of another kind, and a bulk HIDE hides
the run whole) is in `tests/works-library-db.spec.ts`, which reseeds before
every case.

`tests/seasons-group-flow.e2e.ts` is the ONE SHOW flow end to end: an
anime selection opens the sheet on ONE SHOW, the NAME loses its `Season 2`,
`S1`/`S2`/`S3` say the order, MERGE lands on the show's screen with its band,
UNDO restores all three under their own tiles, an ordinary anime with seasons
never draws UNGROUP, and a direct `?/group` with `answer=show` and a manga is
refused. Its last two cases are ADD TO A SHOW (two seasons appended to a
merged show, the folded pick and CHANGE, the show's rows above, the foot, the
band and its UNDO) and SEASONS · EDIT (✕ on S2, the band's UNDO back to S2,
UNGROUP from the sheet), each ending with no show left. It merges series, so it seeds its own database and serves it on a free
port (the works-flow arrangement), and it runs once, in `tablet-portrait`.

## Limits

- **One season is added from the library only beside another.** The
  library's and `/search`'s bars offer ONE SHOW from two video series up
  (`isSeasonSet`, `src/lib/library/books.ts`, not this route's), so a single
  season reaches ADD TO A SHOW from them only once that rule lets one through;
  the sheet itself takes one (`NEW SERIES` then needs two).
- **A newcomer in a Work cannot join a show** until it is taken out of the
  Work: the journal's Works are merge time's, and a membership made since has
  no place in it.
- **MIGHT BE SEASON N asks one source and one title rule.** A season from
  another source, or titled otherwise (a subtitle instead of a number), is
  never offered; ADD TO A SHOW takes it by hand. Beyond it and MIGHT
  CONTINUE's title stem, nothing detects franchises or authors.
- **Two sources of one work** stay the duplicates review's, never a Work.
- **The next part is not cached ahead** on a device: offline, it opens only
  if it was cached on its own.
