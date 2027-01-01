# MOVE: a series to another source

A series belongs to the source it came from, and everything done with it
hangs off that series: where you are, what's read, the rating, FAV, shelves,
tags, FOLLOW, the downloaded files. Sources go bad — a site lists episodes but
sends no video, a scanlation group moves, a better copy appears — and adding
the series a second time would leave its progress behind.

MOVE moves the series itself. It is a page of its own,
`/series/[id]/move`, opened from the SOURCE row on the series screen or from
the player's NO SERVER; a merged show's SOURCE line opens it for one season
(`?season=N`, `seasonScope` in `series/[id]/move/access.server.ts`, which
answers 404 for a season the show does not have). It asks every installed
source that serves the series' medium as they answer, lays the picked
candidate beside the series by number before anything changes, and moves on
one tap. The series screen comes back as the
same series with a new source.

Which series MOVE is offered for, and how its map reads them, is the kind
registry's (`src/lib/library/kinds.ts`, [`KINDS.md`](KINDS.md)):
`movable` says whether a kind moves (a manga, a manhwa, an anime), and the
kind's **medium** says how. A video kind's series maps by episode and season
(the map kind `anime`), every other by number (`manga`); the sources asked,
and the one a pasted link is matched to, are the installed ones serving that
medium (`sourceMedium`; PASTE A LINK's in `series/[id]/move/paste.server.ts`);
and the words a move says (`EPISODES`, `Ep.`, WATCHING, SEARCH's "every anime
source", the comparison's ANIME, the MOVED band's EPISODE or CHAPTER) are the
map kind's (`series/[id]/move-words.ts`). Nothing in MOVE names a kind.

**A novel and a doujin have no SOURCE row.** A novel's chapters are one EPUB
from one plugin, so moving it between plugins is not this shape; a doujin from
a gallery source is one book. Both keep their source line as it is.

## What moves

1. **Downloaded files stay**, as the chapters or episodes they are. Nothing in
   tsundoku deletes a file, and a move doesn't start.
2. **A chapter or episode the new source lacks, or numbers differently, stays**
   too, from the old source. The new source adds what's missing, and downloads
   only that.
3. **FOLLOW and queued downloads move** with the series. One queued chapter with
   no partner on the new source leaves the queue, and a queued episode takes the
   `.partial` a stopped process left of it.

The title, cover, rating, FAV, shelves, tags, hidden, tracking links, notes
and season stay with the series; reading state moves by number; the old
source is remembered.

## The by-number map

`src/lib/library/move.ts` is the whole comparison, pure and tested in
`tests/move-domain.spec.ts`. Matching is **exact number and nothing else**:

- a chapter 11 matches chapter 11, and runs are folded for display
  (`11 – 40 · BOTH · READ`);
- a chapter only the old source has is **kept**, with its file, and the row
  says `KEPT FROM ASURA SCANS`. The badge is the source's name even for a move
  between two entries on the same site: the chapter is still one the new entry
  lacks;
- a chapter only the new source has is **added**, unread and not downloaded;
- **a split** is its own row: old 10 against their 10.1 and 10.2 keeps 10 with
  its file and adds the two pieces. A **read mark on 10 also marks the new
  chapters from 10 up to 11**, so they arrive read rather than as two unread
  holes in the middle of what's read.
- a **0** is a number like any other: with no 0 on the old side it is added,
  unread. Nothing shifts numbers on its own.
- an **unnumbered extra** (`Afterword`, a volume extra) can't match; from the
  old source it stays, and from the new one it is added by its name.
- a title that only differs by punctuation is not a number: a whole chapter
  against a fractional extra is not a split.

The chapter numbers are the ones tsundoku already read from the names:
`src/lib/import/chapter-number.ts`, a port of Mihon's own recognition. Every
source but Webtoons sends `-1` to the engine, so the number in the map is the
one tsundoku stored from the chapter's name. A misread shows here, before the
move, which is the place to see it.

### Anime: seasons, and a flat list

What follows holds for a series whose kind's medium is video (`movesVideo`,
`library/move.ts`), which is an anime. An anime series knows its season. When
both sides have seasons, season 3 matches season 3 episode by episode, and
another season is **not taken**: a season of a multi-season entry is a
different series (`NOT TAKEN · ANOTHER SEASON`). Episodes outside the series'
own range are not taken either — `FOLLOW` adds what comes after its last.

When the candidate numbers every season as **one flat list**, the comparison
asks for an **offset**: `YOUR EP. 1 IS THEIR EP. [N]`. It is guessed from
episode titles (`22 OF 24 TITLES AGREE`) and is editable in the URL
(`?offset=`), and the map redraws as it changes. The offset is stored with the
way back (`series.former_offset`) so MOVE BACK maps the same way.

Series that never had seasons, on both sides, match by number alone.

### A season with a source of its own

Rows in `series_season_facts` ([`WORKS.md`](WORKS.md), "Per-season sources")
change what a MOVE is about, by the season each entry resolves to:

- **A MOVE of the series** is about what the series' own key supplies. A season
  with a source of its own is neither compared nor rekeyed: its row and its
  entries stay where they are, and `former_key` remains the series'. A season
  row that named the series' key follows it, there and back.
- **A MOVE of one season** (`applyMove(…, { season })`; a merged show's SOURCE line's MOVE →, `/series/<id>/move?season=N`, doc/SERIES.md "A merged show")
  re-keys that season's row alone, and writes one if the season had none, and
  a source listing one season is that season here, whatever number it gives
  itself. **`series.former_key`, `former_at` and MOVE BACK do not move**: they
  are the series' way back, and a season has no way back (no column holds
  one). The key it left joins `series_former_keys`, so a backup still finds
  the series, unless the series or another season still holds it.
