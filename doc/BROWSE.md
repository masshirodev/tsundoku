# Browsing sources

BROWSE is where a series is found without knowing its title: a source's
popular and latest lists, its own filters, and a search inside it. It is built
on tsundoku's own extension engine ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md),
[`DOWNLOADS.md`](DOWNLOADS.md)), not Suwayomi. Behind it sit the extensions and
repositories that supply the sources, and each source's settings.

## BROWSE

`/browse`. The bar is ← (the library), BROWSE, a hint that opens SEARCH THE
SOURCES ("/ search every source", or "/ search the 6 pinned sources" once any
are pinned), and EXTENSIONS over its count of updates
waiting (MANAGE when there are none, rather than "0 UPDATES"), as QUEUE counts
chapters. First **01 — YOUR SERVERS**, the reader's own OPDS servers
(Komga, Kavita, Calibre-Web), always drawn, with + ADD A SERVER as its last
row ([`OPDS.md`](OPDS.md), "A server reads as a source"). Then the sources,
one list with the kinds as sections: **02 — PINNED** when anything is (what a search of the sources asks by default,
c1142; _A SEARCH ASKS THESE · 6_), then **RECENT** (the last four browsed, any
kind, "MANGA · EN · BROWSED 2 H AGO"), then **MANGA**, **ANIME** and
**NOVELS**, a section only where it has a source. A pinned source stays in its
kind's section too, marked, so a kind's list is whole. Read from tsundoku's own tables, so it draws while
the engine is down. The sections are the source families (Mihon's, Aniyomi's,
LNReader's), each the kind its family names a row by (`SOURCE_KINDS` in
`src/lib/library/kinds.ts`), not a list of kind names. NOVELS is numbered after
the others like any section.

**PIN.** Every row but a failed one has a PIN cell right of its link, behind
its own hairline, so a tap on the name still opens the source: 104 px wide on a
tablet, 76 on a phone, two stops on a TV (→ reaches PIN, OK toggles it, and
the focus stays on PIN as BROWSE draws again, `tests/tv-browse-focus.e2e.ts`).
Pinned is a filled accent square and PINNED in ink; unpinned an outlined square
and PIN in `--text-2`. It posts `?/pin` and BROWSE draws again where it was. A
source's page has the same PIN in its bar before SETTINGS (in the POPULAR ·
LATEST row on a phone), and a pinned one says _PINNED · A SEARCH OF THE SOURCES
ASKS IT · 5 PINNED · 4 OF THEM MANGA_ under the bar. Its settings have it as the
first row of 01 — IN TSUNDOKU. What a pin changes is the search
([`DOWNLOADS.md`](DOWNLOADS.md), "Which of them a search asks first"). While
SELECT is on, no row has a PIN cell.

**The KIND band.** Under the bar, the library's band over the sources: **KIND
· ALL n · MANGA n · ANIME n · …**, `?kind=<kind>` in the URL, sticky under the
bar as the library's is. A cell counts sources, as reveal lets them be seen. A
source's kind is its own, the one SEARCH THE SOURCES asks (`kindOfSource`: the
kind set on its settings page, else its family's), so a Mihon source marked
MANHWA is under MANHWA and an Aniyomi one marked SHOWS under SHOWS, while the
sections stay the families. A kind narrows RECENT and every section to the
sources serving it; ALL is the whole list. A word that names no kind a source
here serves is ALL (`kindAsked`, shared with SEARCH THE SOURCES' band), never a
band with nothing under it. With one kind or none to tell apart the band isn't
drawn. The phone drops the KIND label for room, as the library does. It is
neither pinned with a shelf's name nor carries FILTER: BROWSE has neither.
`tests/browse-anime.e2e.ts` holds it.

**Which sources.** Those in the chosen languages (the `browse_languages`
setting; SETTINGS › 07 — BROWSE › LANGUAGES), an
extension's `all`/`multi` sources, and any other the library reads from (a
series from MangaDex's French source keeps that one listed). Listing every
language would be forty-odd rows of MangaDex. **An extension with no source
in those languages shows all of them**: it was installed on purpose, and an
installed source missing from BROWSE reads as broken. Where an extension has
more than one source listed, each says its language: "MangaDex · EN".

**The first languages** are the device's plus `en`, written once on the
install's first visit to BROWSE or EXTENSIONS (GET STARTED's repository step
lands on EXTENSIONS) if the setting was never chosen (`seedBrowseLanguages`,
`src/lib/server/settings.ts`, called by both loads before anything reads the
languages, so AVAILABLE's first list is filtered by them). The device's language
is read in [`I18N.md`](I18N.md)'s order: its APP LANGUAGE, else the best tag of
its browser's `Accept-Language`. In the web edition it is the tab's own list
(`navigator.languages`, relayed as `x-tsundoku-languages`), the one its app
language follows, and never the relayed `Accept-Language`, which each
browser's service worker sends its own way (`browserLanguages`,
`src/lib/i18n/locale.ts`). The tag is lowercased and, when it has a
region, brings its primary language too, since one source says `pt-BR` and
another `pt`; an English tag is `en` alone; `en` comes last. So a Brazilian
browser writes `pt-br,pt,en`, a Spanish one `es-419,es,en`, a Japanese one
`ja-jp,ja,en`, and an English one, or none, `en`. The setting is the
install's, not the device's: whichever device opens BROWSE first (the PC, a
paired phone, a TV) decides it, and every later visit and device reads what
it wrote, until SETTINGS changes it. Before any visit it reads `en`, and so do
SETTINGS and AVAILABLE. An install from before migration 85 that never chose
keeps `en,ja`, the old default, which the rung wrote as its choice; a fresh
database climbs the same rung and writes nothing.

**A row** is the extension's icon, the source's name and a line: its language
and how many series the library has from it, as reveal lets you see them
("41 SERIES HERE"; inside reveal, "126 SERIES HERE, 112 HIDDEN"). A source the
engine refused is drawn as a failed row (a 3px ink rule on the left, the reason
in a word, "FAILED TO LOAD · PROTOBUF · TRY AGAIN IN EXTENSIONS") and leads to
EXTENSIONS rather than to a page that can't answer. A mostly-hidden source,
and one whose own HIDDEN SOURCE switch is on ("A source's own switches",
below), is only listed inside reveal, with HIDDEN on its icon.

**Icons** come through `/api/browse/icon/<package>`: the server fetches the
repository's icon once, keeps it beside the APKs as an 80px WebP
(`<ENGINE_STORE>/icons`), and serves it from then on, so the viewer's browser
never asks the repository's host, and a repository that dies keeps its
icons. An extension whose every source is mostly hidden (or switched to
HIDDEN SOURCE) answers 404 outside reveal.

A row asks for its icon only once it comes within 400px of the screen
(`use:onScreen`, `src/lib/on-screen.ts`); until then it shows its hue's
placeholder. A big repository lists 800 rows and more, and asking for every
icon at once held up everything else the server answers: in the web edition
the tab's own server took them in turn, and 150 icons kept a navigation, an
INSTALL and SAVE A REPORT waiting half a minute and more (c1149). The web edition's
server also lets a page's own data through before pictures, at most four of
which run at once (doc/WEB-EDITION.md, "Pages before pictures").

**RECENT** is migration 42's `browse_recent` table, a row a source, moved to
now on each visit to its page; a visit in incognito leaves nothing. Who may see
a row is decided when it's read, so a hidden source browsed inside reveal is
only in RECENT inside reveal. Its times are the app's own (`ago()`, as
TRACKING uses it: "BROWSED 2 H AGO").

**RECENT folds.** Its label is a toggle: `01 — RECENT · LAST BROWSED  HIDE ↑`,
and folded `01 — RECENT · 4 RECENT SHOW ↓`, so a folded RECENT still says how
many. Open by default, remembered for the device in one localStorage key,
`tsundoku:browse-recent` (`folded`, or nothing;
`src/lib/library/browse-recent.ts`). The series screen's DETAILS fold is the
idiom, but DETAILS is closed by default, so its server draws the default and
only an opened device changes once the page runs. RECENT is open by default,
and a device that folded it must not see it open and then shut on every load.
So BROWSE's `<head>` carries a few bytes of script (`PREPAINT`) that the
browser runs before it parses the body on a document load (a reload, a
bookmark, a new tab): it marks `<html>` with `data-recent-folded` when the key
says folded, and the stylesheet folds the rows and swaps the label's words from
that mark, so the server's open markup is painted folded from the first frame.
An arrival inside the app runs no head script (an inserted script is inert)
and needs none: the page reads the key as it mounts, before the frame is
painted, and puts the mark in step (another tab may have changed the key since
this document's head ran); the toggle keeps the mark in step too. Without
script nothing folds and the toggle's words are not drawn (a `<noscript>`
rule). The label is a button, one stop on a TV, and OK toggles it; folded, its
rows are not stops. **Its accessible name is what it draws**:
`01 — RECENT LAST BROWSED HIDE ↑` open, `01 — RECENT 4 RECENT SHOW ↓` folded
(`aria-expanded` says which too). The half not drawn is `display: none` and
out of the name, so a voice user's "click show" finds it (WCAG 2.5.3, label in
name). It was a fixed `01 — RECENT · LAST BROWSED` until 2026-11-24, to keep
HIDE and SHOW out of other locators' reach; every browse locator for those is
scoped or exact, which the browse specs that use them confirmed. MANGA, ANIME and NOVELS do not fold: theirs would cost a key
each and a rule for a section that is most of the screen. Tested in
`tests/browse-recent.e2e.ts` (fold, reload, unfold, the first paint with the
app's script blocked, arrivals inside the app, another tab's change),
`tests/tv-browse-recent.e2e.ts` and `tests/browse-recent-domain.spec.ts`.

**The ways in.** A BROWSE cell on the library's tablet bar, before QUEUE;
BROWSE in the desktop sidebar's foot, under HISTORY, with the update count
("5 ↑"); and the empty search, which offers it first: BROWSE A SOURCE with the
last three, then ALL SOURCES · BROWSE with the number of sources. The phone's
bar has no room for a BROWSE cell, so the empty search is its way in; the
offer is on every device, since it costs nothing elsewhere and keeps the empty
search from being empty.

ADDED TO THE LIBRARY, AND HIDDEN and CONCEAL's band carry a ✕ that clears them
from the URL; a source not answering does not ([`BANDS.md`](BANDS.md)).

### Commands in every top search bar

Every bar that draws a leading `/` as its prompt runs the library's commands,
not only `/search`: SEARCH THE SOURCES (`/downloads/search`), a source's own
search, and EXTENSIONS' AVAILABLE search. `parseBar`
(`src/lib/library/search.ts`) is the one parser: a command or a page
(`/settings`, `/help`, `/highlights`, and their words; `/configuracoes`,
`/ajuda` and `/destaques` are the same pages in every language, while
`/reveal`, `/hide` and `/lock` have no Portuguese word, so reveal stays one
exact English command away) is that, a `/`-led
string that names neither is `unknown` and is said plainly, and everything else
is the bar's own filter. `runSearchCommand` (`src/lib/library/commands.ts`)
posts a command to `/api/command`, which calls the same `runCommand` the
library's `?/command` does. A refusal is shown by the bar and its list does not
change. A TV has no fingerprint and no screen lock, so it refuses `/reveal`
from every bar in `/search`'s own words ("NOT ON A TV · TURN REVEAL ON FROM THE
COMPUTER"), before anything is asked of the server, and no bar turns reveal on
there (`doc/TV.md`). A command that runs leaves the screen where it was and
re-reads its loads (the reveal or incognito band appears); `/settings`, `/help`
and `/highlights` open their page (`/highlights lamp` with the word in its
search), and `/lock`, `/unlock` and, behind the fingerprint gate, `/reveal`
open `/search?q=…`, since the device prompt is that screen's. A gated
`/reveal` then ends where `/search`'s own does, on the library, because the
ceremony's last step is that navigation: unlike the plain `/reveal`, it does
not return to the bar's screen. The `go` intent travels in history state, not
the URL, and `/search` submits on arrival only for those three, and only when
the state carries it: a typed or shared `?go=1` link is taken off the URL and
runs nothing, `/search?q=%2Freveal&go=1` included. The state is emptied before
the command is submitted, so the entry cannot run it twice: a back or forward
onto it, or a reload, asks nothing; only a new key press does. A press counts
once. `runSearchCommand` runs one command at a time across the bars, so a
second Enter while one is running sends nothing and pushes no second entry
holding the intent (an unknown command and a TV's refusal still say so, since
neither asks anything, and keep saying so after the running command's answer
lands: each bar's note belongs to the latest press, which the earlier answer
never clears). On `/search`, a press while the device prompt is
waiting starts no second ceremony, and an options request that fails, or does
not answer within 8 s (`OPTIONS_WAIT_MS`), ends the wait as NOT UNLOCKED (NOT
ENROLLED for `/lock`), so the next press can try again.

## A source's page

`/browse/<source id>`. The bar is ← (BROWSE, or the preview or series a tag
was tapped on: "Arriving from a tag"), the source's name and kind, a field
that searches this source with its filters, and SETTINGS. It stays at the
window's top on every device, the desktop included, as BROWSE's own bar and EXTENSIONS' do,
and a screen down the grid BACK TO TOP ↑ is in the corner (doc/LIBRARY.md),
except while selecting or with FILTER open. Under it,
POPULAR, LATEST (only where the source has it: `supportLatestManga`) and,
once filters are applied or a search is typed, FILTERED (SEARCH for a
search), with FILTER pinned at the right end, counting the choices that
differ from the source's own; the FILTERED tab itself carries no number. Then
the library's grid, at the library's `--grid-cols` for the width: six columns
on the tablet, three on the phone. The grid's rules are drawn by each tile
into the gap rather than by the grid's background, so a short last row ends in
page, not grey, with no filler cells (the library counts filler cells in
script; this page draws without it).

**The URL is the page.** `tab` (popular, latest, filtered), `pages` (how many
are loaded), `q` (a search in this source, answered as a filtered list), the
panel's choices as `f*` keys, and `panel=1` / `find=1` for the two things
script would otherwise toggle. So back, a reload and a shared link all land
where they were.

**It scrolls on.** As MORE ↓ comes within a screen of view, the next page is
asked for and added, and the URL's `pages` moves with it (a replaced history
entry, so back leaves the list rather than stepping through its pages).
**It keeps on while the end is in reach.** An `IntersectionObserver` speaks
only on a change, and on a short page or a tall screen the MORE row is still
in view when the next page lands, so the list would stop at its second page.
The end is therefore measured again whenever the list settles (a page drawn,
the router done) and on scroll, once a frame (`keepOn`, the library's c858
arrangement), and pages keep coming, with no scroll, until the source says
there is no next page or the cap. Never while a page is on its way, while a
way back's outline holds the place (an outline is not an end), or after a
page failed (the band says so, and MORE ↓ asks again). SELECT does not stop
it: a selection is kept by id and outlives MORE.
MORE ↓ is a link to `?pages=N+1`, which renders pages 1 to N+1: the way on
without script, and what back returns to. MORE ↓ and the page-on as the end
nears are one link (`nextPage`), and it keeps the ADDED band's names
(`added`, `series`, `preview`, `queued`, `claim`, below), because the next page
is the same list the band was said over; `new` and `refused` still drop. The label counts what's loaded
("48 SO FAR"), never a total the source doesn't give, and says "MORE AS YOU
SCROLL" only once script runs. At the end of a list the MORE row goes and the
label says "48 IN ALL". Twenty pages at most. **One page at a time**: while
one is asked for, MORE ↓ is dimmed and a click on it does nothing, since
every extra click would only queue more calls at the source. **The next page
adds, it does not redraw** (measured): `pages` is not part of the list's key,
so the answer already drawn stays while the next one is asked for, the tiles
are keyed by their result (`{#each … (h.mangaId)}`), and the source is asked
only for the page that is new (0 calls for pages 1 to N, measured at the
20-page cap). The covers are the browser's own cache, not a second request:
`/api/downloads/engine-image/<token>` sends `private, max-age=86400` and the
token is the engine's, the same one on every draw, so a list drawn again asks
for none of the covers it already showed (measured: 0 of 259). What looks like
"downloading every cover again" is the list being drawn again.

**A way back comes back to the place.** From a preview, by the browser's back,
Android's edge swipe, a TV's BACK or the preview's ←, the list is the one that
was left — `?pages=N`, its tiles in order, and the scroll — with no page asked
of the source again inside the fifteen minutes its answers are kept. Every one
of those is a **popstate** (the preview's ← is a step back in history), which
restores the history entry's own SvelteKit snapshot: the list's key, how many
tiles it had drawn (and whether its MORE ↓ row did) and the scroll (`snapshot`
in `src/routes/browse/[source]/+page.svelte`, the library's arrangement). The
second record the preview's ← once had, as a plain link (`tsundoku.browse-left`),
is retired. With nothing behind the preview (opened at its address), its ←
opens the list at the top.

**What a way back draws is this visit's own answer, never the kept list.** The
answer drawn when the list was left is the list as it was then, and a result
of it may have become a hidden library series since — an ADD on a source that
adds hidden, a HIDE on its own screen, a HIDE on another screen entirely — and
drawing it again, title and cover, until this visit's answer arrives would
break "hidden means hidden" (a result that is a hidden series isn't sent). So a
restore draws **an outline the kept list's size** (`KeptOutline`: as many
empty cells as it had tiles, and its MORE row, no title and no cover), sets the
scroll on it, and this visit's own answer — which the server filtered for this
visit — draws in its place. The outline's cell is sized by Cover's own rules,
copied (`--cover-ratio`, `width: 100%`, and the padding fallback for a browser
without `aspect-ratio`), so it is as tall as a drawn tile on every engine,
the Xiaomi Pad 5's browser included, and follows the ratio if it changes. The page is therefore as tall as the place before
the answer streams in, so the scroll is where it was when the answer lands, and
the next frames of the settle keep it there (two seconds, given up the moment
the reader scrolls or presses). The covers come from the browser's own cache
either way, so nothing is fetched again. A kept answer is also never stale in
any other way — a series added since the capture is not drawn with the old
marks — because none of it is drawn.

**A place is kept once, by the entry's last departure.** SvelteKit writes a
history entry's snapshot on every departure from it (`capture_snapshot`
assigns one value per entry), and a departure before the list is drawn, under
reveal or under incognito captures nothing (`undefined`), which replaces what
the entry kept before. So a reader who comes back, scrolls to the top and
leaves again before the answer is drawn comes back to the top, never to the
older place.

**A way back inside the page holds the place too.** The search in the
sticky bar, a tab or FILTER opens another list of the same source in the same
page, and back from it is a popstate that keeps the component: the list on
screen is then the other one, or nothing once the load's effect has cleared it
(measured: the effect runs first, then the snapshot's `restore`). So
`keepPlace` asks whether the list drawn is **this** list, by its key, not
whether anything has answered yet, and holds the place on the kept outline
until this list's own answer lands; the scroll is settled only once it is this
list that is drawn.

A **reload** uses the URL's pages and the browser's own scroll, because a
snapshot is restored only for a popstate, not while a document boots; a
**forward visit** opens at the top. The key carries reveal and incognito, and a
list drawn under either writes no record at all, so nothing of a revealed list
outlives reveal's end (`doc/PRIVACY.md`).

**A preview loads on tap, not hover.** A preview asks the source for details
and episodes, one call at a time per extension, and the app preloads links
on hover: twenty tiles passed over queued forty calls ahead of the one
opened, which then sat on ASKING THE SOURCE… for 43 s, and stalled MORE
behind them. Tiles and search results set `data-sveltekit-preload-data="tap"`.

**A tile** is the library's (cover, title, a meta line). IN LIBRARY is the
accent badge in the cover's top-right corner, and a tap opens the series;
HIDDEN, top-left, only ever inside reveal. Both are the library's Badge at
12px, the same badge as FAV's in FAV's corner, since one badge size runs across
the app. A twin from another source is the meta line in ink, `SAME TITLE · FROM
ASURA SCANS`, and only of the same kind of source (`libraryIndex`'s
`sameTitle`): a manga matches manga, a novel novels, an anime anime, since an
adaptation under the same name isn't a copy from elsewhere (an anime on an
anime source would otherwise read SAME TITLE · FROM a manga source). A twin is
known by every name a series goes by: its title and the members of its
`alt_titles`, where a rename keeps the old name, so a source still calling a
renamed series by its old name still reads SAME TITLE. The title its source
gives it counts too when the reader took it off that list (`source_title`,
[`SERIES.md`](SERIES.md)). Where one series is
titled so and another only was, the titled one's source is named. Anything
else opens the source's preview (`/downloads/source/<manga>?from=<this
page>`), whose back cell then says BROWSE and returns here.

### One series per source

**ADD adds the series at the source it was pressed at, as a series of its
own.** The same title added from three sources is three series in the library,
each with its own chapters, read marks and downloads; SAME TITLE (above) only
says so, and joining them as editions of one is a later card's (c1228). A
series asked for from a preview (ADD, a BROWSE press, a chapter opened online)
is found by its key alone (`writeSeries`' `asked`, `src/lib/server/import/write.ts`):

- not by a key a MOVE left (`series_former_keys`), which an importer follows
  because a Mihon backup still names the old source ([`MOVE.md`](MOVE.md)):
  the series moved away is one series, and ADD at the old source is another;
- not by chapter URLs another series holds, which an importer follows for a
  book grouped since the last scan ([`BOOKS.md`](BOOKS.md)): two sources
  serving one site's paths (mirrors) list the same URLs.

A download folder of that same source is still adopted (`adoptFolder`, the
importer's own rule: same source, same title), since it is the same series.
ADD again at a source that has the series opens it, never a second one. A
series deleted here comes back the same way ([`DELETING.md`](DELETING.md),
"Adding it back"). `tests/readd-db.spec.ts` and `tests/browse-readd.e2e.ts`
add one title from three sources.

### The add replaces the preview

**+ ADD TO LIBRARY and ADD AND DOWNLOAD end the preview, so they take its
history entry.** Both follow their redirect with `replaceState`
(`settleReplacing`, `src/lib/back.ts`), as an action that ends a screen does:
one swipe back from the new series lands on the catalog it was found in, at
the place kept above, not on the preview a second time. Pushed, it would cost
two swipes, and the second would open a preview of a series that is now in the
library (which redirects to its series). The band's **UNDO** ends the series
in turn, so it replaces the series' entry as well and lands on the preview
with the origin put back (`?from=`): one swipe back from the preview is the
catalog, and the preview's ← says BROWSE ([`SERIES.md`](SERIES.md), "The ADDED
band's place in history"). **Without script** a native POST's 303 is a full
navigation, which no page can replace: ADD and UNDO cost two swipes there.

**The hidden band's UNDO is the same one.** When the ADD hid the series the
band is the source's page's, or BROWSE's once the source is mostly hidden, and
there is no series screen to come back to: its UNDO replaces that landing's
entry too, and hands the preview the catalog the ADD recorded (a `catalog` band
parameter, written by `addedLanding`), so the preview's ← says BROWSE and one
swipe back is the list at the place it was left. Only an ADD the catalog itself
carried records one, so a shared link's preview gets no `from=` from it and ←
still says SOURCES, where the entry was never found
(`src/routes/browse/added.server.ts`, `afterUndo`; `doc/SERIES.md`, "The ADDED
band's place in history").

The preview of a series already in the library redirects to the series (the
load in `src/routes/downloads/source/[id]/+page.server.ts`), so a shared
preview link opens the series.

### A pack of seasons, and an episode only in a season's zip

**A pack of seasons is one listing holding every season's episodes**, such as
"Moonlit Pack (Season 1-3)". The range in its title makes it no one season
(`seasonOfTitle`, `src/lib/import/anime-plan.ts`), so each episode's season
comes from its own name ("Season 2 Ep 20"), and two episodes that share a
number in different seasons stay two rows: S2 · Ep. 20 and S3 · Ep. 20 in the
preview, and four entries in three seasons once added. `tests/browse-anime.e2e.ts`
pins it against the fake engine's pack (`tests/browse-setup.ts`), listed out of
order and numbered within each season. The case adds a new copy of the pack
(`/show/pack/<n>`) each time it is repeated, rather than pressing UNDO, because
UNDO would free the entries' ids for the next ones, and the player keeps an
episode's servers by id for ten minutes (`resolved`,
`src/lib/server/anime/streams.ts`).

**An episode a site has only inside a season's zip**: its extension throws
"Only Zip Pack Available". The words come back in two places.

- **The preview's ▶, ADD and DOWNLOAD.** Movies Mod throws them while it lists
  a show's episodes, when it finds the season pages but no episode on them.
  The presses act on the list the preview showed for ten minutes (`SHOWN_MS`,
  [`ANIME.md`](ANIME.md), "ADD and ▶ act on the list the preview showed");
  after that, or for a preview the source has not just listed, they ask the
  source again and can meet the throw. The action recognises the words
  (`/only zip pack/i` in `src/routes/downloads/source/[id]/+page.server.ts`,
  by their text, never made a kind) and answers 409 with THE SOURCE SAYS IT
  HAS ONLY A SEASON ZIP · NOTHING CHANGED · TRY AGAIN LATER, OR ANOTHER SOURCE,
  the extension's own text kept as `detail`. The band draws that text as
  THE SOURCE SAID: … where every other refusal says NOTHING CHANGED. The case
  "▶ and ADD on a show whose source lists only a season's zip" posts the three
  actions for a fake show whose episode list throws, and submits ▶ as a form
  to see the band.
- **The player**, when a source throws the words for one episode's videos.
  The engine answers the throw with a 500 and its words, and
  `/api/anime/episode/<id>/videos` passes them on as `503 { failed: 'source',
message }`; the case "an episode a site has only as a season's zip" pins
  that. The player knows the words the same way and says ONLY AS A SEASON
  ZIP · NO SERVER TO TRY, with the source's words quoted, where it otherwise
  says NO SERVER ANSWERED. TRY AGAIN and ANOTHER SOURCE stay. The episode
  still counts as one its source sent no video for (NOT JUST THIS EPISODE,
  [`ANIME.md`](ANIME.md), "NO SERVER is remembered"): the source has nothing
  to play, and another may.

The words aren't always true: a site that turns a source away for a moment can
make Movies Mod say this of a show whose episodes it does list, so the band
says it as the source's claim and offers trying again later.
Downloading a season as one archive isn't offered.

### Arriving from a tag

An author, an artist or a genre on a source's preview, and a tag on a library
series (through its sheet, [`SERIES.md`](SERIES.md), the TAGS row), open the
source's page finding it. `src/lib/library/tag-search.ts` builds the address
from the source's own filters, and is pure and tested over the five real
schemas (`tests/tag-search.spec.ts`):

- **A genre or a tag the filters name** -- a tri-state or a checkbox whose
  name is the value's, case and spacing aside ("slice of life" is "Slice of
  Life"), inside a group or not -- is `tab=filtered` with that one included
  (`f<i>.<j>=1`) or ticked. The rest of the form is written out at the
  source's own defaults, because on FILTERED the URL is the whole form: a
  checkbox the source has on would otherwise turn off. A tri-state wins over
  a checkbox of the same name, and the first in the schema's order over a
  second group naming it too. A select, a text or a sort never names a genre.
- **A person** (author, artist, circle) **fills the source's own text filter
  named for them**, on `tab=filtered` with the rest at the source's defaults:
  the first top-level text field whose name, a trailing bracketed note aside,
  folds to the namespace (mangahere's Author and Artist, Weeb Central's
  "Author (Case-sensitive)"; `matchPersonFilter`). Most sources' plain search
  reads titles only, so `q=` finds nothing by an author. A source with no such
  field (three of the five real schemas, and every artist on Weeb Central) is
  still a search for the name.
- **Everything else is a search**, `q=<value>`: a value no filter names, and
  a source with no schema.
- **A genre is drawn as the source spells it**: `Action` and `action` from one
  source are two values, each its own link, searched as it is written; the
  preview does not lowercase the label, which would draw them as `action ·
action`. The list keeps each distinct string once (`distinct`), so a genre
  named twice in the same spelling is one link. The series screen's TAGS row
  draws its values as stored too.
- **One link a person** on the preview (`previewPeople`, `splitPeople`): a
  source's author and artist strings are split as the importer splits them
  into tags (`people`, `src/lib/import/mihon-plan.ts`: commas, `/`, `;` and
  `&`), so each link is a tag its series carries once added. Each name is
  its own link, searched on its own. A part that is only a generational
  suffix ("Jr.", "Sr.", "II", "III", "IV") stays with the name before it, so
  "Tanaka, Jr." is one person, and the importers make it one tag too
  (`people` holds the rule). A name written surname-first ("Oda, Eiichiro")
  cannot be told from two people, and is two links. A name on both lines is
  drawn once, as an author. A library series' person tags were split by the
  importer when they were written, and stored tags are not rewritten, so a
  series whose tags an older importer wrote may still carry `author:Jr.`
  beside `author:Tanaka`.
- **"No schema" is never a kind.** An Aniyomi source answers
  `filterSchemaAnime` (asked under its anime name through `callSource`;
  [`ANIME.md`](ANIME.md)) and an LNReader plugin its own filters
  ([`NOVELS.md`](NOVELS.md)), so every family is asked the same question and a
  tag finds its genre on any of them as on a manga source; an empty schema, or
  a call that failed, is a search.

**The schema never holds a screen, and a link never guesses before it.** It
is a source call (`SLOW_MS`), and calls into one extension run one at a time
(`inLane`, `engine/client.ts`), so neither screen asks for it to paint: the
preview's links and the series sheet's IN <SOURCE> row name the tag, not the
answer, and point at a small server route, `GET /downloads/source/<id>/tag-search`
or `GET /series/<id>/tag-search`, with `?ns=&value=&from=`. That route checks
access as its screen does (the preview: the engine configured and a source
BROWSE lists with this reveal; the series: `tagSourceOf`, which reads the one
series row with the hidden rule), waits for `filterSchema`, and answers 303 to
the address above. A failure, or no answer within `TAG_SCHEMA_WAIT_MS` (20 s,
under the source's own 60), is a search for the value. So the href is the same
from the first paint, with or without script, and a tap made before the filters
have come (a quick tap, or ↓ OK on a TV) still lands on the filter. A link to
the route is a full navigation (`data-sveltekit-reload`); the series sheet
stays open while it waits. **The wait says so**: up to `TAG_SCHEMA_WAIT_MS` on
a cold source, with no loading bar on a TV's WebView, so the link tapped on the
preview is `aria-busy` and underlined, with `FINDING <SOURCE>'S FILTERS… · A
FIRST CALL TAKES UP TO 20 S` under the TAGS row, and the sheet's IN <SOURCE>
row is `aria-busy` with `FINDING <SOURCE>'S FILTERS…` as its second line.
`pageshow` clears both, for BACK from the bfcache. A BACK that is not from the
bfcache draws the page again, so a test of BACK alone would pass with the clear
removed; `tests/browse-tags.e2e.ts` pins each clear with a `pageshow` sent with
`persisted: true` to the page that set the mark, its navigation held.
`filterSchema` keeps the answer per source (`keep`), so after the first tap the
wait is nothing, and the source's page answers from the same cache.

**Back returns to where the tag was.** The link carries `from=` with the
preview's or the series' own address, query included, and the source page's
← goes there (`backOrigin`: only `/downloads/source/<id>` and `/series/<id>`,
never another host or screen, as `sourceOrigin` refuses an open redirect).
That ← and the preview's own are back links (`backLink`,
[`NAVIGATION.md`](NAVIGATION.md), "How a back link decides"): one step back in
history when the app is behind, the address `from=` names, in place of the
entry, when nothing is. They were plain links once, on purpose: a source's
list and its tag search share the path `/browse/<id>`, so a back link's path
match stepped onto the tag search the reader came through, and the two ←s
alternated between it and the preview for good; and a tag page is a whole page
load (its `tag-search` route is a server's), where the app's history notes
began again. What replaced that: a ← no longer matches a path, it takes the
one step the browser's back would; and a whole page load the app sent notes
the entry behind it, from the referrer, so the step back from a tag page is
the preview or series it was opened from. With nothing behind (a tag search
opened directly), each ← opens its address in place rather than on top, so no
two of them can open each other.

What `from=` and `keepOrigin` still do: name that address, and with it the
←'s words. One step back may not be the screen the ← names (after POPULAR →
LATEST, it is POPULAR), and then the ← says "Back" (its `aria-label`); its
name stays for a step that lands on that screen, and for the address.