- **A MOVE does not change where a season downloads.** Files stay, so the next
  episode goes beside them: a season with a downloaded file keeps the folder
  that file is in, and that folder's `tvshow.nfo` goes on naming the folder's
  own key rather than the season's new one. Only a season with no files, and a
  source of its own, is allotted a new folder at its first download
  (`episodePlace`, `anime/download.ts`; the rule is read from the files because
  `series_season_facts_folder` is unique, so two moved seasons could not both
  write the series' folder onto their rows).
- **The refusal counts a season's key.** A target another series holds, as its
  own key or a season's, is refused at the comparison and at the move (`heldByOther`);
  a key this series already holds never counts, since two seasons of one show
  may share a source. **MOVE BACK asks the same**: a key left and since taken
  up by another series refuses the way back with the same words, and neither
  the SOURCE row nor the comparison offers it while the key is held. It opens
  again, within its 30 days, if the other series lets the key go.
- A series every one of whose seasons has its own source has nothing for the
  series-level MOVE to do, and is refused rather than re-keyed to no effect.

## The move

One transaction (`applyMove` in `src/lib/server/move.ts`):

1. **Re-key the series** to `mihon:<source>:<url>` (or `aniyomi:`), keep the
   old key with when it was left (`former_key`, `former_at`,
   `former_source`, `former_offset`), and add it to every key the series has
   left (`series_former_keys`, migration 58). The series' `source` and
   `source_url` are the new source's. A manga's key never carries the memo a
   1.6 source hangs off its urls (`<url>|mangayomi-memo|<memo>`): it is keyed
   by the bare url, as ADD keys it (`candidateOf`, `splitMemo`), so BROWSE's
   IN LIBRARY and the one-holder rule find a series ADD made at the same entry,
   and its `source_url` is the bare url too. The memo lives in
   `engine_series` (step 7). An anime's key keeps its url whole: FOLLOW asks
   by it.
2. **Matched entries** keep their row — so their reading, file, rating and log
   stay attached — and take the new source's chapter URL. The address they had
   is kept as `former_url` and joins every address the entry has left
   (`entry_former_urls`), for the backup's plan to find them by.
3. **Kept entries** keep their old URL and `engine_chapters` row, and record
   `origin_source` (the source's id) so the list can say its name and a
   re-download asks there. A matched entry's `origin_source` is cleared: it is
   the current source's.
4. **Added entries** are written unread, not downloaded and not queued, from
   the candidate's own chapter list. A split's pieces are written read when the
   old chapter was.
5. **The queue**: a matched chapter's queue row stays (and downloads from the
   new source); a queued chapter with no partner is deleted from the queue. The
   comparison counts it (`1 HAS NO PARTNER · LEAVES THE QUEUE`). Such an
   episode's `.partial`, if a stopped process left one, goes once the move has
   committed, named before the move's first write
   ([`DOWNLOADS.md`](DOWNLOADS.md), "What a stopped process left").
6. **FOLLOW** is the series' own `followed_at`, untouched: FOLLOW's step
   asks the new source.
7. **`engine_series`** points at the new source, at the url the source
   answered, memo and all (a 1.6 source answers only an ask that carries it
   once the engine has restarted), and keeps the url it had for the source
   being left in `former_url`, for the way back, when the row was that
   source's (a row another source left names a url that source knew, and
   gives none). `anime_checks` and the episode failures are cleared (the new
   source's first check is its own).
8. **Highlights follow** ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "A move").
   A matched or kept entry is the same row, so its highlights need nothing;
   their key follows the series' by migration 72's trigger, in this
   transaction. An added entry takes back the highlights its series lost by
   that number (`repointAdded`). Their copies and notes never change. The
   comparison's summary has a **HIGHLIGHTS** row from the same plan:
   `6 FOLLOW`, with those on a chapter the new source lacks named under it
   (`KEPT FROM …`).

Nothing downloads because of a move, no file of the library's is moved or
deleted (only the half-written `.partial` of a queued episode that leaves the
queue), and a series' title, cover, rating, FAV, shelves, tags, link, notes,
history and highlights are not touched. Its title, if it was the old source's,
counts as set here from then on (`movedSource`, [`SERIES.md`](SERIES.md), "How a
fact is kept"): the new source's title is kept beside it at its next answer and
never written over it, and if the new source says the same one, the title is its
own again. A synopsis and a status that weren't set here follow the new source
from that answer on. MOVE BACK and a move's UNDO are moves, and do the same: the
old source says the title that is shown, so it is the source's again.
`forgetSourceUse()` tells the source counts to look again.

### Re-downloading a kept chapter

The downloader asks the source the chapter came from: `entries.origin_source`
when it is set, the series' source otherwise. `engine_chapters` gives that
source the chapter's own URL, and the queue reports the chapter's source as its
lane (`engine/queue.ts`). An episode plays the same way (`anime/streams.ts`).
If the old extension has since been uninstalled the chapter fails as any
chapter with no installed extension does; its file still reads.

### A device's backup

A Mihon backup still names the source it was downloaded from. After a move
that key is in **every key the series has left**, `series_former_keys`
(migration 58), and `writeSeries` (`import/write.ts`) looks a series up by it
as well as by `origin_key`, so the backup resolves to **this** series and
never makes a twin — whichever move it names, not only the last.
`series.former_key` keeps the most recent one, which is what MOVE BACK offers;
the table is the record. If two series somehow both list a key, the most
recent `left_at` wins: a key has one series that left it last.

**ADD at the source a series left is not a backup.** The old source's preview
offers + ADD TO LIBRARY (the key is no series' now), and pressing it makes a
series of that source, beside the one that moved away: an ADD is found by its
key alone ([`BROWSE.md`](BROWSE.md), "One series per source").

The chapters it plans still name the old source's URLs. Each matched entry keeps
the address it had in `entry_former_urls` as well as `former_url`, so after
A → B → C an entry still answers to A's address and the writer updates it rather
than adding a second copy. A key or URL the series or entry now has is never
also a former one: a move to it takes it out of the record. The series keeps the
key it moved to. This is the writer's former-key mechanism (`adoptFormer`)
extended, not a second one.

## The way back

Right after a move the series screen shows **MOVED TO WEEB CENTRAL** with
**UNDO**, as NOT A SERIES does; the band goes when the screen is left. For **30
days** the SOURCE row reads **WAS ASURA SCANS · UNTIL 1 DEC** and offers **MOVE
BACK**, which goes straight back with no search or comparison, while no other
series has come to hold the key it left.

Back means: the old source is where chapters come from again, FOLLOW and the
queue go with it, and reading carries back **by number**, including what was
read in between (entries keep their rows). A chapter the new source added
**stays if it has a file** (nothing deletes a library file) and **goes if it
has none**, a queued one with the `.partial` a stopped process left of it;
a highlight on one that goes keeps its copy and note and becomes ORPHAN
(entry), and the MOVED band says `2 HIGHLIGHTS LOST THEIR WAY BACK` (counted
from the same plan, `ApplyResult.highlightsLost`, `?lost=`).
A chapter of the old source that was deleted while away comes back from the old
source's list, unread and not downloaded. The key just left becomes the
remembered one, so the way back can itself be undone the same way, and the key
it returned to leaves `series_former_keys`: a key the series is at is not a
former one. Every other key it has left stays in the record, so a backup naming
any of them still resolves.

**The url it asks by** is the one the series left, kept in
`engine_series.former_url` (migration 107), memo and all, else the former
key's own url (`moveBackTarget`). The candidate's chapters are asked by it
(`formerCandidate`), and it is what `engine_series.engine_url` holds after the
way back; `former_url` then holds the url of the source just left, so the way
back flips as the key does. A memo source answers a bare ask only until the
engine restarts, so the key's url alone would fail MOVE BACK to one. The
key's url is what is left when the column is empty:

- a series that left a memo source before migration 107 by its bare key (ADD's):
  the move wrote over the only memo'd url it had, so MOVE BACK asks by the bare
  one, which such a source answers only until the engine restarts. One that
  had come there by a MOVE before then had the memo in its key, which the
  migration moved into the column wherever the series had an engine row;
- after an UNGROUP gave a book its key back (`giveOriginBack` writes the
  engine's row again whole, `INSERT OR REPLACE`, from what the book kept);
- after OPEN A FILE, whose library file leaves `engine_series` out and whose
  UNDO treats the table as gone (`putback.ts`);
- a move from a source whose engine row was another source's.

After 30 days the SOURCE row stops offering MOVE BACK. The old key stays on the
series (invisible otherwise), so a device's backup still resolves. Moving
back is then an ordinary MOVE, and the old source is listed first because the
search asks it too.

## The screens

- **SOURCE row** on the series screen, directly under COVER (LISTS above
  them), before EDITIONS and FILE (and, in the fold, TAGS): the source's name,
  then `LAST ASKED 2 H AGO · 25 EPISODES LISTED`, then `MOVE →`. In trouble
  the second line is in ink: `NO VIDEO FOR 6 EPISODES SINCE 1 NOV`,
  `NOTHING NEW SINCE 6 SEP`, `NOT ANSWERED SINCE 28 OCT`. A local import has
  no row; a series whose extension isn't installed
  still has one (moving it to an installed source is its way out).
- **NO VIDEO band** under CONTINUE, in the MIGHT BE ONE SERIES idiom, after NO
  SERVER on three episodes of one series within a day (or on every episode,
  where the series has fewer): `NO VIDEO FROM KICKASSANIME`, ANOTHER SOURCE →
  and NOT NOW (which hides it until a new failure).
- **The player's NO SERVER**: ANOTHER SOURCE → before TRY AGAIN, and one line
  when it isn't just this episode: `EPISODES 1, 2, 7 AND 8 FAILED THE SAME WAY
SINCE 1 NOV`. Not on SOURCES NOT ANSWERING: there the engine is down.
- **The manga END page**: an ongoing series whose source has added nothing for
  eight weeks adds `ASURA SCANS HAS ADDED NOTHING SINCE 6 SEP` and a cell
  ANOTHER SOURCE →. No band: a quiet source isn't a broken one.

**Every ANOTHER SOURCE → asks first whether MOVE opens.** The move page's
guard (`movable()`, `src/routes/series/[id]/move/access.server.ts`) answers
404 for a browsing record, a kind MOVE isn't offered for, and an origin key
that doesn't parse. `moveOpens(id)` (`src/lib/server/move.ts`) is that same
question without the page's counts. The read load hands it to the player as
`canMove`, and `staleSource` answers nothing where it is false, so the END
page's line never appears there either. A preview's NO SERVER offers + ADD
instead, the preview's own way in, after which MOVE exists.
`tests/move-db.spec.ts` ("where MOVE opens") pins the rule, and
`tests/browse-player-no-server.e2e.ts` walks both NO SERVERs through the fake
engine's `/__novideo`.

- **The move page**: candidates on the left (440px, as the series panel), the
  comparison beside them. Below 1024px it is one pane: picking a candidate swaps
  the list for the comparison, and the MOVE bar is pinned to the window's
  foot (on a failed save's stack when one is up) while the comparison runs
  past it, ending the page at its end; on a TV it ends the page ("On a
  remote"). `02 —
WHAT THE MOVE DOES` is a closed block whose cells say MOVES, KEPT, UNCHANGED;
  `03 — BY NUMBER` folds matching runs and draws every odd row. On a phone the
  map shows only the odd rows and the reading row until SHOW ALL. The top
  bar's second line (the title and NOW FROM its source) ends in an ellipsis
  however long the title; it is capped to the bar, since the bar centres it.
- **PLAYS** is checked once a candidate is picked, and only with script: the
  episode CONTINUE would play, and MOVE doesn't wait on it. Without script the
  row is absent rather than stuck at CHECKING.

### The candidates, and picking one

The sources asked are the existing source search's: installed sources the
library reads from, plus those BROWSE lists, never every importable source. A
candidate row says the author and status, as that search does, and no chapter
count, which would cost a details call per candidate; the counts appear once
a candidate is picked.

**The order** is `src/lib/library/source-answers.ts` (`arrangeAnswers`), which
DOWNLOADS' search shares ([`DOWNLOADS.md`](DOWNLOADS.md)). With twenty
sources installed, most answer with nothing or not at all, so the matches come
first and the rest is folded:

1. **Sources with matches first**, their hits under them, **in the order they
   answered**. A source that answers late joins below the hits already drawn,
   so the row under the pointer never moves. A source whose only hit is THIS
   SERIES NOW still counts as a match.
2. The chosen candidate's source, if it answered with nothing or failed this
   time (a reload): open, never folded away.
3. **`7 STILL ASKING`**, one quiet line for the sources not answered yet, naming
   one that is passing its site's check (`BROWSER CHECK · ASKED 12 S AGO`). Two
   dashed rows under it until the first match arrives.
4. **`9 FOUND NOTHING`**, then **`5 DID NOT ANSWER`**, each a closed fold (a
   `<details>`, so one stop on a remote) at the end. The failed fold keeps each
   source's TRY AGAIN and has **TRY ALL AGAIN**. Each fold stays as it was
   left while its sources are asked again.

Every source is named with its language (`MANGADEX · EN`, `MANGADEX · PT-BR`):
one extension installs a source per language under one name, and which one a
series moves to is a real choice. The language is the engine's
`engine_sources.lang` (a novel plugin's `novel_plugins.lang`), read by
`withLanguages` in `server/move.ts`; a source neither knows is named alone.

**TRY AGAIN and TRY ALL AGAIN ask only the sources that failed**, one call each
to `series/[id]/move/ask` (which answers only for a source MOVE asks for this
series), and each answer joins the list as it would have. Without script they
are links to the page, whose listing asks again every source that did not
answer (a failure is never kept: "Asked once, asked again", below) and takes
the kept answers of the rest.

**Beside the comparison only the list scrolls** (1024px and up): the page
under the top bar is the viewport's height (`.frame`), so the search, OTHER
NAMES and `13 OF 20` stay put, the list scrolls under them, and the comparison
and its MOVE bar stay on screen. The app's frame is only `min-height: 100dvh`,
which would let the page grow with the list and scroll the comparison away.
One pane (below 1024px, a TV included) keeps the page's own scroll, and its
MOVE bar is pinned to the window's foot: `.cmp` clips without being a scroll
container (`overflow: clip`), so the sticky bar inside it pins to the window,
and its own margin keeps a failed save's stack off it at the page's end. A TV
keeps the bar ending the page instead ("On a remote").

**Picking a candidate asks no source again.** The search depends on `q`, the
comparison on `to`: the load reads `to` and `offset` untracked (SvelteKit's
`untrack`), so a pick, SET on the offset, or CANCEL is a navigation that does
not run the load, and the page asks `series/[id]/move/compare` for that one
candidate. CANCEL after a pasted link is the exception: it drops `paste`, which
the load reads tracked, so that one does run the load. So:

- **The wait shows at once.** The tapped row is marked before the navigation
  lands, and the right side says it is asking that source in the player's
  words (`02 — ASKING THE SOURCE · MANGADEX`, `4 S · USUALLY A FEW SECONDS`;
  `THE SOURCE IS CHECKING THE WORKSTATION` while its site's check is passed),
  with MOVE off.
- **A later pick wins.** Each ask has a number; an answer for an earlier pick
  that arrives late is dropped. The right side draws an answer only when it
  is the pick's own, so an earlier comparison is never beside a new
  selection, not even for a frame.
- **A dropped ask is dropped all the way down.** A later pick aborts
  the earlier `compare` fetch (an `AbortController` per ask), and the
  endpoint takes the request's `signal`. The engine answers one call per
  extension at a time (`inLane`, `engine/client.ts`), and neither it nor
  `moveComparison` takes a signal, so a call that has started runs to its end
  and its answer is dropped. What is spared is the wait: compares take turns
  per source at the endpoint (`inTurn`, `access.server.ts`), and an ask
  dropped while it waits never reaches the engine. Three quick picks on one
  slow source cost the call already running and the last pick's, not one
  each. SvelteKit's node adapter aborts `request.signal` when the socket
  closes before the request has ended (`@sveltejs/kit/node`, `getRequest`),
  which is a GET whose page went away.
- **Picks take turns, and a newer pick drops a waiting one.** The socket is a
  late witness: the server was measured hearing of B's abort 4-279 ms after
  the page gave B up, so a turn could come to B in that gap and B would ask
  the engine anyway. So `inTurn` also numbers every ask per source and series,
  and an ask that **waited** for its turn and finds, when the turn comes, a
  newer ask of the **same series from the same source** queued behind it
  answers `DROPPED` without asking, whatever its socket says. Exactly:
  - _Newer_ means queued later for the same source and series. A pick of the
    same series from another source is in another lane and never behind it;
    a pick of another series is another page's. Neither drops anything.
  - Only an ask that waited can be overtaken. With nobody in front its turn
    came as it arrived, and a pick queued a moment later is behind it.
  - An ask with no signal (the page's own load, `?to=` without script or
    on a reload) is never dropped, since nothing could read that it was;
    it is still newer than the asks before it, and drops them.
  - The same pick twice asks for the newer only. A newer pick that is itself
    aborted before its turn still drops the older: the page that made both
    has moved on, and its next pick asks afresh.
  - TRY AGAIN after a `DROPPED` is a new ask, the newest, and asks.
  - The cost: one series' move page open on two devices, both picking from
    the same source at once, drops the first device's waiting compare, and
    that page reads `Asked for another candidate` with TRY AGAIN. The server
    cannot tell two pages of one series apart, and the case is rare enough
    to take over a compare that asks the engine for a page that has left.
- **A tap asks once.** The tapped row is kept with the offset it will land
  with (a candidate's link carries none), so a tap made while the URL had an
  `offset` does not ask twice, with the old one and then with none. The tap
  is forgotten as soon as either half of the URL's pick moves, its `to` or its
  `offset`: a tap on the candidate already picked lands on the same `to`, and
  a tap cleared on `to` alone would stay, keep its offset (none), and ignore a
  later SET, whose `?offset=` would then ask nothing while MOVE posted the old
  comparison's offset.
- **The load's streamed comparison cannot hang.** An unexpected throw in
  `moveComparison` becomes the failed state, `The workstation did not
answer`, with TRY AGAIN, rather than an unhandled rejection leaving `ASKING
THE SOURCE` up for good.
- **A failed comparison says so**, `That source wouldn't say.` with its reason
  and TRY AGAIN, and the MOVE button off. A MOVE confirmed against the wrong
  candidate is the worst outcome here, so the form's `to` is the comparison's
  own candidate, never the URL's, and the action asks the candidate again
  anyway.
- **`to` stays in the URL**: BACK goes to the previous pick, and a reload or a
  page without script runs the load once with `to`, which answers the
  comparison itself (streamed with script, waited for without).
- **PLAYS follows the comparison on screen**, not the load's.

A link that picks keeps every other parameter as it is (a URL with no `q`
keeps none), because changing one the load tracks would run it again.

**A candidate that is already another series** cannot be moved onto. The
library keys a series by its source entry with a unique index, and every
import and download path relies on that; two series with one key would make
imports find one at random. So the candidate says `THAT IS ALREADY <TITLE> IN
THE LIBRARY`, MOVE is not offered, and under it `TWO SERIES FROM ONE ENTRY ·
JOIN THEM IN MIGHT BE ONE SERIES` points at grouping, whose job joining is.
That second line names the books' offer, so it is a message and the offer's
name comes from `messages/` too (`offer_move_join`,
`offer_might_be_one_series`): a Portuguese screen points at the name the
series screen draws.

Every cover MOVE draws is made on the server as one of tsundoku's own routes
(`imageRoute`, which only takes the engine's `/image/` addresses, or
`coverRoute`, which only takes `http(s)`), so no candidate or comparison cover
can carry a `file:` URL. The series' own `cover` is a timestamp (`cover_at`),
not an address, and is not sent to this page.

### Asked once, asked again

A source's answer to a query is kept for ten minutes, the promise itself
(`keptSearch`, `src/lib/server/search-kept.ts`; [`DOWNLOADS.md`](DOWNLOADS.md),
"One search, asked once"), and MOVE's asks go through it like SEARCH THE
SOURCES'. Who is asking decides whether the kept answer will do
(`askOne`'s `fresh`, `series/[id]/move/access.server.ts`):

- **The listing shares.** Opening MOVE, reopening it, or a reload within the
  ten minutes is answered from what a search or an earlier listing kept for
  the same words, and a listing that opens while another is still asking
  waits on that call rather than starting its own. MOVE asks every installed
  source of the medium, and in the web edition each is seconds of Java, one
  call at a time; the reader who searched a title under SEARCH THE SOURCES and
  then opens its MOVE has just had those answers. An answer up to ten minutes
  old is a fair account of where a series lives, and a source that has
  changed since is one search away (change the words, or wait).
- **TRY AGAIN and TRY ALL AGAIN ask afresh** (`series/[id]/move/ask` passes
  `fresh`): the reader asked that source again, so neither the kept answer
  nor a call still in flight for someone else is it. The fresh answer is the
  one kept for the next listing. Before this, the ask route took the kept
  path, and a re-ask that met a kept or in-flight answer never reached the
  source.
- **A failure is never kept.** A source that did not answer is asked again by
  the next listing, so a kept answer can never show a source as answered that
  failed since it was kept, and a TRY AGAIN that fails again leaves nothing
  behind (the answer it replaced is gone too).

What this means for a test: in one server, a second case searching the same
words gets the first case's answers. A case that counts what the listing asks,
or makes a source fail on it, searches words of its own
(`tests/browse-move-pick.e2e.ts`' `ownWords`, `tests/browse-move.e2e.ts`'
`failedFold`).

### Hidden series

With reveal off the move page answers 404, as the series does. Inside reveal it
keeps the magenta banner and frame. **A hidden series is never searched by
itself**: the page opens with the field filled and nothing asked
(`HIDDEN SERIES ARE NEVER SEARCHED BY THEMSELVES`), and SEARCH or PASTE A LINK
asks once. The move leaves no trace outside the series: no notice, no band
anywhere but its own screen, no line in DOWNLOADS beyond the queue rows a
hidden series already gets.

### On a remote

A TV ([`TV.md`](TV.md)) reaches all of it with a D-pad: the SOURCE row's
MOVE → and MOVE BACK are stops of the ruled block, the NO VIDEO band's ANOTHER
SOURCE → and NOT NOW are stops under CONTINUE, and on the move page the
candidates, the comparison and the MOVE bar are stops with the mark drawn
inside their cells. BACK climbs the comparison to its top bar, then leaves the
page. The player's NO SERVER and the manga END page reach their ANOTHER SOURCE →
the same way. The list's two folds are one stop each while closed, FOUND
NOTHING and DID NOT ANSWER (a closed `<details>` offers its summary alone,
`src/lib/focus/dom.ts`); OK opens one in place, and ↓ walks into it: TRY ALL
AGAIN, then each source's TRY AGAIN, whose OK asks that source again without
leaving the page (`tests/tv-move.e2e.ts`). MOVE has no TV layout of its own:
it draws the one-pane shape below 1024px, which a 960-wide TV gets, with one
difference: the MOVE bar ends the page rather than pinning to the screen's
foot (a `pointer: none` rule gives `.cmp` back its `overflow: hidden`). The
focus layer picks the nearest stop below, and a bar pinned over the screen's
foot is nearer to ← than the comparison's stops under the fold: pinned, ↓
went ←, CANCEL, SHOW ALL, MOVE, the bar before the map's fold; ending the
page, ↓ goes ←, SHOW ALL, MOVE, in the page's order.

## Schema (migrations 57, 58 and 107)

Migration 57: `series.former_key`, `former_at`, `former_source`,
`former_offset`, `move_dismissed_at`; `entries.origin_source`, `former_url`;
and `episode_failures(entry_id, series_id, first_at, last_at, tries)` with an
index on `(series_id, last_at)`.

Migration 58: `series_former_keys(series_id, origin_key, source, left_at)`,
keyed by `(series_id, origin_key)` with an index on `origin_key`, and
`entry_former_urls(entry_id, former_url, left_at)` the same way — every key a
series has left and every address an entry has left, which is what a device's
backup resolves through. Both cascade with their series or entry, so a series
that goes takes its record with it. The migration copies 57's values in: each
non-null `former_key` (with `former_at`, `former_source`) and each non-empty
`former_url`. A key or URL that is also the current one is left out.
Migrations are append-only (`src/lib/server/db.ts`):
`tests/move-rung57-db.spec.ts` climbs a file to 56, fills it, and checks 57;
`tests/move-rung58-db.spec.ts` climbs to 57 with a former key and URL, and
checks the copy, the current-one rule, and the cascade.

Migration 107: `engine_series.former_url`, the url the series left, memo and
all, null for none ("The way back"). It also takes the memo out of the
`mihon:` keys MOVE gave one before it keyed the bare url, and only where the
memo is kept elsewhere, so no key's word is lost:

- a series' key, when its engine row is that key's source's and carries a memo
  (MOVE wrote the memo'd url there);
- its former key, when it has an engine row, the memo'd url going into
  `former_url`;
- a remembered key (`series_former_keys`) whose url now sits in either: it is
  the former key's, or it is the key the series holds again (which then
  leaves the record, by the current-one rule);
- a grouped book's key (`entry_origins`), when the engine url the book kept
  carries a memo.

A key whose bare form another series holds (its own key, a season's or a
book's), or that another key with a memo shares, is left as it is: stripping
it would make two series of one source entry, and the unique index would stop
the climb. Joining such a pair is MIGHT BE ONE SERIES', and the owner's. A
highlight follows its series' key (migration 72's trigger), so a stripped
series' highlights lose the memo with it, and an orphan under the bare key
rejoins it, as after a MOVE; an orphan's own memo'd key stays. `aniyomi:` keys
are not touched. `tests/migrations-db.spec.ts` ('migration 107') climbs to 106
with each shape, climbs, and climbs again from 106.

## Limits

- **One series at a time.** The search is per title and the comparison per
  series.
- **Merging two library series** is not MOVE's: that is MIGHT BE ONE SERIES
  and grouping.
- **A novel between plugins**, and a gallery book between gallery sources, do
  not move (above).
- **No chapter count on a candidate row** until it is picked (above).
- **One step back.** MOVE BACK remembers the source just left, so a move can
  be undone; a third step is another MOVE. Every key is kept for the backup's
  lookup (`series_former_keys`), but MOVE BACK offers only the last one.
- **PLAYS needs script**, and checks only the CONTINUE episode.
- **A season's MOVE has no MOVE BACK**: the screen says so (`ONLY SEASON N MOVES · A SEASON HAS NO MOVE BACK`); its key joins `series_former_keys`, which a backup and a scan still find the series by, but which no MOVE BACK offers.

## Tests

- `tests/move-domain.spec.ts` — the map: exact numbers, folds, kept and added,
  splits and the read-mark rule, 0, unnumbered extras, seasons, the flat offset
  and its guess, the counts, the band's line.
- `tests/move-db.spec.ts` — one transaction: re-key, matched/kept/added,
  reading and the log, the queue's two sides, FOLLOW, the old key, 30 days,
  MOVE BACK, a device's backup, a hidden series, NO SERVER failures, and
  `inTurn`'s queue: a newer pick dropping a waiting one with no abort,
  another series' and another source's picks dropping nothing, the same pick
  twice, a newer pick itself aborted, an ask with no signal, TRY AGAIN after a
  `DROPPED`, and a slow source's late answer.
- `tests/move-ask.spec.ts` — who is asked afresh, over the real `keptSearch`:
  a second listing answered from what was kept, TRY AGAIN (the `ask` route)
  asking again and keeping its answer, TRY AGAIN not joining a listing's call
  in flight, a failure never kept, a TRY AGAIN that fails again leaving nothing
  kept, and the route refusing a source MOVE doesn't ask.
- `tests/move-rung57-db.spec.ts` — migration 57 on a file.
- `tests/move-rung58-db.spec.ts` — migration 58 on a file: the copy, the
  current-one rule, the cascade.
- `tests/move-db.spec.ts`, 'a memo source…' — a fake engine whose memo
  source answers a bare ask with a 500, driven as the route drives MOVE and
  MOVE BACK: a MOVE onto it keys the manga bare and keeps the memo in
  `engine_series` (and the url left in `former_url`); a series ADD made there
  MOVEs away and back, the way back asking by the memo'd url and keeping it,
  and flipping the column; a series with no engine row, or one another source
  left, going back by its key's url; and a MOVE onto a manga another series
  holds by its bare key refused.
- `tests/move-former-keys-db.spec.ts` — A → B → C answers a backup naming A
  (no twin, no second chapter), MOVE BACK takes the key returned to out of the
  record, and a deleted series takes its rows with it.
- `tests/tv-move.e2e.ts` — a D-pad from the SOURCE row to the candidates
  and the comparison, BACK climbing it, and (in a world of its own with
  a source that finds nothing and one that fails) each closed fold one stop
  and TRY AGAIN in the opened one a stop that asks again.
- `tests/browse-move.e2e.ts` — the flow end to end, against the fake engine:
  the SOURCE row, the candidates, the comparison, MOVE, the moved band, the
  kept chapter's badge, and MOVE BACK.
- `tests/browse-save-band.e2e.ts` — MOVE with a failed save's band carried in:
  the comparison on a tablet and a phone ending clear of the stack (MOVE by
  trial, CANCEL pressed), on a phone a comparison longer than the window (the
  map's fold opened) with the bar pinned on the stack at the top and
  mid-scroll, the comparison ending above it at the end, the bar on the
  window's foot after PUT BACK and nothing pushed sideways at 412px and
  360px, and the two panes on a desktop ending on the stack, then on the
  window's foot when it goes.
- `tests/browse-move-pick.e2e.ts` — the list and the pick, in a world of its
  own with seven sources: the order and both folds, the language, TRY ALL
  AGAIN asking only the failed (engine calls counted), a late answer leaving
  the hovered hit where it was, only the list scrolling at 1280 × 800, a pick
  with no search and no `__data.json`, a later pick over an earlier one's late
  answer, BACK and a reload, a failed comparison with MOVE off, three quick
  picks on one slow source (one details call each at most, the dropped one
  that was waiting none), the same three with A let go as soon as C is sent,
  before B's abort can have reached the server, a waiting pick whose abort
  never reaches the server (B asked from the test's own request context)
  dropped by the page's newer pick behind it (red on an `inTurn` without the
  rule), a tap under an `offset` asking once, a second tap on the picked
  candidate leaving a later `offset` in charge, a streamed comparison that
  throws becoming TRY AGAIN, and a pick without script. A late answer on the
  _first paint_ is not watched there: `vite preview` gzips every response
  whole, so a streamed page arrives at once in the e2e (the served app,
  `scripts/serve.ts`, does not).
- `tests/source-answers.spec.ts` — the order itself, every arrival order of
  the same answers, the kept source, the counts, the language label and
  `withLanguages`.