The way back from a preview is a popstate, so the **place** comes back from the
catalog's snapshot (above) and the tile's focus from the root layout's
`restoreFocus`, which reads the `data-focus-id` `saveFocus` noted for that URL;
a list left by touch or mouse saved none, and one left by a key from something
with no id forgot what an earlier visit noted. The tabs and FILTER carry ids
too (`catalog-popular`, `catalog-latest`, `catalog-filter`): FILTER's panel is
a URL of its own (`panel=1`), and BACK from it puts the pad back on FILTER, not
on a tile an earlier preview was left from. The tile is waited for while this visit's
answer comes: the server keeps a list's answer for fifteen minutes, and past
that the way back asks the source again, which a slow site answers in seconds.
`restoreFocus` looks for it for up to 60 s (the engine's limit on a list, after
which the answer is a failure and there is no tile), and the reader's first
key, tap, wheel or touch ends the wait. An in-library tile opens its series
with this list as its `from=`, and the series' ← is one step back, so that way
back holds the tile too. The record the catalog once kept for
the preview's plain ← (`tsundoku.browse-left`) is retired: nothing writes or
reads it. A forward visit starts at the top with no tile held, and a reload
puts no tile back either (its scroll is the browser's own, SvelteKit restoring
it); neither is a way back.

**Every way to another list of the same source keeps the origin**: POPULAR and
LATEST, the search field (a hidden `from`), FILTER's APPLY (a hidden `from`)
and RESET, paging and the panel's toggle (`link()` keeps every parameter), and
SETTINGS, whose ← and rows carry it back (`keepOrigin`, tag-search.ts). Only
the value `backOrigin` accepted is carried, never the raw parameter.
`tests/browse-tags.e2e.ts` walks every one of those ways; LATEST is tapped in
`tests/browse-flow.e2e.ts`, whose source has a latest list.

### Filters

The engine describes a source's filters as a typed list (`filterSchemaManga`,
the engine fork's; [`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "API
reference"). `src/lib/library/browse-filters.ts` is the whole of the logic,
pure and tested over five real sources' schemas
(`tests/fixtures/filters/`): it cleans the schema (anything malformed is
dropped rather than drawn wrong), reads the panel's choices from the URL,
writes them back, counts what differs, and turns them into the `filterList`
getSearchManga reads.

| Type      | Drawn as                                                    | In the URL                    |
| --------- | ----------------------------------------------------------- | ----------------------------- |
| select    | cells, the chosen one inverted                              | `f<i>=<index>`                |
| sort      | cells plus ↓ ↑                                              | `f<i>=<index>`, `f<i>.o=a\|d` |
| checkbox  | a ✓ box in a cell                                           | `f<i>=1` when on              |
| tri-state | a chip: `+` in accent includes, `−` struck through excludes | `f<i>.<j>=0\|1\|2`            |
| text      | a field                                                     | `f<i>=<text>`                 |
| group     | the row's label; its children as above                      | the children's keys           |
| header    | a sub-label                                                 | none                          |
| separator | a rule                                                      | none                          |

A sort's order is two cells, ↓ and ↑, rather than one cell that flips, since
flipping takes script and the panel works without. A top-level checkbox has no
row label: a source gives a checkbox only its own name, so the label column
stays empty and the box carries the name. A group of selects (MangaDex's "Tags
mode": included and excluded) is a row per select.

**Filters wait for APPLY** (unlike the library's, which apply as they're
touched: here every change would ask the site again). The panel is a GET
form; its count of choices updates as they change; APPLY lands on FILTERED.
RESET is a link to the source's own choices, CANCEL closes the panel.

On the FILTERED tab the URL is the whole form, so a checkbox it doesn't name
is off (an unticked box sends nothing), and anything else it doesn't name
keeps the source's default. Selects, sorts and checkboxes are radio and
check inputs drawn as cells through `:has(:checked)`, so they work without
script; a tri-state is three radio cells (· + −) without script and one chip
that cycles with it. With more than thirty tags, a TAGS row finds among them
(script only).

A novel source's search box doesn't offer "with its filters": LNReader's search
takes none ([`NOVELS.md`](NOVELS.md)).

### Waiting, and without script

Everything the source has to answer comes as one streamed promise (a
`Settled`, which never rejects, `src/lib/library/settled.ts`), so the bar and
tabs draw at once and a slow site fills in after, over the grid's loading
outline.

**Streamed data needs script,** in SvelteKit's own words ("Streaming data will
only work when JavaScript is enabled"), and Svelte's server render draws an
`{#await}`'s pending branch even for a promise already settled. So the app
sets a `tsundoku_js` cookie once its script runs (`routes/+layout.svelte`;
`SCRIPT_COOKIE` in `server/prefs.ts`), and a request without it gets its
answer awaited on the server and handed over as a value: the page arrives
complete, only later. A first visit with script waits once, the same way.

### While the engine starts

The web edition's engine runs in the tab and starts again on every visit
([`WEB-EDITION.md`](WEB-EDITION.md), "The engine"). A page that waits for it
says so (`EngineStarting`, handoff `web-edition-states`, the Engine boards):
a band with the step, the seconds since the start began and what a start
takes, over a three-part meter.

| Step                               | The engine                               |
| ---------------------------------- | ---------------------------------------- |
| `1 OF 3 · LOADING THE ENGINE`      | CheerpJ's runtime is loading             |
| `2 OF 3 · THE EXTENSION'S CLASSES` | the engine's own classes are             |
| `3 OF 3 · THE FIRST CALL`          | ready, and this page asked before it was |

- **Who knows.** The tab that leads starts the engine, and another tab's
  sources wait on it all the same, so the leader says each change to every tab
  and answers one that asks on opening (`engineBoard`,
  `src/lib/web/engine-state.ts`, over a BroadcastChannel). A tab that takes the
  lead says at once that it has no word yet. The screens read it through
  `engineState` and `SourceWait` (`engine-state.svelte.ts`). Before the first
  word, off, failed, or ready before the page asked, they say what they say
  everywhere. Inside the Android app the engine is ready from the start.
- **A source's page** has the band above its tabs and `WAITING FOR THE ENGINE`
  at the label's right, in place of STILL ASKING and ASKING <NAME>. At step 3
  a site's check is named instead. A novel source doesn't wait for the engine.
- **SEARCH THE SOURCES** draws each of the engine's sources as a section of its
  own, waiting, over one row of the grid in outline. Once the engine is up they
  answer one by one, and the `N STILL ASKING` line counts them as ever.
- **A preview** has the band, its buttons dim and its chapters in outline.
- **BROWSE doesn't wait.** The app's questions about the engine itself (its
  checks, whether it runs WebViews) fail at once while it starts.

**What it said last time** is drawn meanwhile (`kept-answers.ts`, the
`kept_answers` table): page 1 of POPULAR and of LATEST, marked `FROM YOUR LAST
VISIT`, and a preview's title. The visit's own answer replaces it, and a
failure does too.

- **Kept:** the source's own rows (address, title, author, status), never a
  search, a filtered list, a page past the first or a cover, whose address is
  the engine's to answer. At most 60 lists and 200 titles, the oldest going
  first.
- **Drawn through today's rules:** the rows become results when they are drawn,
  so a series hidden since is left out, and one added says IN LIBRARY. They are
  read only after the page's own checks, so a hidden source's are never.
- **Only to look at:** the kept list is not `shown`. It has no MORE ↓, gives
  way to the outline while selecting, and a way back's outline wins over it,
  since that holds the place.
- **Incognito** may draw what another visit kept, and keeps nothing.
- **Gone** when the source's settings change (a hash of them is part of the
  row), and with the extension: an install, an update and a removal take its
  sources' rows, and these go with them. A preview's title goes when its
  record is forgotten, by FORGET or the prune (`forgetTitle`, called from
  `forgetRecord`): it is kept under the result's id, whose URL carries the
  source's memo, so it is matched by the series' key, made without it.
- **An empty list is kept too**, so it replaces an older one the source no
  longer gives; it is drawn as the outline under `WAITING FOR THE ENGINE`,
  never as `FROM YOUR LAST VISIT`, and so is a kept list whose every row is
  hidden now.
- **SEARCH THE SOURCES** draws each source still waiting for the engine as its
  own numbered row; with ASK THEM pressed, the second section's go on from
  the first's numbers.

Only the web edition in a tab keeps any: the routes decide (`edition()`), and
the table stays empty everywhere else.

### What it costs the site

`src/lib/server/engine/browse.ts` asks a source one page at a time and keeps
each answer fifteen minutes (three hundred at most), keyed by the source, its
settings (a setting can change what a source lists) and the question. So
MORE asks only for the new page, and back or a reload asks for nothing. A
failure isn't kept.

Covers come through `/api/downloads/engine-image`, which sends the library's
400px WebP thumbnail rather than the source's bytes: MangaDex's default sends
its original scans, up to 2.8 MB a cover (measured), and a page of the grid
asks for twenty.

### Hidden means hidden

A source whose series here are mostly hidden ([`PRIVACY.md`](PRIVACY.md)), or
whose own HIDDEN SOURCE switch is on, answers 404 with reveal off, and so does
a preview of one of its series, its settings, and a tag's search on it. Both
are one field, `BrowseSource.mostlyHidden` (with `hiddenSource` saying which),
so every place that asks it (BROWSE, RECENT, EXTENSIONS, the icons,
`/search`'s list, the check's poll) closes for both. EXTENSIONS asks it for
LNReader's plugins too, whose own lists (`pluginView`, `pluginsAvailable`)
list every plugin: the route filters them through `pluginsHidden`,
`pluginsShown` and `novelsAvailable` (`src/lib/server/engine/manage.ts`), so a
hidden plugin is not on INSTALLED, not in its count, not in UPDATE ALL and not
on AVAILABLE's NOVELS tab outside reveal. A result that is a hidden series
isn't sent. Counts are what reveal lets the viewer see: a shown plugin's "N
SERIES HERE" on INSTALLED counts only its visible series outside reveal, and
inside reveal says how many are hidden ("2 SERIES HERE, 1 HIDDEN"), as a Mihon
package's does (`pluginView(reveal)`). These read the app's database:
`novelsAvailable` takes no `db`, since `pluginsHidden` would then read the
switches from another one. A twin of a series from such a source is still
SAME TITLE IN LIBRARY (the series is visible), but the source isn't named:
"FROM <SOURCE>" would say what reveal hides. SEARCH THE SOURCES follows the
same rule (`libraryIndex().nameable`).

### SELECT in a catalog

**SELECT** on a source's page ticks as many results as wanted while browsing,
then adds them to the library, and downloads them, in one press.

**Starting and ending.** SELECT is a cell in the source page's bar, before
SETTINGS (after `/` on a phone, where SETTINGS then says SET.). It needs
script, so it is drawn once the page runs, and a TV draws none (the
`(pointer: none)` query). Selecting turns the bar inverse: `✕ · N SELECTED ·
SHOW · / SEARCH <SOURCE> TO TICK` (`/` alone on a phone), with `· 2 SOURCES`
beside the count on a tablet and a desktop once two sources are ticked.
SETTINGS is left out while selecting (its switches, HIDDEN SOURCE and ADDED
HIDDEN, change what a press would do), and the source's name moves to the head
of the tab row (`IN MANGADEX · MANGA · EN`; the name alone on a phone). There
is **no SELECT ALL**: a catalog has no end ("never a total the source doesn't
give"), and every tick is a request at the press. SELECT ends on ✕, on Escape
once no sheet and no FILTER panel is open (those close first), on a press, on
a reload, on reveal turning on or off, and on leaving the browse world (the
library, a series, settings, a source's SETTINGS, the queue). Escape is the
one difference from the library's SELECT, which stays on through Escape.

**A tap ticks, and opens nothing.** A tile becomes a button
(`aria-pressed`): an empty box top-left (GROUP's check, where HIDDEN would
be), filled accent once ticked, and the cover's 3px select ring. So selecting
asks the site nothing until the press. **A long press** (or a right-click)
opens the preview in this tab, and its ← comes back still selecting.

**What can be ticked** is only what the press could add (`tickable`,
`src/lib/library/browse-select.ts`): **IN LIBRARY** (and, inside reveal, IN
LIBRARY + HIDDEN) is dimmed to 0.4 with no box, its badge kept, and takes no
tap; **ADDING**, a series being added right now, is the same with the ink
ADDING badge in IN LIBRARY's corner. **SAME TITLE · FROM …** is tickable (it is
another source's copy, which may be wanted), and the bulk bar counts it.
A result is ADDING while this tab's press still has it to add, or while any
add of it is running on the server: `addToLibrary` (`server/downloads.ts`)
marks its result for as long as the add runs (`whileAdding`,
`server/engine/adding.ts`), so a preview's ADD in another tab shows too, and
`shelf` says so on each answer (`SearchHit.adding`). Outside SELECT the page
draws no ADDING and is otherwise the same.

**The lists stay live.** POPULAR, LATEST, FILTERED, FILTER (the panel and
APPLY), the source's own search and MORE all keep working while selecting, and
the ticks stay through them; a ticked series the list on screen doesn't draw is
still held, and SHOW lists it. **A tag's arrival** keeps it too: a tag on the
preview is a document load (`data-sveltekit-reload`, since `tag-search` is a
server route), which would end a selection held in the tab's memory, so while
selecting the preview asks `tag-search` for the address
(`accept: application/json`, answered `{ to }`) and goes there inside the app.
**Other sources and BROWSE** keep it as well: BROWSE draws the selecting bar
(with no search hint, since BROWSE has no one source to search), and each
source row says how many of its series are ticked (`MANGA · EN · 9 TICKED`, in
ink). The selecting bar has no ←: BROWSE is reached by the browser's or the
phone's back, and a source opens still selecting.

**Where a selection lives.** In this tab's memory and nowhere else: never the
URL (a link or a new tab must not arrive selecting) and never history state (a
reload ends it). That is the library's idiom (`carrySelection` /
`takeCarried`, `src/lib/library/selection.ts`), held here once, in one module
(`browseSelection`, `src/lib/library/browse-selection.svelte.ts`), rather than
handed from screen to screen: the selection lasts across three screens (BROWSE,
every source's page and a preview) and a run outlives each of them. Each screen
of the browse world ends it from its `beforeNavigate` when the navigation
leaves the world (`follow`, `BROWSE_WORLD`), and a reload needs nothing, since
the module's memory does not survive one. Only the browser writes it; on the
server the module is shared by every request, so every write refuses to run
there. Each tick keeps its facts when it is ticked (`Tick`: title, cover, the
source and its ADDED HIDDEN switch, SAME TITLE, and where it was ticked), as
the library's `Picked` does, so SHOW and the bulk bar never read them off the
tiles on screen.

**SHOW** (`TickSheet.svelte`) lists the whole selection grouped by source,
each group in the order it was ticked, with what the list on screen doesn't
draw counted in the group's head (`4 NOT IN THE LIST YOU ARE ON`). A row's box
unticks it and a second tap puts it back; rows stay until the sheet closes.
A row says where it was ticked: `TICKED IN POPULAR`, `TICKED IN LATEST`,
`TICKED IN SEARCH "solo"`, `TICKED IN GENRE: ACTION` (a filtered list whose one
change from the source's own choices is an included tri-state or a ticked
checkbox: a tag's arrival, `oneTag`), else `TICKED IN FILTERED`.

**The bulk bar** (`PressBar.svelte`) is a line, then three cells: **ADD TO
LIBRARY** (`9 SERIES · NOTHING DOWNLOADS`), **ADD + FIRST 10 EACH** (accent,
the common case; `UP TO 90 CHAPTERS`, chapters and episodes counted apart) and
**ADD + ALL**, which asks first. These are the preview's ADD and its two
DOWNLOAD cells, for many; FIRST 10, not NEXT 10, since nothing of a catalog's
series is on disk yet ([`DOWNLOADS.md`](DOWNLOADS.md)). The line counts what
the press will do (`pressLine`): `14 TO ADD`, the kinds when there are two or
more, each source's count with two sources, `1 HAS A TWIN IN LIBRARY`, `WEEB
CENTRAL ADDS ITS 3 HIDDEN` for a source whose ADDED HIDDEN switch is on, and
the ticks the list on screen does not draw (`4 OF THEM TICKED IN LATEST`); at
its right end the one source's name, or `2 SOURCES`. A phone's line says less
(`9 TO ADD · 1 TWIN IN LIBRARY`, `1 SOURCE`) and its cells are `ADD`, `ADD +
10`, `ADD + ALL`. With nothing ticked the cells are dimmed and the line says `A
TAP ON A TILE TICKS IT`. Nothing else belongs in it: FAV, RATE, GROUP, HIDE,
DELETE, REFRESH and FOLLOW act on series already in the library, whose own
SELECT does them once they are added.

**ADD + ALL asks with a plain sheet**: `ADD 9 SERIES AND DOWNLOAD EVERY
CHAPTER?`, what ALL queues (every chapter or episode, never one already read,
nothing twice), and that the count is known only as each series is asked;
CANCEL and `ADD 9 + ALL`. It gives no totals and no size: counting would ask
every series' details before the press, which is the press's own work, so it
would be done twice. ADD and ADD + FIRST 10 EACH ask nothing first.

### The press

**One press, one run, a lane per source** (`runLanes`,
`src/lib/library/browse-press.ts`): every source's series are asked at once
across sources, one at a time within a source, in the order they were ticked,
so a slow site doesn't hold a quick one up and no site is asked twice at once
by a press. Each series is one request to `POST /api/browse/press`
(`pressOne`, `src/lib/server/browse-press.ts`), which:

- checks again **now**: a series IN LIBRARY since it was ticked (another tab, a
  preview) is skipped, and so is one another request is adding; both are said
  in the result (`2 SKIPPED · 1 WAS IN THE LIBRARY BY THEN · 1 WAS ALREADY
BEING ADDED`). A stale tick that became a hidden series (added hidden from
  another tab while reveal is off) is skipped and said as `WAS IN THE LIBRARY
BY THEN` like any other: that title was ticked by the viewer, so the line
  hides nothing they did not already know, and saying nothing would make the
  press's count not add up;
- adds it through the same add as a preview's ADD, `addToLibrary` (the
  families' `addNovel` / `addAnime` / the engine's, `keepOrPromote` within),
  watching whether this add hid it (`addWatchingHidden`);
- for FIRST 10 or ALL, queues it through the queue's own `queueSeries` with
  `next` (what the preview's ADD AND DOWNLOAD's FIRST 10 asks) or `all`. An add
  that stands while the queue doesn't answer is still an add, said as `SOME NOT
QUEUED · DOWNLOADING ISN’T ANSWERING`.

A failed series is asked **once more at the end of its lane**, then left NOT
ADDED with its reason in a word (`REFUSED`, `DID NOT ANSWER`, `IS NOT AT ITS
SOURCE`, `FAILED`). A series its source does not have would answer the same
again, so it is not asked twice. A series deleted here, or one another
source's series shares a title or chapters with, is no reason: the press is an
ADD, which adds both ([`DELETING.md`](DELETING.md), "Adding it back"; "One
series per source", above). **One
press at a time**: while a run is adding, ticking goes on but the bulk bar's
cells wait (`ONE PRESS AT A TIME · THE BAND SAYS WHEN IT ENDS`), since the band
holds one run and a second would replace its band and take its UNDO away.

**One band** (`PressBand.svelte`), under the bar of every browse screen while
this tab has a run: `ADDING 14 SERIES`, an ink progress line, and the lanes
(`MANGADEX 6 OF 9 · ASURA SCANS 2 OF 5`). Then **one result**: `ADDED 14 SERIES
· 140 CHAPTERS QUEUED`, or `ADDED 11 OF 14 · 110 CHAPTERS QUEUED` with `3 NOT
ADDED · ASURA SCANS REFUSED 2 · KAGURABACHI DID NOT ANSWER` and **RETRY 3**,
which asks the failed ones again in their lanes, in the same band. All added,
its line names each source's count and the shelves chosen (`MANGADEX 9 · ASURA
SCANS 5 · ON LATER`). When it ends, the screen's loads are read again, so the
tiles say IN LIBRARY. ✕ closes it, through the double-tap guard every band's ✕
shares ([`BANDS.md`](BANDS.md)): the band sits above the screen's others, so
the next one moves up under the pointer as it goes.

**PUT ON A SHELF** is the ADD band's chips ("Shelves in the ADD band", below),
applied to the whole press, and live from the run's start: a chip chosen while
it runs reaches every series added after it, as well as those already added
(`POST /api/browse/press/shelve`, `shelvePress`, the SHELVES sheet's own
write). It shelves only the press's own series: its id and key still the
ones the press added (`addedHere`), and its ADD still the press's
(`addStands`, the claim below), whatever was downloaded or read since. A
series taken out and ADDed again since, in another tab, is another ADD's and
is skipped, read or downloaded or not, as UNDO counts it gone; one a chapter
landed in since, or read, is still the press's and is shelved, as UNDO counts
it staying. `shelved` counts
the series written, and the band draws nothing for a skipped one. The last
chip chosen on this device is first, as on the ADD band. Like that band, it keeps a shelf it made one only hidden series are on: a
press from a source that adds hidden, with reveal off, can leave a shelf with
only its hidden series on it, which the library then names nowhere, and the
layout read again as the run ends would drop its chip. So the band draws the
layout's shelves plus every shelf it keeps (taken off since or not: nothing
reads the layout again after a chip), each at the place it had in the list
the band last drew (`keptShelves` and `keepPlaces` in `add-shelf.ts`, kept per
run across the browse screens it is drawn on). It keeps every shelf a chip of
this run put on **outside reveal**. A chip tapped **inside reveal** is kept
only when its shelf was **empty at the tap**, by the layout's count as last
read, before the tap (inside reveal, every series in the library is counted,
hidden or not): from then on only the run's own series are on it, which is the
ADD band's own rule ("The band keeps the shelves only its own series is on",
below). A shelf other series were on at the tap is not kept: there the layout
names every shelf, one other hidden series are on among them, and that name
is theirs once reveal is off. When reveal turns off the band's list starts
again from the layout's, so a shelf kept from inside reveal is drawn last.
The band decides when a chip is tapped, and only then: a shelf it keeps stays
kept for the run even if another hidden series lands on it later, where the
ADD band asks who is on a shelf at each load. Tested in
`tests/add-shelf-domain.spec.ts` ("what a press band keeps across its run")
and `tests/browse-select.e2e.ts` ("a press that adds hidden", and "a press
that adds hidden, inside reveal: once reveal is off, a shelf empty at the tap
keeps its chip, and one another hidden series is on is not named").

**One UNDO for the press** (`POST /api/browse/press/undo`, `undoPress`) takes
out every series of it with nothing downloaded or read, and its queued
chapters with it (the queue's rows go with their series), through `undoAdd`.
A series is trusted only while its id and its key are still the ones the press
added (`addedHere`), since an id is reused once its series is gone, and only
while it is still the press's own ADD: each answer of the press carries its
ADD's claim (`claim`: the series' `added_at` and the ADD's own moment,
`add_claim_at`, `addClaimOf`, [`UNDO.md`](UNDO.md)), and UNDO posts it back. A series taken out
and ADDed again since (another tab's UNDO, then its ADD from the same preview,
which gets the same id back) is not the press's: it stays, and is counted with
what was gone already, which the band does not draw; a press has no refusal of
its own to say. UNDO asks first, fresh, whether anything of a series is
downloaded or read, and asks the claim only when nothing is: a series a
chapter landed in since is counted as staying, never as gone. A landing moves
the series' `arrived_at` (NEW's clock), never the claim, so once that
chapter's file is removed (REMOVE DOWNLOADED) the series is the press's to
take out again. Before it
is pressed the band says what it would leave (`UNDO 12`, `2 HAVE A CHAPTER
DOWNLOADED NOW · UNDO LEAVES THOSE 2`; asked when the run ends and every ten
seconds while the band is up, `touchedOf`). `touchedOf` lists only the
press's own series, asked by the claim as the chips ask it: no landing moves
the claim, so a series ADDed again **and** read or downloaded since is
another ADD's, and neither listed nor shelved. UNDO asks the same claim first
and counts such a series `gone` (which the band does not draw), and counts a
listed one as staying, so the band before UNDO and UNDO's answer agree. After
it, the band says what it took and what
stayed (`UNDONE · 12 TAKEN OUT, WITH THEIR 120 QUEUED CHAPTERS`, `2 STAY:
SOMETHING OF THEM IS DOWNLOADED OR READ · THE LIBRARY'S DELETE TAKES THEM
OUT`).

**A tab closed mid-run.** The run belongs to the page, but every series is one
request and one add, so each is either added whole, with its queue, or not
asked at all. The one being asked when the tab closes finishes on the server.
What is lost is the band, its UNDO and its shelves for the series added so far:
they stay in the library, and the library's own SELECT and DELETE take them
out.

### SELECT, hidden, reveal and incognito

- **Reveal off.** A hidden source's page is not found, so nothing of it can be
  ticked; a hidden series in the library is never sent, so no tile is drawn
  for it. No count anywhere says something hidden is held. The server refuses
  a press from a source outside reveal (`IS NOT AT ITS SOURCE`), with one
  exception: a source whose ADDED HIDDEN switch is on (and HIDDEN SOURCE off)
  becomes mostly hidden _by the press itself_ after its first adds, and the
  rest of its lane is still the viewer's own to add (`mayAddFrom`).
- **Inside reveal.** Every source can be ticked, HIDDEN badges as elsewhere,
  and IN LIBRARY + HIDDEN is not tickable. **Reveal turning on or off ends
  SELECT**: a selection never outlives the reveal it was made in. A run started
  inside reveal goes on after it; outside reveal its band counts only what can
  be seen, a run of hidden sources alone draws no band at all, and UNDO there
  takes only what can be seen. The rest waits for reveal.
- **ADDED HIDDEN.** Each series from such a source arrives hidden, as a single
  ADD does, and FIRST 10 queues it. The bar's line says `WEEB CENTRAL ADDS ITS
3 HIDDEN`; the result says `ADDED 14 SERIES · 3 OF THEM HIDDEN`, then `WEEB
CENTRAL ADDS ITS SERIES HIDDEN · 140 CHAPTERS QUEUED · REVEAL SHOWS THEM`,
  or, once the press left the source mostly hidden, `3 OF THEM HIDDEN BY THEIR
SOURCE · THE SOURCE IS HIDDEN WITH THEM · REVEAL SHOWS BOTH`. Inside reveal
  the source is named and the tail goes. UNDO takes them out.
- **Incognito.** Adding and downloading are deliberate edits, like FAV and
  MARK READ, so they go ahead, and a shelf chip and UNDO save.

### A device on the reader's own network (web edition)

When the fetcher refuses a source's request because it reached the reader's
own network (a Komga on the NAS, a redirect to the router), the page draws
that instead of DID NOT ANSWER: for the source's own host, ALLOW
`<host:port>`, which the reader answers in the fetcher's own window, and the
page loads itself again; for a redirect, where it was sent and nothing to
allow; and when several sites answered from one address, a proxy, with ALLOW
for that address. BROWSE shows the proxy too. The self-hosted app never meets
these. [`WEB-EDITION.md`](WEB-EDITION.md), "Where tsundoku meets a refusal".

### What the web edition can't do yet

Of BROWSE's, the tab downloads all the self-hosted app does: manga, novels and
episodes. THIS PHONE (the Android app) lacks one thing, downloading an episode
(`downloadsHere`, `src/lib/web/room.ts`; [`DOWNLOADS.md`](DOWNLOADS.md), "Where
each edition downloads"). It is said where it would have been, in one quiet row
(`NotYet`, `src/lib/components/web/NotYet.svelte`, handoff `web-edition-states`):
a dim label, the line, and the link `IN THE SELF-HOSTED APP ↗` (`SELF-HOSTED ↗`
where the row is narrow). It is a fact, not an error.

- **Downloading an episode on THIS PHONE.** A manga and a novel download there
  as they do anywhere. An anime's preview and series DOWNLOAD rows are the row;
  the series keeps REFRESH, which downloads nothing, and can end a FOLLOW but
  not begin one, since FOLLOW queues what arrives. The bulk bar's DOWNLOAD,
  ALL's question, an episode's ↓ and the end page's DOWNLOAD FIRST 10 for a
  Work's next part that is an anime go, and so do SELECT's ADD + FIRST 10 and
  ADD + ALL once nothing ticked can be kept. DOWNLOADS has the row above a queue
  that holds what an older build put there, so that can still be emptied, and
  would have it where an edition downloads nothing at all, which none does now.

**Novels work in both**, downloaded too, from a source (an LNReader plugin runs
in a browser worker: [`NOVELS.md`](NOVELS.md), "The browser host") and from a
picked folder's EPUB. Two things are said there that the self-hosted app never
says: a tab with no fetcher needs one for any novel source, and a site's browser
check is passed by the reader, not by a solver.

**Episodes play in both**, online ([`ANIME.md`](ANIME.md), "In a tab and on THIS
PHONE", says what each leaves out), and a tab downloads them too. In the player
only MARK IN still says that a thing is the self-hosted app's.

`web/tests/not-yet.e2e.ts` holds one case of what was missing once, an EPUB of
the reader's own folder read with no not-yet row; `web/tests/novels.e2e.ts` the
novels, `web/tests/downloads.e2e.ts` a novel's chapter downloaded and read
offline, and `web/tests/anime.e2e.ts` the episodes. No web case draws the row on
THIS PHONE: `tests/downloads-editions-db.spec.ts` holds which edition queues what.

## A site's check

Some sites sit behind a Cloudflare check, and the engine passes it through
FlareSolverr: the first call takes 20–45 s, and is quick after. The engine
fork records which hosts' checks are being solved and when each last was
(`GET /challenges`, [`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)), and
tsundoku asks (`checkingSince`, through `/api/browse/check/<source>`),
matching a host to a source's site by domain, subdomains included.

**THIS PHONE has no FlareSolverr**: the app passes the check in a WebView, and
shows it when it needs a person ([`ANDROID.md`](ANDROID.md), "A site's browser
check"). The lines below are the same there.

**A novel is named too.** An LNReader plugin's check is solved by the app
itself, since the plugin host refuses local addresses and a solver is one
([`NOVELS.md`](NOVELS.md), "Past a site's bot check"): the novel's site is its
plugin's (`novel_plugins.site`), the app knows while its own solve runs, and
`solvingSince` joins what `/challenges` says, so every line below is there for
a novel exactly as for an extension. The route is asked wherever BROWSE is:
SEARCH THE SOURCES gates its poller on the downloads backend being the engine
at all (without the engine there is no BROWSE, so no novels either), not on
which of the two is answering a check.

- **On a source's page**, while its first answer is coming, the page asks every
  second (`SiteCheck`, `src/lib/site-check.svelte.ts`). If the engine is
  passing the site's check, the band says so at once, rather than after the
  ten seconds the house band waits: "ASURA SCANS · PASSING THE SITE'S BROWSER
  CHECK", how long it has asked, and that a first visit takes 20–45 s; the
  label says WAITING FOR THE SITE over the grid outline. Otherwise the house
  band comes at 10 s ("STILL ASKING …"). At 60 s an extension's call gives up:
  DID NOT ANSWER, with TRY AGAIN (a novel's waits two minutes, since its first
  call may pass a check the app solves). A list already drawn that is asked
  again (a band's ✕, MORE ↓, a reload, once the source's pages are no longer
  kept) and fails keeps its grid, under DID NOT ANSWER · THE LIST BELOW IS WHAT
  IT SENT BEFORE, rather than giving the screen to the failure
  (`tests/browse-flow.e2e.ts`).
- **In SEARCH THE SOURCES**, a source still asking says "BROWSER CHECK · ASKED
  18 S AGO" in its header instead of ASKING.
- **In BROWSE**, a source whose site has needed a check says "FIRST VISIT WAITS
  FOR THE SITE'S CHECK" on its line. The hosts are kept in migration 43's
  `site_checks` table (its own table: a source's rows are rewritten on every
  install), read from the engine whenever a page asks and when BROWSE opens,
  and written directly when the app solves a novel's check.

## Extensions and repositories

`/browse/extensions`, BROWSE's back room, from the EXTENSIONS cell on its bar,
from any failed source's row, and from SETTINGS › 07 — BROWSE's EXTENSIONS row
([`SETTINGS.md`](SETTINGS.md)), whose counts are INSTALLED's own
(`extensionCounts`). Three tabs in the URL (`tab`), every
action a form post, so all of it works without script. The domain is
`src/lib/server/engine/manage.ts` over `extensions.ts`.

**INSTALLED** sorts what needs attention first. **01 — NEEDS A HAND**: an
extension the engine refused (FAILED TO LOAD and the reason in a word, TRY
AGAIN offering the kept APK again) or one no repository lists any more
(OBSOLETE: it still loads and won't update). **02 — UPDATES**, with UPDATE ALL
over the count and NOTHING UPDATES BY ITSELF beside it. **03 — INSTALLED**.
A state is the failed row, a 3px ink rule and the word; no colour is
proposed. A row's line counts its sources as BROWSE shows them ("2 OF 61
SOURCES SHOWN" for MangaDex: the chosen languages) and its series here as
reveal allows; KIND · LANGUAGE names only those languages.

**Updates ask, and can be taken back.** UPDATE (and UPDATE ALL, which reaches
only what's shown, so reveal decides) installs the version the repository
lists now, and the previous one is kept a week: the row offers BACK TO 1.6.2
until then. A source's kept answers are forgotten on either, since what it
lists may have changed.

**An update comes from the repository it was installed from**
(`engine_extensions.repo_id`, read by `listingToInstall` in `extensions.ts`),
and UPDATES offers what that repository lists, never another's newer version:
two repositories sign with two keys, and moving to the other unasked is what
Mihon refuses. A repository that stopped answering is still the one asked
(its listings are kept), so the band says what failed rather than the update
quietly coming from elsewhere; an APK it deleted is asked for again from its
own index only. When it no longer lists the package while another does, the
extension is neither obsolete nor updatable, and UPDATE says
`<REPOSITORY> NO LONGER LISTS <PACKAGE>`. Only one whose repository was
removed updates from any repository that lists it, its APK still checked
against that repository's key. A first INSTALL takes the first repository
that lists the package (one that answers before one that failed, then the
oldest added); choosing between them is not offered yet.

**Removing says what stays** (the app's ConfirmSheet, one fact a line: "41
SERIES HERE COME FROM IT · They stay in the library…", as every irreversible
action asks; `?remove=<package>` so it opens without script): the series that
come from it stay, files and all; its queued chapters leave the queue and its
followed series stop being checked; its settings are kept for a reinstall.
Counts are what reveal lets you see.

### AVAILABLE

**AVAILABLE** is every repository's listings, one tab per source family (MANGA
for Mihon's APKs, ANIME for Aniyomi's, NOVELS for LNReader's plugins; the URL
says `kind=anime` or `kind=novels`) with its count, a search, and FILTER. The
search ignores case and spacing and matches the extension's name or any of its
sources' (`weebcentral` finds Weeb Central). A multi-language extension counts
only its sources in the languages asked. INSTALL is accent; an installed one
says INSTALLED ✓. 150 rows at a time, MORE ↓ for the next.

**Filters** (`src/lib/library/ext-filters.ts`): FILTER opens the library's
filter panel (`ExtFilter.svelte`) rather than a dropdown of its own, every
choice a link in the URL, so it works without script; choosing keeps it open,
DONE closes it, ✕ CLEAR ALL clears it. A tap before the page hydrates keeps
it open, as the library's does (doc/FILTERS.md): the `<details>` is the truth,
read on mount, followed by `toggle` and closed through the element. It does
not use `bind:open`, whose hydration writes `false` back and shuts the panel
under the finger; `tests/browse-extensions.e2e.ts` taps FILTER with the app's
scripts held back.

- **LANGUAGE** (`?lang=en,fr`): several at once, starting from SETTINGS'
  languages (MINE goes back to them) and only for the visit; SETTINGS stays
  the place to change the default. None ticked is every language. "+ 25 IN
  OTHER LANGUAGES · SHOW" under the list says what a search finds elsewhere,
  and shows it.
- **INSTALLED** (ANY, INSTALLED, NOT INSTALLED), **REPOSITORY** (when there are
  two or more), **18+** (ANY, ONLY, NONE; not for novels, which LNReader never
  marks), **IN LIBRARY** (sources with series here, as the viewer may see them).
  REPOSITORY keeps every package the chosen repository lists, though a package
  two repositories list is one row drawn from the first of them (its version
  and sources are that one's): filtering to the second still finds it.

**18+ is listed for everyone, marked.** An extension its repository flags as
adult is listed with its 18+ mark, its icon is served, and the 18+ row filters
it, for anyone. Keiyoushi flags mainstream sites that carry some adult titles,
so leaving flagged extensions out with reveal off would make sites like Weeb
Central unfindable (Keiyoushi's 1,435 read 562 that way). What stays inside
reveal is an extension whose every source here is mostly hidden: hidden means
hidden. BROWSE's own lists and search do not filter on the flag, so an
installed 18+ extension's sources are always there, on GET STARTED's first day
too.

**An untrusted extension is never installed.** An APK not signed by the key
its repository lists is refused before anything is kept, and the page shows
the key it was signed with beside the repository's, both at once. There's no
review step and no install anyway: a tap that runs code signed by an unknown
key is what the check is there to stop.

**An extension whose sources another one has is not installed.** A source id
is one installed extension's: its series (`mihon:<id>:…`), settings and kept
answers follow the id, and a fork that kept its original's name and language
has the original's ids. So INSTALL or UPDATE of a package with a source id
another installed extension holds is refused, by the index's ids before
anything is fetched and by the engine's own after it loads but before
anything is written (its APK is not kept), and the band names the one that
has them: `EXAMPLE A ALREADY HAS ONE OF ITS SOURCES: REMOVE IT FIRST ·
NOTHING CHANGED`, with its package beside the name when the two share it
(`refuseHeldSources` in `extensions.ts`, `SourceHeldError`, a 409). TRY AGAIN,
the other writer of an extension's sources, asks the same and answers the
same band, keeping the words as the row's failure. The first installed keeps
its sources; removing it lets the other in. There's no REPLACE yet. A
database where the second already took them is left as it is: the first's
next UPDATE is then refused, naming the second.

**An APK the repository has replaced is asked for again from its index.** The
listings are read when a repository is added and when REFRESH asks, so they can
be days old, and a repository deletes an APK when it publishes the next
version: MoviesMod's INSTALL, for one, answered
`…/aniyomi-en.moviesmod-v16.4.apk ANSWERED 404` once the repository had moved
to 16.5. So an APK that answers 404 or 410 has its repository's index read
again, once, and the APK it lists now is installed (`install` in
`src/lib/server/engine/extensions.ts`). When the fresh index names the same
file, the band still says which URL answered what; when it no longer lists the
package, it says that. Every refused install, update or repository is also
written to tsundoku.log at WARN, so a REPORT carries the cause after the band
is gone ([`LOGS.md`](LOGS.md)).

**Icons** of available extensions come through the same route as installed
ones, under the same rules: with reveal off one whose every source is mostly
hidden answers 404.

### REPOSITORIES

**REPOSITORIES** adds one by its address, over https; plain http only from
this computer itself (`127.x.x.x`, `localhost`, `[::1]`; `isLoopbackHost`), for
a repository served to the same install. Nothing crosses a network there, and
the transport is not what an install trusts: an APK is kept only when it's
signed by the key the repository lists. A home network's address over http is
still refused. Pasted, it's asked before anything is added (`?add=<address>`):
FOUND · Keiyoushi · 1,435 MANGA EXTENSIONS, and ADD; or NOT A REPOSITORY with
the reason. Before ADD, in the band and in the order the keys and a screen
reader meet it (ADD's `aria-describedby` names it), one line says what adding
trusts: AN EXTENSION IS A PROGRAM · IT CAN READ WHAT THIS APP KEEPS ON THIS
DEVICE, YOUR SIGN-INS TO PAIRED COMPUTERS INCLUDED · ADD ONLY REPOSITORIES YOU
TRUST; for an LNReader repository, A PLUGIN IS A PROGRAM TOO · ITS SANDBOX IS
NOT A WALL, AND IT REACHES THE NETWORK · ADD ONLY REPOSITORIES YOU TRUST (it
runs in a vm context that is not a security boundary, with the network open to
it: [`NOVELS.md`](NOVELS.md), "What it doesn't stop"). It is the band's one
translated line (`repo_trust_extension`, `repo_trust_plugin`), on every edition,
and ADD stays one press. Why it is there: [`ANDROID-EDITION.md`](ANDROID-EDITION.md),
"Trust". A library file that carries repositories adds them without this band:
they are the reader's own list, added (and warned) where it was made. The list shows each with its kind, what it holds, and REMOVE (which
asks, through the sheet, when extensions installed from it would stay
installed without updates). One that stopped answering keeps its row ruled,
STOPPED ANSWERING since a date, with what's installed from it. CHECK NOW, in
the bar, reads every repository again.

**The languages** are a SETTINGS row, 07 — BROWSE · LANGUAGES: a cell per
language the repositories list (most extensions first, twelve at most, EN
and JA always there), toggled one at a time; one always stays.

**The first run.** With no sources BROWSE is 00 — NO SOURCES YET with the
address field, which asks REPOSITORIES what's there, and what each kind of
repository holds: a Mihon one manga, an Aniyomi one anime, an LNReader one
novels. The names Mihon, Aniyomi and LNReader appear there and nowhere else.

### Extensions that need a WebView

Some extensions, manga or anime, run their site in an Android WebView. The
engine gives them a headless Chromium when this install turns its WebView on
([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Cloudflare and WebView";
SETTINGS › 07 — BROWSE › WEBVIEW, [`SETTINGS.md`](SETTINGS.md)). It is off on
every install until turned on, since it runs those sites' scripts in Chromium
111 without a sandbox. The words are `src/lib/webview.ts`'s.

- **The mark.** An installed extension whose code uses a WebView
  (`engine_extensions.webview`, migration 78), and each of its sources on
  BROWSE's list and in RECENT, carry **NEEDS A WEBVIEW** in their line, a
  quiet fact in the line's text-2 like the language beside it, no new colour.
  Where this install can't give it one it is said in words, not as an error:
  **NEEDS A WEBVIEW, WHICH THIS INSTALL HAS TURNED OFF**, or **NEEDS A
  WEBVIEW, WHICH THIS ENGINE CAN'T RUN** on an engine older than the support
  (its `/capabilities` has no `webview`). An OBSOLETE row keeps the mark after
  its repository words. AVAILABLE has no mark: whether an APK uses a WebView
  is known only once it's downloaded.
- **The first download.** The engine fetches Chromium (about 180 MB) the
  first time a WebView extension is loaded. While it comes, EXTENSIONS (where
  one was installed) and a WebView source's page (while it waits) show a
  non-blocking band, **GETTING THE BROWSER THIS SOURCE NEEDS · 40 % OF ABOUT
  180 MB**, asked of `/api/browse/webview` every 2 s
  (`src/lib/webview-watch.svelte.ts`). Nothing is said when it's ready or
  idle. When it failed, the band is **THE BROWSER … DIDN'T START** with the
  engine's error verbatim (it is written for people: "needs an X display ...
  install Xvfb"), and EXTENSIONS' band links to SETTINGS.
- **A failed call.** A WebView extension's error carries the WebView's
  status; while the browser is starting, failed, or off, the source's page
  draws that instead of DID NOT ANSWER and the extension's "timed out"
  (`webviewError` through the page's settled answer, `parseWebViewError`).
  Starting: the first-use line, and no TRY AGAIN, since asking now would
  only wait again; once the watch sees it ready, **THE BROWSER THIS SOURCE
  NEEDS IS READY** with TRY AGAIN. Failed: the engine's words, with TRY
  AGAIN. Off: the mark's words, and SETTINGS › BROWSE › WEBVIEW. The same
  words reach every other place a call's message shows (the queue, the
  player).

### Selecting many at once

**SELECT** is **INSTALLED's**, a cell between the title and CHECK NOW; a TV
draws none, as the library draws none. It is URL state (`?select=1`), and so
is the selection (`pkg=…` once per ticked package), so a reload keeps both and
a no-script press lands with its rows still ticked. A press's ticks travel in
the form's body (the rows' own checkboxes); with script an empty selection
disables the bar's cells, while the server draws them pressable, so a tick can
be pressed before the page hydrates or with no script at all. An empty press
is then refused by the band (`NOTHING TICKED`), and a refused press answers
with the ticks it read, so they come back with its page. AVAILABLE and
REPOSITORIES dim and stop while it runs: leaving the tab would drop the
selection without a word. ✕, BACK and a section's own TICK n / UNTICK n work
without script: TICK n is a GET of the SELECT form, so the boxes ticked by hand
travel with it, and the server adds the section's packages (its own, never
the page's) or takes them off, as the label said, then lands on SELECT's plain
address with every tick, so a reload does not press it again. Its address
carries one `pkg` per ticked row, so a no-script TICK n over a selection of
some 230 real-length rows meets the browser's 431 (Node refuses a request head
past 16 KB before any of the app runs); with script TICK n is the page's own
tick and asks nothing. Without script the bar cannot count a box ticked by
hand since the last answer, so its cells say what a press does to the ticked
rows, with no count: `THE TICKED ROWS · TAP: ALL ON` (the value the cell
posts), UPDATE's `THE TICKED ROWS THAT HAVE ONE`, and REMOVE…, never `SOURCES
NOT KNOWN` or `UPDATE 0 OF 0` over a cell that may be pressed; Escape is the focus layer's, so it needs script. It ends on ✕, Escape
(a focused tick included: an `input` keeps Escape from the focus layer, so the
form ends SELECT itself), BACK (`registerBack`), or an UPDATE or REMOVE that
succeeded; **a switch press does not end it**, so the cells read back what the
press set. Those two bulk forms are `use:enhance`, so their redirect is a
client `goto` on the same component: the tick set is cleared whenever
`?select` leaves the URL, and the **next SELECT starts with nothing ticked**
whichever way the last one ended (✕ clears it itself). **REMOVE's question is
a POST of the same form** (`?/askRemove`), so its ticks are the checked boxes,
in the body, with or without script and at any size; it answers the sheet as
its data (a redirect would put the ticks back in an address), and the sheet's
confirm posts the packages that answer named. It refuses what `?/removeSome`
would refuse, with the same words: nothing ticked, a selection too big for the
redirect REMOVE would write (`TOO MANY SOURCES TO CHANGE AT ONCE`), and ticks of
which none may go (OBSOLETE only), named (`NOTHING TICKED MAY GO · OPEN SOURCE
IS OBSOLETE AND STAYS`), with SELECT and the ticks kept: never a sheet asking
to remove none, whose confirm would post no `pkg` and lose the ticks. With
script the bar already says `REMOVE · NOTHING MAY GO`, unpressable. The
question was once a GET, and an address of it (`?removeSel=1` with
the ticks) still answers the same, from the load.

**A row is a package, a switch is a source id**: a press changes **every
source of each ticked extension**, including a language BROWSE does not list,
because that is what SETTINGS would do one source at a time. The ids come from
the engine's own rows (`browseSources(true)`), never from the rows drawn, and
an LNReader plugin is its one id `ln:<id>` (`pluginOf`, `select.server.ts`).

**The bar** (six cells) sets HIDDEN (HIDE outside reveal), ADDED HIDDEN, OFF
HISTORY and NEVER TRACKED, and carries UPDATE n and REMOVE n…; a section's
label offers TICK n / UNTICK n where UPDATE ALL sat. A switch is counted in
extensions: ON when every source of every ticked package has it, OFF when none,
MIXED otherwise (a PART extension is one whose sources disagree), and **every
cell's second line says what the next press does** (`MIXED · 3 OF 12 · 1 PART ·
TAP: ALL ON`, `12 OF 12 · TAP: ALL OFF`, `TAP: SHOW ALL` for HIDDEN inside
reveal, or `SOURCES NOT KNOWN`). A press that could change no row draws `NOT
CHANGED` in the band, with no switch meaning to contradict it, and its facts
are counted in sources (`1 SOURCE`, `2 SOURCES`). A package whose sources are
not known (an extension the engine never listed a source for) cannot change,
and with none left the cells are disabled. A FAILED extension whose listing
names sources can still be switched: its sources are the repository listing's
(`setSources` runs even when the load failed), so the press follows them, and
only an extension with no source row at all reads `ITS SOURCES AREN'T KNOWN`.
Outside reveal HIDDEN is an **action**, not a switch: a count would hint at
what is hidden, and hidden means hidden.

**Bulk HIDE sets the switch, and nothing else.** On a single source's settings
page, HIDDEN SOURCE hides the source while **CONCEAL ITS SERIES** hides the
series already in the library from it, once and now (`Conceal its series`,
below). A bulk HIDE does the first only: every source of every ticked
extension leaves the list, its search and its pages' names, while the
library's series from those sources **stay shown**, with their own hidden
state untouched. The band says exactly that ("THEY LEFT THE LIST AND THE
SELECTION · REVEAL SHOWS THEM"). Reasons: it is the same press HIDDEN SOURCE is
on the settings page, not CONCEAL; it never hides a reader's series without
CONCEAL's own question; and its UNDO brings the sources back, which a series
write would not. **CONCEAL ITS SERIES stays on each source's settings page**,
one source at a time; offering it for a selection would take a new cell and
sheet, which this press does not have.

**One band, one UNDO.** The press carries each source's value before it
(`from=id|1,id|0`), so UNDO puts a mixed selection back mixed and a source
already on stays on; it refuses whole when a source was changed since on its
own settings page ("UNDO REFUSED · <NAME> WAS CHANGED SINCE · NOTHING
CHANGED"), because an UNDO that took back half a press would be a lie. A press
and its facts are one transaction (`setSourceFlags`), so a failure part-way
leaves nothing changed. A row that could not change keeps its ink rule and
leads with `NOT CHANGED · …` until the next press or ✕; a package removed on
another device since it was ticked leaves the list and the selection and is
counted in the band, not called a success. The band is the URL's, so it stays
after SELECT's ✕; an UNDO pressed then undoes and lands on EXTENSIONS as it was
left, out of SELECT (it carries `select=1` and the ticks only while
selecting).

**The band's names are said once.** Its URL parameters (`BAND_PARAMS`) and the
facts' shape (`encodeFacts`, `decodeFacts`, `FACTS_MAX`) are in
`select-band.ts`, beside the route, which imports nothing of the server's, so
the band and the server both read it. The id a package or source may have
(`PACKAGE_ID`) is `src/lib/browse/package-id.ts`'s, plain as well, since the
icon route (`/api/browse/icon/<package>`) takes the same ids and a route never
imports another's files: SELECT, its presses and the icon route all read it
(`tests/browse-icon-route.spec.ts` asks the icon route ids on both sides of
each bound). `bandQuery`
takes only those names: a new one goes into the list, or `yarn run check`
refuses the press that writes it, and so ✕ clears every name a press wrote
(`tests/extensions-select-db.spec.ts` reads the real presses' redirects
against the list). The budget (`LOCATION_BUDGET`, `pressFits`) is the
server's alone, in `select.server.ts` beside the actions it measures: no page
code measures a redirect.

**Every press's redirect is budgeted before it is written.** The guard is on the
whole `Location` — `/browse/extensions`, `select=1`, one `pkg` per ticked
package and the band's facts — not on the band alone, because Node answers a
request head past 16 KB with 431 after the write would have landed and the user
would get no band and no UNDO. `LOCATION_BUDGET` is 12 KB, leaving room for the
request line and the browser's headers; `?/flags`, `?/updateSome` and
`?/removeSome` all refuse with `TOO MANY SOURCES TO CHANGE AT ONCE` and change
nothing. **The press's own request is not that URL**: its ticks travel in the
form's body, so the POST's address is the action's name and `select=1` whatever
is ticked. (A formaction carrying them was measured at ~18 KB for 320
real-length rows, and Node answered 431 before any guard ran; `use:enhance`
then drew the error page.) REMOVE's question is a POST of the same form, so
its ticks travel in the body as every press's do, and the server refuses a
selection too big with the same band, with or without script: as a GET
without script, about 230 real-length rows met Node's empty 431. A switch
press outside reveal leaves sources that are already hidden out of its facts
(they were not changed, and UNDO must not touch them), so their ids do not
reach the client.

**UPDATE and REMOVE in bulk** are the list's own actions narrowed to the
selection. UPDATE installs what each repository lists now, keeps the old APK
for a week and forgets each source's kept answers, and its UNDO is BACK TO for
every row it updated; SELECT ends. The band carries each updated row's new
version, so UNDO refuses whole (409, nothing changed) when a row's version is
not the one the press installed — one that took its own BACK TO since, or
another update — instead of swapping it forward again and calling it restored.
While UPDATE n runs (minutes, on a slow repository) its cell reads UPDATING…
and every cell of the bar is disabled until it answers, so a second press
can't start a second run whose band covers only what it took. The versions ride
as one `ver` per `done`, in place and as written: a version
name such as `1.2+3` is not a package name, and an unknown one keeps its place,
so the rows after it keep theirs (until 2026-11-24 a filter shortened the list
and UNDO refused rows nothing had changed).
REMOVE asks first through REMOVE's ConfirmSheet with its lines summed, and has
**no UNDO** (the sheet asked; an install fetches what the repository lists
then, which may not be the removed version). **An OBSOLETE row stays
installed**: no repository lists it any more, so once removed it could not be
installed again, and its settings could not be reached. The sheet counts what
may go, and says which stay and why. Tested in
`tests/extensions-select-db.spec.ts` and
`tests/browse-extensions-select.e2e.ts`; the frame is
`tests/browse-extensions-select-frame.e2e.ts` (the tablet's selecting state).

## A source's settings

`/browse/<source>/settings`, from the SETTINGS cell on a source's page and on
an installed extension's row in EXTENSIONS. **Its ← goes back where it was
opened from**: from EXTENSIONS' cell it says Back to EXTENSIONS and returns to
the list on its tab (the cell sends `from=/browse/extensions?…`,
`extensionsFrom`, without a sheet's parameters); from the source's page it
says Back to <source> and returns there. It is a back link (`backLink`,
src/lib/back.ts), so a list a few history entries back comes back as it was
left, scroll included; a reload, a new tab or a bookmark opens the address.
Only `settingsOrigin` accepts EXTENSIONS' path (exactly `/browse/extensions`),
never `backOrigin` (doc/NAVIGATION.md, "From a source"). EXTENSIONS draws one
row per package (`{#each s.rows as r (r.pkg)}`), and the cell opens the first
source BROWSE lists of it (`r.shown[0]`): a package with several languages
still has one cell, since the list has no row per language to put a second on.
A long list's CHANGE ▾ is a history entry of its own, so from there ← goes one
step, says Back and closes the list, and the next ← goes to where SETTINGS was
opened from; a pick or a SAVE on the way changes neither.
`tests/browse-settings-back.e2e.ts` walks both origins, the reload, the new
tab, the bookmark, forged origins, and CHANGE ▾ with a pick and a SAVE, on a
desktop and a phone.

Many sources have settings: a mirror, a language, image quality, a login. The
engine describes them (`preferencesManga`); **tsundoku keeps the values**
(`engine_preferences`) and sends them with every call, since the engine keeps
none across a restart (doc/EXTENSION-ENGINE.md). Each visit asks for the
description again, so a setting a source grows shows up, merged with the
values already kept (`keepPreferences`), and drawn in the source's own order.

| Type                | Drawn as                                                 |
| ------------------- | -------------------------------------------------------- |
| switch              | the system's square Switch, on the row's right           |
| check box           | a ✓ box on the row's right                               |
| list, four or fewer | cells, the chosen one inverted                           |
| list, longer        | its value and CHANGE ▾ (`?change=<key>` opens its cells) |
| multi-select        | ✓ cells                                                  |
| text                | a field with SAVE                                        |

Each row is its own form posting `?/set`, so every change works without
script; with script a multi-select saves as it's ticked, without it shows
SAVE (nothing else would send a tick). `src/lib/library/source-settings.ts`
reads a stored preference into one of those shapes (a list's `%s` summary says
its current entry) and a form's answer back into the value `setPreference`
stores, refusing anything that isn't one of the setting's values. A source's
kept answers are keyed by its settings, so its page asks again on return. With
the engine down, the kept values show and still save, under the NOT ANSWERING
band.

The extension's own settings are `02 — <SOURCE> · <LANG>`, under tsundoku's
own switches, and every family has the page: an LNReader plugin, which keeps
no preferences here, has only the switches, and its source page draws the
SETTINGS cell like any other.

### A source's own switches

Four switch rows above the extension's own (`01 — IN TSUNDOKU`), drawn as the
page's switch rows are, each its own form posting `?/flag`, and under them
one action, CONCEAL ("Conceal its series", below). A source whose family has
more than one kind to choose has a fifth row, KIND, under the switches ("The
kind it serves", below). They are tsundoku's, not the extension's: nothing is
sent to the source.

| Switch            | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hidden source** | The source is listed, opened, searched and named only inside reveal, as a mostly-hidden one is: BROWSE and RECENT, EXTENSIONS (an extension whose every source is hidden, and an LNReader plugin: INSTALLED, its count, UPDATE ALL and AVAILABLE's NOVELS, filtered by the route through `pluginsShown` and `novelsAvailable`), its icon, its page, its settings and its previews, SEARCH THE SOURCES (`searchSources`, `novelSearchSources`), and SAME TITLE's "FROM <SOURCE>" (`nameable`). Its series keep their own hidden state.                                                                                                                                                                                              |
| **Added hidden**  | A series added to the library from it starts hidden. Every way a source adds: `addToLibrary` (Mihon's), `addAnime`, `addNovel` and `keepOrPromote` (a browsing record promoted by ADD), and every import (a backup, a scan, IMPORT A BACKUP; below). With reveal off, ADD then lands on the source's page with "ADDED TO THE LIBRARY, AND HIDDEN", since the hidden series isn't found, or on BROWSE, naming no source, when the ADD left the source mostly hidden (the first ADD from a source with nothing else here does); that band says what ADD AND DOWNLOAD queued and offers UNDO ("ADD outside reveal", below). A browsing record is not an add.                                                                          |
| **Off history**   | Its reads and watches never show in HISTORY, inside reveal or not, and its time is not in HISTORY's total ([`HISTORY.md`](HISTORY.md)). They are still logged: progress, CONTINUE, the series' own time and tracking are unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Never tracked** | Nothing from it is sent to AniList, MAL or Ranobe (a light-novel catalogue tsundoku syncs reads to, [`RANOBE.md`](RANOBE.md)): progress, STATUS and SCORE, a rating, an anime's seasons, Ranobe's reads and its edition suggestion, and SUGGEST TO RANOBE all refuse, and a send already queued is dropped (AniList, MAL) or held until the switch is off (Ranobe) (`tracking.ts`'s `targets`, `ranobe.ts`'s sends). Its reads still count here: progress, CONTINUE, HISTORY and the series' own time are unchanged. The series screen's LISTS row says why instead of offering a send ([`TRACKING.md`](TRACKING.md), "Sending"). A search for a link is not a send: FIND stays, and a link is how a cover and its details arrive. |

**Kept** in the `settings` key/value table, one row per switch that is on
(`source.hidden:<id>`, `source.added-hidden:<id>`, `source.off-history:<id>`,
`source.never-tracked:<id>`, value `1`; off deletes the row), keyed by BROWSE's
source id (an engine source's number, `ln:<plugin>`). No migration: a row per
switch is a primary-key lookup for SQL (`sourceFlagSql`,
`src/lib/server/engine/source-flags.ts`), which is how HISTORY filters in SQL.
A series' source in SQL is `sourceIdSql(origin_key)`, held to `sourceOfKey`
over every key a writer stores (`tests/source-flags-db.spec.ts`).

**The kind it serves**: a fifth row, KIND, under the switches and above
CONCEAL — only for a family with more than one kind to choose
(`SOURCE_KIND_CHOICES` in `src/lib/library/kinds.ts`: a Mihon source offers
AUTO, MANGA, MANHWA, DOUJIN; an Aniyomi source AUTO, ANIME, MOVIE, SHOW; an
LNReader source has one kind and draws none). **AUTO** is no row, and means
what ADD already infers: a gallery's book, a webtoon-only source, a "Manhwa"
genre. A chosen kind is kept as `source.kind:<id>` = the kind's name, and every
**new** series from that source starts as it, at the importers' one writer; a
series already in the library keeps its own, and the series screen has its own
switch ([`KINDS.md`](KINDS.md), "The kind a source serves"). SEARCH THE
SOURCES reads the same answer (`kindOfSource`,
`src/routes/downloads/search/kinds.server.ts`), so a Mihon source marked
MANHWA is a MANHWA cell there. REMOVE keeps it, like the switches.
`tests/source-kind-db.spec.ts` holds it.

**REMOVE keeps them**: removing an extension or a novel plugin deletes only
its row (`removeExtension`, `removePlugin`), and its switches stay in
`settings`, so a source installed again comes back with HIDDEN SOURCE, ADDED
HIDDEN, OFF HISTORY and NEVER TRACKED as they were left: they were set on
purpose, and REMOVE's sheet already says ITS SETTINGS ARE KEPT. To start a
source afresh, turn its switches off before REMOVE; once it is removed its
settings page is gone with it, so they can be reached again only by installing
it. `tests/browse-extensions.e2e.ts` holds it (REMOVE, INSTALL again, the
switches still on).

**ADDED HIDDEN at the importer**: a series an import creates in the library
from a source with the switch on arrives hidden too, so **a backup can only
add hiding**. A series the backup hides stays hidden, one it shows arrives
hidden, and a series already in the library that the import only updates is
not newly hidden: the switch is about what arrives, not a rule over what is
there, so a series shown again inside reveal stays shown at the next scan. The
writer applies it in the same transaction that creates the series
(`writeSeries`'s `addedHidden`, `src/lib/server/import/write.ts`), and both of
the importer's callers pass it: a scan or IMPORT A BACKUP (`run`) and what
tsundoku's downloaders attach (`attachWritten`). Of what an import plans, keys
that name a source are switched by their source: a Mihon backup's series
(`mihon:<n>:<url>`), and tsundoku's own anime and novel downloads read back
(`aniyomi:`, `lnreader:`). **A Mihon download folder's own series**
(`mihon-dir:<source folder>/<title>`) names no source in its key
(`sourceIdSql` answers NULL), so the writer reads its source from the folder
instead (`folderSourceId`, `src/lib/server/import/fold.ts`): Mihon names the
folder `<name> (<LANG>)`, so the folder is the installed source with exactly
that name and language, or, failing any, the one installed source with exactly
that bare name. A folder series created from a switched source arrives hidden,
so **the order of arrival does not matter**: created before any backup names
it, it arrives hidden, and stays hidden when a backup later names it and
`adoptFolder` re-keys it to `mihon:<n>:<url>` (a fold never shows anything);
arriving first through a backup that names it, it arrives hidden too. **Only
one installed source may answer**: two installed sources with one name and one
language (two extensions calling themselves the same) cannot be told apart
from the folder, so neither's switch is applied and the folder's series
arrives visible, as it does from a source that is not installed (no
`engine_sources` row: its switch, which REMOVE keeps, is not read for a
folder) or whose switch is off. Two sources of one name in different languages
are told apart by the folder's language. As everywhere, only a series the
import **creates** is hidden: a folder series already in the library, adopted
or rescanned, is left as it is. Hentoid's books, an EPUB and a gallery name no
source, so the switch never reaches them. Any series can still be hidden by
hand inside reveal. What an attach creates also makes BROWSE ask its
per-source counts again (`forgetSourceUse`, as a run does), so `mostlyHidden`
does not wait out the cache's minute. `tests/import-db.spec.ts` holds every
combination, the attach included, and the folder in both orders, the shared
name and the language; `tests/devices-import-db.spec.ts` the folder adopted by
the library's own backup.

**ADD outside reveal.** The source's page draws the band the series page would
have, or BROWSE does when the source's page is not found (below): "ADDED TO
THE LIBRARY, AND HIDDEN", then "<SOURCE> ADDS ITS SERIES HIDDEN · 12 CHAPTERS
· 10 DOWNLOADING · REVEAL SHOWS IT" (ADD AND DOWNLOAD's `queued`, in
`addedDetail`'s words), and UNDO. The band is its URL
(`?added=hidden&series=<id>&preview=<preview id>&queued=&claim=`), so a reload
says the same, and so does the list paging on (MORE ↓ and the page-on keep
those names, `ADDED_KEPT_ON` in `src/routes/browse/added-band.ts`, which is
the band's list less `refused` and `catalog`; `tests/browse-select.e2e.ts`). The id alone is never trusted, since a series' id is given again
once the series is gone: the band and its UNDO name the series only while its
id **and** the key of the preview it came from both still match, it is in the
library and the preview is this source's (`addedHere`,
`src/lib/server/engine/source-flags.ts`). Nor are the id and key together
enough for UNDO: another tab's UNDO, then its ADD from the same preview, gives
the same id and key back. So the band carries the ADD's claim (`claim`, read by
`addedLanding` right after the add: the series' `added_at` and the ADD's own
moment, `add_claim_at`, `addClaimOf`, [`UNDO.md`](UNDO.md)), its UNDO posts it, and a
series whose claim is not that one, or a band with none (a URL built by hand),
is refused with `LINKED OR DECIDED AGAIN SINCE`, and the series stays. The band
asks the same before UNDO is pressed (`relinked`, with the server's words in
`relinkedWords`), whatever was downloaded or read since, so such a band draws
"NO UNDO: LINKED OR DECIDED AGAIN SINCE" from the start and offers no UNDO the
server would refuse (or the touched words below, first, when something of it
is downloaded or read too). UNDO asks the
touched refusal below first, and the claim only of a series nothing of which
is downloaded or read: one a chapter landed in since is refused as
downloaded, never as ADDed again since. A landing moves the series'
`arrived_at` (NEW's clock), never the claim, so once that chapter's file is
removed (REMOVE DOWNLOADED) the band offers UNDO again and UNDO takes the
series out. The
band's form always posts the field; a post without it at all (a page older
than claims, a script) names no ADD, and is refused as an empty claim is,
since the id and key alone would take back a newer ADD of the same preview. UNDO is the series page's
(`undoAdd`): out of the library while nothing of it is downloaded or read, then
the preview again. Once something is, the band draws no UNDO and says "NO
UNDO: SOMETHING OF IT IS DOWNLOADED OR READ NOW", and an UNDO tapped after
that happened is refused with the same words. UNDO twice, or the band's URL
after UNDO, finds no series, says nothing and undoes nothing.

**Shelves in the ADD band.** Under this band, a second line in its panel: `PUT
ON A SHELF:` and the library's shelves (its collections) as chips, one tap
each, several allowed, a second tap takes one off; the line says `ON LATER,
TONIGHT` once it is on any. Then `+ NEW SHELF`, which opens `NewShelfSheet` as
it is (the URL's `new=shelf`), at the strip's right end under UNDO, so a
remote's ↓ from UNDO lands in the strip and ← walks the chips. `new=shelf`,
like `refused`, is the band's and not the list's: the grid under the sheet is
not drawn again, and no link the page builds (FIND, FILTER, a tab, MORE ↓
and the page-on as the end nears) carries it to another list or the next
page (`tests/browse-add-shelf.e2e.ts`, and `tests/browse-select.e2e.ts` for
MORE ↓, whose world has a second page). The source page reads what its links
drop from `ADDED_SAID_ONCE` (`added-band.ts`): what the band's ✕ takes, less
`catalog`, which rides every link. The band still
says ADDED TO THE LIBRARY, AND HIDDEN, with the chips under it. The last shelf
a chip put the series on is offered first next time, per device
(`tsundoku:add-shelf`, its id; read once as the band mounts, so the order can
change once just after the first paint). Past six shelves the band draws the
first six, always including any the series is on, and `N OTHER SHELVES` opens
the SHELVES sheet (`ShelfPicker`, as it is, posting to the library's
`?/shelf`). The rules are `src/lib/library/add-shelf.ts`.

A chip posts to the page's own `?/shelve` (the source page's and BROWSE's,
`shelveAdded` in `added.server.ts`), which writes through the SHELVES
sheet's own `setInCollection`, and only for the band's own series
(`bandSeries`: its id and its preview's key, as UNDO asks), so a chip tapped
after UNDO, or on a stale band, shelves nothing and says `NOT SHELVED: THE
SERIES IS NOT IN THE LIBRARY NOW`. The chip posts the band's claim too (a
`claim` field), and the series must still be that ADD's (`addStands`): one
taken out and ADDed again since in another tab, whatever of it was downloaded
or read since, is refused with `NOT SHELVED: LINKED OR DECIDED AGAIN SINCE`
and not shelved. A post with no claim at all (a page from
before the field) names no ADD and is refused the same way. A series a chapter
landed in since, or read, is still the band's and is shelved (a landing moves
the series' `arrived_at`, never the claim). + NEW SHELF asks the same of the band's address (its `claim`)
before the shelf is made, so a refused post leaves no empty shelf behind. A relative `?/newShelf` drops the page's
query, so `NewShelfSheet` posts the band's address back as `band` beside the
`name`, and `newShelfAdded` reads it first. It falls back to the post's
`Referer` for a page from before that field. It acts only when the address is
this page on this origin with a band whose facts hold, and lands back on the
band, the sheet closed. With neither to read (an old page under a
no-referrer policy) it says `NOT SHELVED: THIS PAGE COULD NOT SAY WHICH
SERIES · USE A SHELF ABOVE`, not that the series is gone, which would be
false. No storage of its own: a shelf is a
`collection_series` row, which cascades with the series, so **UNDO takes
both back** (the series row goes, and its shelf rows with it); the shelves
themselves stay. Without script a chip's post carries the band in its URL,
as UNDO's does. Tested in `tests/add-shelf-domain.spec.ts`,
`tests/add-shelf-db.spec.ts` and `tests/browse-add-shelf.e2e.ts`.

**The band keeps the shelves only its own series is on.** With reveal off, a
shelf only hidden series are on is named nowhere (`listShelves`,
[`LIBRARY.md`](LIBRARY.md)): its name is theirs. The band's series is hidden,
so the moment a chip puts it on an empty shelf, that shelf would leave the
library's list, and its chip with it: the band could not say ON it, nor take
it off again. So the band draws its chips and its SHELVES sheet from a list of
its own (`bandShelfList` in `added.server.ts`, loaded as `addedShelfList` on
the source page and BROWSE): every shelf `listShelves` names for this viewer,
plus each shelf the band's series is on **that no other series is on**, at its
library place (`position`, then id), so a tapped chip stays where it was,
pressed, a reload draws it again, and a second tap takes it off (the shelf is
then empty and named by the rule again). A shelf other hidden series are on
is never added back, though the band's series is on it too: its name is
theirs, and the band would read it out with reveal off. The band's series can
reach such a shelf through a chip tapped inside reveal (the band is its URL,
drawn whatever reveal says) or a post naming any shelf's id. A shelf a visible
series is on is named by `listShelves` anyway. Nothing else draws that list:
the sidebar, the search and every other sheet of shelves still name no such
shelf with reveal off. The rule is taken by calling `listShelves`, never
copied. With reveal on the two lists are the same. Tested in
`tests/add-shelf-db.spec.ts` ("the band's own shelves") and
`tests/browse-add-shelf.e2e.ts`.

**The series screen's band is its own.** An ADD that is not hidden (the common
case) lands on the new series with its own ADDED TO THE LIBRARY band
(`src/routes/series/[id]/+page.svelte`), which draws the same chips from the
same rules in `add-shelf.ts` and writes through the series screen's `?/shelf`
action ([`SERIES.md`](SERIES.md), "Shelves in the ADDED band").

**Where the band lands.** The ADD can itself make the source mostly hidden:
more than half its series hidden (`mostlyHidden`), and the counts are asked
again at once (`forgetSourceUse`), so on a source with ADDED HIDDEN on and
nothing else here the first ADD leaves it 1 of 1 hidden, and its page is not
found outside reveal. That is the usual case for a source someone switched
ADDED HIDDEN on for, not an edge. So ADD asks after it has run
(`addedLanding`, `src/routes/browse/added.server.ts`): while the source is
still found, the band is on its page, its place kept; once it is not, the band
is on BROWSE (`/browse?added=hidden&…`, the same parameters, said once as
`ADDED_PARAMS` in `src/routes/browse/added-band.ts`, which the band's ✕ reads:
doc/BANDS.md, "A URL band's names are said once"; the band's two posts without
script, a chip's and UNDO's, build their addresses from it too, `addedPost`,
so their answer draws the band again), as CONCEAL's is,
and names no source outside reveal, since hidden means not named: "ITS SOURCE
ADDS ITS SERIES HIDDEN · … · THE SOURCE IS HIDDEN WITH IT · REVEAL SHOWS
BOTH". Inside reveal the source is here, so the band names it and has no tail.
BROWSE has its own UNDO (`?/undoAdd`), and both UNDOs ask only the band's
facts (the series' id and key, the preview and the ADD's claim), never whether the source is
found, so a band drawn on the source's page is undone there even after the
source became mostly hidden (a second ADD, another tab). UNDO lands on the
preview while its source is found, and on BROWSE while it is not (other series
of it are still hidden, so the preview would not be found either).

**A refusal's words are the last answer, not a fact about now.** A no-script
refused UNDO on a source's page which can no longer draw its band lands on
BROWSE with the refusal's **code** in the URL
(`/browse?added=hidden&…&refused=409`, `refusedLanding`,
`src/routes/browse/added.server.ts`), and BROWSE's load turns it back into
words (`refusedWords`). A later load does not trust the code alone:
`standingRefusal` asks the cause again. A 409 is "something of it is
downloaded or read now", which is the band's own `touched` (the same query
`undoAdd` refuses on), so a reload after the chapter is marked unread draws
UNDO again, and the server accepts it. The claim's refusal has a code of its
own, `refused=relinked`, read as `LINKED OR DECIDED AGAIN SINCE`; it stands
while the band's claim still names no ADD of its series (the band's own
`relinked`, the same compare UNDO refuses on, asked whatever is downloaded or
read, so a band can be both). Touched wins: a series downloaded or read stands as
`409`'s words, whichever code the URL carries. Both refusals are drawn before
UNDO is pressed, touched first: a band whose series was ADDed again in another
tab draws NO UNDO with the claim's words as it loads. Either way the refusal
shows its words without script as well. There is no 503: `undoAdd` is a local `DELETE`
and never asks the engine, so an engine that is down refuses no UNDO, and a
typed `refused=503` says nothing and hides nothing. The landing carries the
ADD's `catalog` too, when it is a BROWSE page (`sourceOrigin`, a
`/browse/…` path only), so the UNDO that band draws once the cause is gone
hands the preview a ← that says BROWSE, not SOURCES.

**The band's action keeps `from=`.** Without script UNDO's answer is a load of
the form's action URL, so that URL carries the band's own parameters and, on a
source's page, the tag origin the page was opened with (`from`, the value
`backOrigin` accepted, passed through `data.back`). Without it the answer
page's ← would go to the default back cell instead of the tag's screen.

**An accepted UNDO keeps the way back too.** It lands on the preview with
`from=/browse/<source>?from=<the tag's origin>`, the origin read again through
`backOrigin`, never the raw parameter. A preview's ← takes only a source's page
or the search (`sourceOrigin`), so the tag's origin cannot be its `from`
directly: ← goes where it did before the ADD, to the source's page, whose own
← is the tag's screen. With no origin, a refused one, or a landing on BROWSE,
there is no `from`.

The **series page's** own UNDO after an ADD keeps it too: its form carries the
origin the add landed with, and the redirect puts it on the preview's URL
([`SERIES.md`](SERIES.md), "The ADDED band's place in history"). So does the
hidden band's, on BROWSE's route: it hands back the catalog the ADD recorded on
the band's URL, and a preview reached by a shared link, which has no catalog
behind it, gets no `from=` at all.

**A search's query comes back with it.** An ADD found by a search hands back
`/downloads/search?q=<query>`, and the preview reads where it was found from
`q` alone (`downloads/source/[id]`'s load, `searchOrigin`), so `from=` on its
own would leave its ← on the bare search page: UNDO puts the query on the
preview's URL too, and ← is the search the entry was found by.

**ADD AND DOWNLOAD queues only what its own ADD hid.** Outside reveal a hidden
series is not the viewer's, but the one ADDED HIDDEN has just hidden is: it is
queued, and queueing it shows nothing. Every ADD also answers with a series
already here (`keepOrPromote`), and one hidden before, for its own reasons, is
not queued outside reveal and gets no band (the page is the source's again).
Which is which is read before and after the ADD, under the key the preview
knows the series by (`addWatchingHidden`): hidden after, not before, and the
series the ADD answered with. The adds that hide (`hideIfAddedHidden`):
`addToLibrary` (Mihon's, `engine/backend.ts`), `addNovel`
(`novels/source.ts`), `addAnime` (`engine/anime-source.ts`) and
`keepOrPromote` (`browsing.ts`), all reached by the preview's two actions
through `downloads.ts`'s `addToLibrary`, which is why the question is the
preview's, and the importer's `writeSeries`, which queues nothing.

**What ADDED HIDDEN does not reach:** a follow's or a refresh's new chapters
are not an add, and a download of a series already in the library neither.
Grouping books (`src/lib/server/books.ts`) makes a series from the library's
own books, with no source.

With reveal off, turning HIDDEN SOURCE on lands on BROWSE, since the page it
was set on is no longer found. Turning it off again is done inside reveal.

### Conceal its series

**CONCEAL** is the other half of HIDDEN SOURCE. HIDDEN SOURCE hides the source
and leaves its series' own state alone; CONCEAL hides the series, once, now,
and leaves the source's switches alone. It is an action, not a switch: it
stores nothing in `settings`, so a series added from the source afterwards is
not hidden by it (ADDED HIDDEN is that switch), and it is a row of its own
under the switches with a cell on the right, `CONCEAL <n>`. Its words avoid
HIDE and HIDDEN, because the page's HIDDEN SOURCE row and reveal's HIDE AGAIN
are found by those words and a locator matches by substring.

- **What it hides:** every series in the library from the source that the
  library shows (`concealable`, `src/lib/server/engine/source-flags.ts`),
  through `setHiddenWhole` (`src/lib/server/works.ts`), so a Work is never
  left half hidden: a Work with a part from the source is hidden whole, its
  parts from other sources too. So the count can be more than the source's own
  series, and the row says so: "Hides the 12 series here from it, once, now,
  and 2 more from other sources: the parts of their Work, since a Work is
  hidden whole." A series hidden already, for its own reasons or by its root,
  is not counted and not touched.
- **Asking:** more than one asks first in a `ConfirmSheet` ("CONCEAL 14
  SERIES?", what goes with them, and that nothing is kept); without script
  the sheet is a URL, `?ask=conceal`. One series is the cell's own press.
- **Nothing shown:** the cell is drawn disabled, `CONCEAL`, and a post anyway
  is refused with "NOTHING FROM IT IS SHOWN" in the page's refusal band. More
  than 600 to hide is refused too, since the band carries every id in its
  URL (Node's 16 KB for a request's head).
- **The band:** "14 SERIES HIDDEN NOW · 12 FROM <SOURCE> · 2 MORE: PARTS OF
  THEIR WORK, HIDDEN WHOLE · REVEAL SHOWS THEM", with UNDO. Inside reveal it
  is on the settings page. Outside reveal a source whose every series is
  hidden is mostly hidden, so its pages are not found: CONCEAL lands on
  BROWSE, whose band names no source ("12 FROM ITS SOURCE · … · THE SOURCE
  IS HIDDEN WITH THEM · REVEAL SHOWS BOTH"), and UNDO there brings both back.
  The band is its URL (`?concealed=<id>.<mark>,…&of=<source>`, said once as
  `CONCEAL_PARAMS` in `src/routes/browse/conceal-band.ts`, which its ✕
  reads), so a reload says the same; it counts only what is still hidden of what it hid, and is
  not drawn once nothing is.
- **UNDO shows only what this press hid** (`undoConceal`,
  `src/routes/browse/conceal.server.ts`, over `undoHideWhole`). The band
  carries the ids the press changed, never "the series from this source", so
  a series added between the press and UNDO is not shown; a series hidden
  before the press for its own reasons was never among them and stays
  hidden. Each id carries a mark (six hex characters of its root, key and
  path, `seriesMarks`), because an id is given again once its series is
  gone: an id whose mark no longer matches is left hidden, and so is a series
  renamed or moved meanwhile (when in doubt, hidden). A Work comes back only
  while every hidden part of it is one the press hid, as the library's UNDO
  does: a Work the library hid again with the same parts is the same hidden
  state, and UNDO shows it. So an UNDO also shows a Work hidden again, part
  for part, after the press: nothing records when a series was hidden (there
  is no `hidden_at` column that would tell the two apart). UNDO twice, or the
  band's URL after UNDO, shows nothing more.

## Where it lives in the code

| What                                                      | Where                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The filter logic                                          | `src/lib/library/browse-filters.ts`                                                                                                                                                                                                                                                                                                                                                |
| A tag's address on a source's page, and ← back            | `src/lib/library/tag-search.ts`; the preview's links in `src/routes/downloads/source/[id]/`, the series' sheet in `src/routes/series/[id]/` (`TagSheet.svelte`, `tag-source.server.ts`, `tag-search/`); the preview's `tag-search/` route                                                                                                                                          |
| Which sources, their shelves, what's kept                 | `src/lib/server/engine/browse.ts`                                                                                                                                                                                                                                                                                                                                                  |
| SELECT in a catalog                                       | `src/lib/library/browse-select.ts` (what can be ticked, the lines), `browse-press.ts` (the lanes, the band's words), `browse-selection.svelte.ts` (the selection and the run in this tab's memory); `src/routes/browse/` `SelectBar`, `PressBar`, `TickSheet`, `PressBand`; `src/lib/server/browse-press.ts` and `src/routes/api/browse/press/`; `src/lib/server/engine/adding.ts` |
| A result matched against the library (shared with search) | `asHits` in `src/lib/server/engine/backend.ts`                                                                                                                                                                                                                                                                                                                                     |
| BROWSE                                                    | `src/routes/browse/` (`+page.server.ts`, `+page.svelte`, `SourceRow.svelte`, shared with the empty search)                                                                                                                                                                                                                                                                         |
| An extension's icon                                       | `src/routes/api/browse/icon/[pkg]/+server.ts`                                                                                                                                                                                                                                                                                                                                      |
| A source's page                                           | `src/routes/browse/[source]/` (`+page.server.ts`, `+page.svelte`, `FilterForm.svelte`, `ResultTile.svelte`)                                                                                                                                                                                                                                                                        |
| A source's settings                                       | `src/routes/browse/[source]/settings/`, `src/lib/library/source-settings.ts`; tsundoku's own switches in `src/lib/server/engine/source-flags.ts`; CONCEAL in `src/routes/browse/conceal.server.ts` and `ConcealBand.svelte`                                                                                                                                                        |
| Extensions and repositories                               | `src/routes/browse/extensions/` (`ExtRow.svelte`), `src/lib/server/engine/manage.ts`                                                                                                                                                                                                                                                                                               |
| BROWSE's languages                                        | `src/routes/settings/` (07 — BROWSE)                                                                                                                                                                                                                                                                                                                                               |
| A WebView extension (mark, first download, failed call)   | `src/lib/webview.ts` (the words), `src/lib/server/engine/webview.ts`, `apk-webview.ts`, `src/routes/api/browse/webview/`, `src/lib/webview-watch.svelte.ts`                                                                                                                                                                                                                        |
| A site's check                                            | `checkingSince` / `noteSolvedChecks` in `engine/browse.ts`, `novels/solver.ts` (the app's own solve), `src/routes/api/browse/check/[source]/`, `src/lib/site-check.svelte.ts`; the engine fork's `ChallengeLog`                                                                                                                                                                    |
| The engine's schema                                       | the engine fork, `server/src/main/kotlin/mextensionserver/impl/FilterSchema.kt`                                                                                                                                                                                                                                                                                                    |

## Tests

- `tests/browse-top.e2e.ts`: the bars that stay on a desktop (BROWSE, a
  source's page, EXTENSIONS), KIND right under BROWSE's, and BACK TO TOP.
- `tests/browse-filters.spec.ts`: the round trip (schema to URL and back,
  unchanged) over every real fixture, at defaults and with every choice
  moved; one choice moved is one key and one count; out-of-range values
  refused; the engine's format, top-level checkbox included.
- `tests/engine-browse-db.spec.ts`: which sources are named, pages one to N,
  a repeated series shown once, MORE asking only for the new page, a setting
  change asking again, filters sent as a search, a twin from a mostly-hidden
  source not named; BROWSE's list (the chosen languages, a language named
  only where an extension lists several, RECENT's four and its hidden rule,
  updates counted only for what may be seen).
- `tests/engine-extensions-db.spec.ts`, "two repositories listing one
  package": UPDATES and UPDATE read the repository it came from, though a
  lower one lists it, a failed one included; an APK it deleted is asked for
  again there only; its repository no longer listing it says so; one whose
  repository was removed updates from the other.
- `tests/engine-extensions-db.spec.ts`, "two extensions with one source id":
  refused by the index's ids before a fetch, by the engine's before a write
  (its APK not kept unless installed), the other order, a fork named as its
  original, an update of its own, and INSTALL's 409 band and WARN line.
- `tests/engine-manage-db.spec.ts`: INSTALLED's three sections and BACK TO's
  week, a mostly-hidden extension only in reveal, AVAILABLE's languages and
  LANGUAGE, 18+ listed and filtered, INSTALLED, REPOSITORY (a package two
  repositories list found under either, one row drawn from the first) and IN
  LIBRARY, a search ignoring case and spacing, REMOVE's counts and what it
  takes out of the queue, TRY AGAIN (sources another extension has refused,
  none written), and TRY AGAIN's action (that refusal answered with the band,
  409 and a WARN line; still not loading, 502; any other failure the error
  page), with `loadAgain` mocked. `tests/ext-filters.spec.ts`: the filters' URL, LANGUAGE's
  toggles, the search's folding.
- `tests/browse-extensions.e2e.ts`: a repository asked, refused and added; an
  install, CHECK NOW, UPDATE, BACK TO and REMOVE through the sheet, against
  real signed APKs over https; an untrusted install refused with both keys;
  the languages row; an 18+ extension listed and marked, a search ignoring
  case and spacing, FILTER's 18+ ONLY, CLEAR ALL and DONE; an LNReader
  plugin installed, browsed, its HIDDEN SOURCE set (gone from INSTALLED and
  AVAILABLE's NOVELS outside reveal, there inside it) and removed.
- `tests/browse-extensions-select.e2e.ts`: SELECT on EXTENSIONS: `?select=1`,
  a tick, the count, SELECT ALL, a section's TICK/UNTICK, ✕, Escape and Back
  ending it; a mixed cell and one press setting every source of each ticked
  package (a plugin's own id included); the band and its UNDO putting a mixed
  selection back mixed; a ticked row removed elsewhere counted as not changed;
  HIDE leaving the list and UNDO bringing the row back; UPDATE narrowed to the
  selection with BACK TO as its UNDO; REMOVE's sheet, an OBSOLETE row
  staying installed, and no UNDO; and the band's ✕ taking every parameter its
  press wrote, from each band's own address and after a real press, while
  SELECT and its ticks stay. `tests/extensions-select-db.spec.ts` holds
  the transaction, the facts, the language BROWSE does not list, a plugin's
  one id, the refusal whole, and REMOVE's obsolete rule; the real presses'
  redirects read against `BAND_PARAMS` (every name they write is in it, and
  every name in it is written by one), `bandQuery`'s keys typed by it; and the
  facts' round trip, a malformed part dropped with its neighbours kept, and
  no more than `FACTS_MAX` parts read. The frame is
  `tests/browse-extensions-select-frame.e2e.ts`, the tablet's selecting state.
  The browse world's seeded packages have no repository listing, so they are
  all NEEDS A HAND: the frame asserts the tab row, one section label and its
  right-hand cell, and the bulk bar and its four switch cells. The other two
  labels are the same `.label` markup and styles.
- `tests/source-settings.spec.ts`: each of the five types read from the
  engine's shapes, a value no longer offered not shown as chosen, a form's
  answer stored or refused.
- `tests/tag-search.spec.ts`: a genre in a tri-state group, one matching a
  checkbox, one with no match, an author, case and spacing, no schema, a
  default-on checkbox kept, and every option of every real fixture finding
  itself; each person's namespace against every real fixture's text fields,
  written out, and the comma split; `backOrigin`'s refusals and `keepOrigin`.
  `tests/browse-tags.e2e.ts` and `tests/tv-tags.e2e.ts`, on a world of their
  own (`tests/helpers/tag-world.ts`: a fake engine whose manga has an author
  and genres): a genre lands on FILTERED with its chip included and what the
  source was asked, a search for the rest, ← back to the preview (clicked, and
  its landing read), the series' sheet and each way in with no sheet, the
  engine down or slow, and the remote's walk to a tag.
- `tests/tv-browse-focus.e2e.ts` (the `tv` project, on a fake engine of its
  own): the focus mark on a catalog tile, on the cover as on a library tile,
  in POPULAR, LATEST, a search, back from a preview by both ways back (the
  remote's BACK, and the preview's own ←, a step back too, after which the
  layout restores the tile from `data-focus-id`), a forward arrival and a reload
  (neither puts a tile back; the forward visit starts at the top), a tag round
  trip and two of them (every ← lands on the screen it names, never on the tag
  search it shares a path with), a tag search opened by address with `from=`
  and none behind it (and after a reload), and under FILTER's scrim.
- `tests/browse-back-walk.e2e.ts` (the `browse` project): the walk library →
  BROWSE → a source → a preview → a tag search → a preview and back by each ←,
  each landing asserted and no ← alternating; POPULAR → LATEST in a catalog,
  where the ← says Back; and a tag search opened directly, whose ←s open their
  addresses in place.
- `tests/browse-catalog-back.e2e.ts` (the `browse` project, on a seeded
  database and a fake source of its own): the catalog's place comes back. By
  the browser's back at the 20-page cap (the scroll, the tile at the top, **0**
  page calls and **0** cover fetches for what was drawn), by the preview's
  ←, a step back, by a TV's BACK (`tests/tv-browse-focus.e2e.ts`), from a source that
  answers slowly, also back from another search of the same source inside the
  same page, and never to an older place after a departure that kept none (its answers forgotten, so the return must ask: the place is
  held on an outline of the kept list's size, and not one kept tile is drawn
  while the answer is on its way; the outline, cells and MORE row, is the drawn
  list's height to within 1 px for the same count — Chromium always has
  `aspect-ratio`, so the padding fallback is held by reading, not by a run), and on a novel plugin and an anime source; a
  series **hidden between leaving and coming back**, by the series screen's own
  HIDE, is never attached to the document on either way back (a
  MutationObserver, and the answer draws the list one shorter); the next page
  adds its tiles and leaves the drawn ones alone (the same elements, one call,
  no cover again); on a screen taller than a page, pages keep coming with no
  scroll until the source's last page, or the cap of twenty, and from a reload's
  `?pages=N`, a push and a plain link alike, never while a way back's outline
  holds the place; a reload and a forward visit keep the top; and under reveal
  nothing of the revealed list comes back after reveal ends (no record written,
  and not one frame draws it).
- `tests/browse-add-back.e2e.ts` (the `browse` project, on the fake engine):
  the add takes the preview's history entry — ADD and ADD AND DOWNLOAD each
  leave `history.length` as it was and one `page.goBack()` on the catalog at
  its place, with no page asked again; the ADDED HIDDEN landing on the source's
  page the same, with an observer saying the added-and-hidden result was never
  attached (its back is the same route as the landing, so the drawn tiles are
  reused rather than added: the flash that case cannot reach is the one the two
  HIDE cases above pin); and each case's UNDO puts the library back. A TV's ADD
  then BACK is in `tests/tv-browse-focus.e2e.ts`.
- `tests/source-flags-db.spec.ts`: a source's own switches: the rows they are
  kept in, `sourceIdSql` against `sourceOfKey` on every key, HIDDEN SOURCE at
  BROWSE, RECENT, EXTENSIONS (a package, and a plugin's INSTALLED rows, UPDATE
  ALL's set and AVAILABLE's NOVELS), both searches and SAME TITLE, and OFF
  HISTORY's rows, total and the log it leaves alone. ADDED HIDDEN per family in
  `tests/engine-backend-db.spec.ts`, `tests/anime-source-db.spec.ts` and
  `tests/novel-source-db.spec.ts` (a browsing record, then ADD; ADD alone; the
  switch off). `tests/browse-source-flags.e2e.ts`, on its own tag world: the
  page's rows, and each switch followed to the screens it changes.
- SELECT in a catalog: `tests/browse-select.spec.ts` (what can be ticked,
  every line of the bar, the bulk bar, SHOW and the band, the lanes and their
  one retry, the selection in a tab's memory ending where it should, a run,
  RETRY, a shelf chosen while it runs, UNDO); `tests/browse-press-db.spec.ts`
  (the press's server half on an in-memory library through the real writers:
  FIRST 10, ALL and nothing queued, a stale tick and a series being added
  skipped, failures in a word, a hidden source, ADDED HIDDEN for many after the
  source is mostly hidden, the shelves, UNDO leaving what is touched and never
  trusting an id alone); `tests/browse-select.e2e.ts` on a world of its own
  (`tests/helpers/select-world.ts`: two sources, a press adds series): the
  flow on a tablet, a phone and a desktop, and a hidden ADD's band held across
  MORE by the page-on, a way back, a reload and MORE ↓ without script; the generated frame
  `tests/browse-select-frame.e2e.ts` and its sibling
  `tests/browse-select-measure.e2e.ts` (the bar's cells, the box and ring, the
  bulk bar's line and 60px cells, SHOW's rows).
- `tests/browse-flow.e2e.ts` and the generated `tests/browse-frame.e2e.ts`
  (a source's page) and `tests/browse-list-frame.e2e.ts` (BROWSE),
  in the `browse` project against a fake engine (`tests/browse-setup.ts`,
  [`TESTING.md`](TESTING.md)).
- The WebView ("Extensions that need a WebView"): `tests/webview-words.spec.ts`
  (every line, the mark, the capability, a failed call's mapping),
  `tests/engine-webview.spec.ts` (against a fake engine: a failed call's
  message and failure, the capability and its cache, SETTINGS' view, the
  switch, REMOVE's refusals), `tests/apk-webview.spec.ts` (the dex read),
  `tests/engine-extensions-db.spec.ts` (the flag at install, the fill, BACK
  TO), `tests/webview-switch.spec.ts` and `tests/release-plan.spec.ts` (the
  switch's file, and `ENGINE_WEBVIEW` on only when it's on), and
  `tests/browse-webview.e2e.ts` (the `browse` project, a world and fake
  engine of its own: the mark on and off, SETTINGS' row through ON, a
  restart, OFF and REMOVE, the first-use band, TRY AGAIN only once ready,
  and a failed browser's words).

## Limits

- **A press lives in its page.** SELECT's run is not kept on the server, so it
  does not outlive the tab or move to another device, and nothing finds it
  again: the queue (`/downloads`) has no ADDING section and the library's
  QUEUE cell (and the desktop sidebar's DOWNLOADS row) no ADDING count. There
  is no STOP. A second press waits for the first rather than queuing behind
  it. A source that starts refusing is not paused on its own lane; its series
  fail and RETRY asks them again. ADD + ALL asks without counting chapters or
  size. The band has no QUEUE → or REVIEW →, and its PUT ON A SHELF is the
  chips alone, with no `N OTHER SHELVES` sheet and no `+ NEW SHELF`: both act
  on one series (`ShelfPicker`, `NewShelfSheet`), and for a press they would
  need its series and those it has yet to add. The bulk bar has no offline or
  engine-down state: a press offline fails each series as `DID NOT ANSWER`,
  and RETRY asks again.
- **The WebView is proven on Linux only** ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md),
  "Cloudflare and WebView"): it is untried on Windows, macOS and WSL.
- **Repositories are checked when asked** (CHECK NOW), not every few hours.
  Nothing updates by itself either way, so a periodic check would only move
  the count on EXTENSIONS sooner.
- **INSTALLING has no progress bar.** An APK is a few hundred KB from the
  repository; the button says INSTALLING… while it's fetched, checked and
  loaded.
- **A check is known once it's been passed** (since the engine started, then
  kept): a site's very first check still shows the 10 s band, not the check
  band, if it hasn't begun by the time the page asks. A novel is the
  exception: the app knows its own solve the moment it starts, so the check
  band is there during the first one, not only after it.
- **A text filter inside a group can't be set.** The engine reads a group's
  text child from the child's name, which is also how it finds the child, so
  it is dropped from the schema. None of the nine sources the engine was
  measured against has one ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md),
  "Mihon manga").
- **Two filters with the same name** can only be told apart by their order;
  the engine matches by name, so the second can't be set.
- Long select rows wrap without a rule between their lines.
- The ✓ in a checkbox falls back from Plex Mono, as the design README's known
  gap says of `▶ ✕ ● ○ ▦ ☰` ([`design/README.md`](design/README.md)).
