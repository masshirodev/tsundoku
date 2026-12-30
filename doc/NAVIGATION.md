# Going back

Going back comes back to the screen as it was left: the same shelf or tag,
the same kind on the KIND band, the same order, the pages the grid had
loaded, and the place in them. For example: MANGA on the KIND band, A–Z,
scrolled a few pages down; open a book, read it or not, go back, and be
exactly there.

## Two ways back, one result

- **The system's back** (Android's gesture, the browser's button) walks the
  browser's history. The library's snapshot keeps its loaded pages and scroll
  for each history entry ([`LIBRARY.md`](LIBRARY.md), "Pages"), and the shelf,
  tag, kind, filters, sort and RANDOM's seed are all in its URL.
- **The app's own ← buttons** go back the same way: one step back in history
  when the entry behind is the app's, as the browser's back would, and their
  own address only when nothing of the app is behind (`backLink`,
  `src/lib/back.ts`). A plain link would open a fresh copy of the screen,
  first page, default place.

**The screens that keep a place, and what keeps it.** Two have a SvelteKit
snapshot: the **library** (its loaded pages and scroll, per history entry,
[`LIBRARY.md`](LIBRARY.md), "Pages") and **BROWSE's catalog for a source**
(`src/routes/browse/[source]/+page.svelte`: the list's key, how many tiles it
had drawn and the scroll; [`BROWSE.md`](BROWSE.md), "A way back
comes back to the place"). It is restored on a popstate only, so a reload and a
forward visit start at the top, and a list drawn under reveal
or incognito writes none at all. The catalog keeps a count, never the answer:
the kept list would draw a series hidden since it was left, and a restore holds
the place on an outline of that size until the server's answer for this visit
is there. The preview's ← is a history step too, so the catalog's snapshot is
the only record of its place; the one it once kept by hand for that ←, when the
← was a plain link (`tsundoku.browse-left`), is retired. Every other screen's
place is its URL alone, which is why the readers write `?p=` and `?at=`.

**Every snapshot is one blob.** SvelteKit keeps every screen's snapshot for
every history entry in a single `sveltekit:snapshot` sessionStorage value, and
its write is best-effort: a value over the browser's storage quota is dropped
silently (no error reaches the page), so a tab full of screens then keeps no
place at all — the library's own included. That is why the catalog keeps a
count and a scroll rather than the answer it drew.

## How a back link decides

**One step, no path matching.** A screen's ← does what the browser's back
does: when the entry behind this one is the app's, `history.back()`, one step,
wherever that entry is; when nothing of the app is behind (a new tab, a
bookmark, a typed address, a link from another site), it opens its own
address **in place of this entry** (`goto(href, { replaceState: true })`).
Pushed, that address would put this screen behind it, and its own ← would come
back here: two screens opening each other for good, the alternation a path
match once made between a source's list and its tag search (below, "From a source").
The decision is `behind` in `src/lib/back.ts`, a pure function over
SvelteKit's history index and the tab's notes, tested in
`tests/back-link.spec.ts`.

**Where it can be wrong: the words after a jump.** A whole page load's
predecessor is inferred from the last entry the tab noted (`notes.last`,
below), not read from the browser, which does not say it. After a jump of
several entries through the browser's history list, the last entry noted
need not be the one just before the loaded page, so a ← there can say the
name of a screen that is not the one behind it (`backWords`). The step is
never wrong: it is the browser's own one step back. Found by reading in a
review, not reproduced.

**What is behind an entry.** Every navigation notes where its history entry
is (`noteVisit`, in the root layout's `afterNavigate`), keyed by SvelteKit's
own index in `history.state`, in `sessionStorage` (`tsundoku.history`):

- Inside a running page, a push is the index after the last note, so the
  entry behind it is the index before.
- **A page the browser loads whole** (a tag page, whose `tag-search` route is a
  server's redirect; a server redirect of any kind; a reload) starts its index
  at `Date.now()`, not at the last one plus one (`@sveltejs/kit`'s
  `client.js`, measured on 2.70.3), so the index before it is nobody's. Its
  first note says what is behind it: when that index is already noted, it is a
  reload or a return through history, and keeps what was behind it; when it is
  new, the entry behind is the last one this tab noted, but only when the
  referrer is the app's own origin (the app sent it here) and that entry is
  older. A bookmark, a typed address or another site's link has no such
  referrer, so nothing of the app is behind it. `document.referrer` is in
  every WebView the TV app runs on (`minSdk` 23); the Navigation Timing API
  is not needed for it.
- A page the back-forward cache restores runs no navigation; it is noted from
  `pageshow` so the tab's last note stays true.
- Only the entries the current one can walk back to are kept, 200 at most
  (`KEEP`): entries ahead of it and branches history dropped go.

When nothing reads the notes, nothing happens: they are the tab's, and go with
it. An older tab's bare map of index to address is read as notes without the
gaps.

**What it says.** A ← that names a screen (`← LIBRARY`, `← SERIES`,
`← BROWSE`, `← SOURCES`, an `aria-label` like "Back to BROWSE") keeps its name
when the entry behind shows that screen (the same path, whatever its query),
and says `← BACK` (`aria-label` "Back") when the step lands on another screen;
with nothing behind it keeps its name, since it then opens that screen itself
(`backWords`). The comparison is for the words only, never for where it goes.
The server draws the name; the words change once the page runs, and the link
keeps the width its name gave it, so the bar does not move. A ← that names no
screen ("Back") is unchanged. On a translated screen (HELP, its topics, GET
STARTED) the other-screen word is the page's language too: `backLink`'s `back`
option takes `m.name_back()`, `← VOLTAR` under `pt-BR`; every other ← says the
English `BACK`, as the screens they sit on are English.

Back links, with what each says and where it lands:

| ←                                                                                                | Names                                                        | Behind is that screen | Behind is another screen | Nothing behind                      |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | --------------------- | ------------------------ | ----------------------------------- |
| The series screen's ← (`series/[id]/+page.svelte`)                                               | LIBRARY, a shelf, a person, HISTORY, BROWSE, SOURCES, a Work | its name, one step    | `← BACK`, one step       | its name, opens its address         |
| The readers' ← (Chrome, TextChrome), the player's two ←s                                         | "Back to the series"                                         | the same, one step    | "Back", one step         | the same, the series                |
| ← SERIES: the image reader's, the player's, the end page's, the online wait's, the text screen's | SERIES                                                       | `← SERIES`, one step  | `← BACK`, one step       | `← SERIES`, the series              |
| The Work's ← LIBRARY (`work/[id]`)                                                               | LIBRARY                                                      | `← LIBRARY`, one step | `← BACK`, one step       | `← LIBRARY`, the library            |
| The person view's ← (`+page.svelte`), `/downloads`' ←                                            | "Back to library"                                            | the same, one step    | "Back", one step         | the same, the library               |
| BROWSE's ← (`browse/+page.svelte`)                                                               | "Back to the library"                                        | the same, one step    | "Back", one step         | the same, the library               |
| EXTENSIONS' ←, a source's catalog's ← (`browse/extensions`, `browse/[source]`)                   | "Back to BROWSE"                                             | the same, one step    | "Back", one step         | the same, BROWSE                    |
| A catalog opened from a tag (`from=`)                                                            | "Back to the preview" / "Back to the series"                 | the same, one step    | "Back", one step         | the same, that preview or series    |
| A source's SETTINGS ← (`browse/[source]/settings`)                                               | "Back to EXTENSIONS" / "Back to <source>"                    | the same, one step    | "Back", one step         | the same, that screen               |
| The preview's ← (`downloads/source/[id]`)                                                        | BROWSE (its `from`) or SOURCES (the search)                  | its name, one step    | `← BACK`, one step       | its name, that list                 |
| `/downloads/search`' ←                                                                           | "Back to search"                                             | the same, one step    | "Back", one step         | the same, `/search`                 |
| The highlights' ← (`highlights/+page.svelte`)                                                    | "Back"                                                       | one step              | one step                 | the library, or `?series=`'s series |
| Duplicates' ← LIBRARY (`duplicates/+page.svelte`)                                                | LIBRARY                                                      | `← LIBRARY`, one step | `← BACK`, one step       | `← LIBRARY`, the library            |
| `/links`' ← SERIES / ← LIBRARY (`links/+page.svelte`)                                            | SERIES (one series) or LIBRARY (the queue)                   | its name, one step    | `← BACK`, one step       | its name, that screen               |
| SETTINGS' ← LIBRARY (`settings/+page.svelte`, not on the desktop, which draws none)              | LIBRARY                                                      | `← LIBRARY`, one step | `← BACK`, one step       | `← LIBRARY`, the library            |
| WORDS' and HISTORY's ← LIBRARY (`words/`, `history/+page.svelte`)                                | LIBRARY                                                      | `← LIBRARY`, one step | `← BACK`, one step       | `← LIBRARY`, the library            |
| HELP's and GET STARTED's ← (`help/+page.svelte`, `start/+page.svelte`), translated               | LIBRARY (`BIBLIOTECA`)                                       | its name, one step    | `← BACK` (`← VOLTAR`)    | its name, the library               |
| A HELP topic's ← (`help/[topic]/+page.svelte`), translated                                       | HELP (`AJUDA`)                                               | its name, one step    | `← BACK` (`← VOLTAR`)    | its name, HELP                      |
| IMPORT's ← LIBRARY (`import/+page.svelte`); a backup's TV refusal, progress and result           | LIBRARY                                                      | `← LIBRARY`, one step | `← BACK`, one step       | `← LIBRARY`, the library            |
| A backup's preview's and refusal's ← BACK (`import/[id]/+page.svelte`)                           | nothing: `← BACK`                                            | one step              | one step                 | IMPORT's pick screen                |

For example: library → series → reader, then the reader's ← is one step to the
series and the series' ← one more to the library; the library's CONTINUE ▶ →
the reader, and the reader's ← is one step to the library and says "Back";
inside a source's catalog, POPULAR → LATEST → a preview, and the preview's ←
is LATEST, LATEST's ← (saying "Back") is POPULAR, and POPULAR's is BROWSE.

Where two of these open each other, both are back links, so they never
alternate. HELP → a topic: the topic's ← HELP is one step back to HELP, and
HELP's ← LIBRARY one more to the library; after the topic's → to the next
topic (a way on, a push), ← HELP is one step back to the topic before, saying
BACK. IMPORT → the upload's preview (a push, `goto`): the preview's ← BACK is
one step back to IMPORT, and IMPORT's ← LIBRARY one more. IMPORT on the
preview ends in no redirect: the action answers `{ started: true }` and the
same entry turns to the progress and then the result as the page polls it, so
their ← LIBRARY steps back to IMPORT's pick screen, saying BACK; nothing behind
them is a 404, so they are back links, not "Screens that are gone". The progress
view's poll stops refreshing once a back step has begun
(`refreshUnlessLeaving`, `src/lib/refresh.ts`): SvelteKit's `invalidateAll`
takes over a navigation in flight, so a tick during the step would cancel it
and redraw the progress with the address already on IMPORT. A form does
the same to a tap: `use:enhance` reads the screen's data again once its answer
arrives (REFRESH's reads it twice), and a link pressed in that instant was
taken over and did nothing. So the root layout presses such a link again, once
(`retryDroppedLinks`, `src/lib/refresh.ts`), on every screen: only a plain link
(a push), only when SvelteKit ended it as taken over ("navigation aborted"),
not cancelled on purpose (the deploy guard's whole load), only when nothing
newer has started (a second tap, back or forward, a screen's own `goto`) and
the address is still where it was pressed. SvelteKit runs no `beforeNavigate`
for a navigation started while another is on its way, so a newer one is told
by `navigating` naming another destination, by an arrival since the press, or
by the address having moved. Back and forward are never retried, since they move the
address first, nor a `goto`, whose `replaceState` the navigation does not
carry; a whole load has nothing in flight to take over
(`tests/series-edit-flow.e2e.ts`, "a link pressed the moment a form answers").
A poll is a refresh nobody asked for, so it goes through `refreshInBackground`
(`src/lib/refresh.ts`), which skips while any navigation is on its way and
while a back or forward step has moved the address off the screen (a popstate
moves `location` before `navigating` shows anything); a screen that polls and
is left by a back step it starts itself uses `refreshUnlessLeaving`. The polls
ask through `pollWhileVisible`, the same file: again a set time after each
answer, never on a clock, and nothing while the tab is hidden, asking once at
once when it is shown again. The library's import poll (2 s), KEEP OFFLINE's
strip on the series page (1 s) and a server's series page while a book
downloads (1 s) use `refreshInBackground`; a book sent whole's download page
(500 ms), whose ways out are its ← and the system's back, uses
`refreshUnlessLeaving` (`tests/refresh.spec.ts`; `tests/browse-opds.e2e.ts`,
"KEEP OFFLINE's poll never takes over ← or the system's back").
HISTORY's
EARLIER → pushes `/history?before=…`, the same path: its ← LIBRARY is then one
step back to HISTORY's first page, saying BACK, as the browser's back would.
SETTINGS' section index (on a wide screen) scrolls to the section and replaces
the address's hash instead of pushing it ([`SETTINGS.md`](SETTINGS.md),
"Layout"), so section taps leave no entry for the ← to land on first.

**Not ←s, and not back links:**

- **The end page's WORK and LIBRARY** name where they go, on from the end of a
  book: they go back over history to that screen when it is within ten
  entries, so it comes back as it was left, and otherwise open it
  (`returnLink`, the path match the ←s had).
- **Leaving a screen an action ended** (DELETE on the series, `leaveDeleted`;
  DELETE on the end page, `afterDelete`) goes back over history to the screen
  it names (`stepsBackTo`), since one step could land on the deleted series'
  own reader; with none, it replaces ("Screens that are gone").
- **`/links` after a decision that ends the review of one series** steps back
  to that series when it is the entry behind (the TO LINK count asked again
  first, since a popstate reruns the series' load and not the layout's), and
  otherwise opens it in the review's place.
- **The edit page** (`series/[id]/edit`): its ← and CANCEL are back links, and
  with changes not saved every way out asks first (`beforeNavigate`,
  [`SERIES.md`](SERIES.md), "The edit page"). SAVE goes one step back when the
  entry behind is the series, and otherwise opens the series in the page's place,
  so back never lands on a page already saved.
- **The series outline's ←** (`SeriesOutline.svelte`, drawn by the root
  layout while a series' load is on its way) does what the series' own ←
  would, from wherever history is. On a tap or a link the series has no
  history entry yet (SvelteKit pushes it only once the load answers), so it
  stays on the screen being left: a navigation to the address the window
  shows, in its place, as the stalled band's ← BACK does (`stayOnDrawn`), which
  ends the one on its way; a step back from there would land one screen too far.
  On a back or forward trip the browser is already on the series' own entry
  (only the page drawn is still the old one), so it steps back from there
  like the series' ← (`goBackTo`), never writing the old screen's address
  over the series' entry. And when a back or forward is taken while the series
  is on its way (SvelteKit runs no `beforeNavigate` for it), the window is on
  that step's destination, neither the series' entry nor the screen's, and the
  series will not come: it steps back to the screen drawn, as far as the window
  moved, as the stalled band's ← BACK does there. So it lands on the screen its
  word named, asks nothing (the page drawn is the one landed on), and leaves
  the destination's entry where it was; a navigation to the window's address
  would have opened the destination instead, and waited on it.
  Which case it is, is read from history indexes (`leftDrawn`,
  `src/lib/back.ts`): the entry the screen drawn arrived on and the navigation
  that drew it (`noteVisit`), and the entry a back or forward trip went to,
  noted as it began (the root layout's `beforeNavigate`, `noteNavigation`).
  The window on the trip's entry is a trip. On another navigation's entry it
  steps to the drawn entry. On one of the drawn screen's own entries it stays
  in place: the one it arrived on, or one it added with no navigation (a hash
  link, which SvelteKit numbers on with the same navigation index and the app
  never notes). Moved means onto another navigation's entry, not any index past
  the drawn one: a step from a hash link's entry back to the screen's would be
  one SvelteKit takes without a navigation, which ends no wait. It was once asked of the navigation's type alone, which a back
  taken during the wait never reports, and before that read off the addresses
  (the window's against the page's), which a screen that takes a parameter off
  its own address with `replaceState` (the search's `go=1`) makes differ on a
  tap too, and the ← then stepped one screen too far.
  It says LIBRARY when it lands on the library and BACK otherwise: on a trip,
  the entry behind, worded as `backLink` words it; otherwise the screen drawn.
  It cannot name the screen as the series' own ← does, which
  takes its name from the series' data.
  With nothing of the app behind on a trip, it opens the library in place,
  where the series' own ← opens the screen its data names (HISTORY, a shelf,
  a Work: `backTo` in `series/[id]/+page.server.ts`, from the shelves and the
  Works in the database). The outline has neither while the load is on its
  way, so the library is the one address it can stand behind.
  Without script it is a link to the library.
  Tested in `tests/back-link-flow.e2e.ts` (a tap from the library, a back
  trip, and a tap from a search that took `go=1` off its address, each with
  its word; a back taken while the series loads, from the library and from
  the search, each landing on the screen drawn in its own entry with every
  page's data held; a back taken before the outline shows, which then
  names the search it steps back to; and a hash link on the library before the
  tap, after which one press ends the wait in place, in the hash link's
  entry).
- **Steps inside a flow stay as they are**: ← CANCEL, MOVE's
  (`series/[id]/move`), the pair page, the book view's ← inside the series
  screen (a `?book=` step), `/search`'s ←, which steps back while
  SELECTing (its own `back()`, a SELECT rule), and a backup's CANCEL and
  CHOOSE ANOTHER (`import/[id]/+page.svelte`), links to IMPORT's pick screen.
  After one of those, each ← is a step back through what was walked, which
  cannot cycle, since no ← pushes.
- **The other loading outlines' ←** (`WaitingScreen.svelte`, drawn by the
  root layout while HISTORY's or a person's load is on its way)
  stay plain links to the library. The screen on its way has no history entry
  yet, as with the series outline above, so a step back would land one screen
  too far; were they to follow the series outline, it would be with its `stay`
  and `leftDrawnNow`/`stayOnDrawn` (`src/lib/back.ts`), not a bare
  `use:backLink`.
- **Ways on that are not ←s**: GET STARTED's band, "BACK TO GET STARTED →"
  (`StartTrail.svelte`), and a HELP topic's ← and → to the topic before and
  after (`help/[topic]/+page.svelte`, `nav.near`): links, pushed.

Every screen-level ← in the app is a back link; what is not is listed above
(steps inside a flow, ways on, and the exits of a screen an action ended).

Tested in `tests/back-link.spec.ts` (the rules), `tests/back-link-flow.e2e.ts`
(library, series, reader, CONTINUE, /links, highlights, duplicates, a page
opened directly, and "the screens the sidebar opens": SETTINGS, WORDS,
HISTORY, HELP and its topics, GET STARTED, each by a tap, a forward step, a
reload and a direct opening; SETTINGS from a series; HISTORY's EARLIER;
SETTINGS' index; HELP in Portuguese), `tests/import-flow.e2e.ts` (IMPORT, a
backup's preview and its result), `tests/browse-back-walk.e2e.ts` (BROWSE's
walk, with no ← alternating) and `tests/library-flow.e2e.ts` ("the app's own ←
buttons come back…", the place on the shelf).

## From a source

A source's preview (`/downloads/source/<id>`) knows where it was opened from:
a source's BROWSE page (its `from`), else the search (`/downloads/search`, with
its `q`). Its ← says BROWSE or SOURCES and goes there.

That origin outlives the preview. + ADD TO LIBRARY, ADD AND
DOWNLOAD, and opening the preview of a series that is already in the library
all land on the series with `?from=<origin>`, as does a BROWSE tile of a series
already in the library, which opens the series directly. The series' ← then says
BROWSE or SOURCES and, with the source's page behind it, goes back to it in
history, so its results come back as they were left; with nothing behind it
opens that page.

The origin rides in the URL, so it is accepted only as an in-app path to a
source's BROWSE page or to the search (`sourceOrigin`,
`src/lib/library/origin.ts`, after the URL is normalised): an absolute URL,
`//host`, a backslash or a path that climbs out with `..` is ignored, and ←
says LIBRARY. Tested in `tests/origin.spec.ts`, `tests/browse-online.e2e.ts`
(BROWSE, the already-added preview, the refused origins) and
`tests/downloads-flow.e2e.ts` (SOURCES, with the query).

A source's BROWSE page opened from a tag (an author, an artist or a genre on a
preview, a tag on a series: [`BROWSE.md`](BROWSE.md), "Arriving from a tag")
carries `from=<that preview or series>`, and its ← says "Back to the preview"
or "Back to the series". These ←s, and the preview's own, were plain links once: a source's list and its tag search share the path `/browse/<id>`, so a
back link's path match stepped onto the tag search the reader came through
instead of the preview it named, and the two ←s alternated for good; and a tag
page is a whole page load, where the app's history notes began again. What
replaced that: a ← is one step back, with no path to match, and a whole page
load the app sent notes the entry behind it (above), so these are back links
now and alternate with nothing. Back from a preview is then a popstate: the
root layout puts the tile's focus back (`restoreFocus`) and the catalog's
snapshot its place. `from=` still names the address ← opens when nothing is
behind (a tag search opened directly), and with it what ← is called. It keeps
`from` on every way to another list of the same source (POPULAR, LATEST, its
search, FILTER's APPLY and RESET, MORE, SETTINGS and back), so that address
stays the preview's after the reader has looked around, though one step back
is then the list before, and ← says "Back". Only an in-app
`/downloads/source/<id>` or `/series/<id>` path is accepted (`backOrigin`,
`src/lib/library/tag-search.ts`); anything else leaves ← on BROWSE.

The series is the same. Opened from the catalog (`/series/<id>?from=/browse/<id>`),
then a tag, `IN <SOURCE>`, and "Back to the series", its own ← lands on the
catalog, not on the tag search, round after round: "Back to the series" was
a step back, so the search is ahead of the series in history, never behind
it, and the series' ← is one step back too. Tested in
`tests/browse-tags.e2e.ts` ('a series opened from the catalog: IN TAG SOURCE,
back to the series…'), by clicks, two rounds.

What still matches a screen by path alone, query left out: the words a ←
says (`backWords`: its name whenever the entry behind shows the same path) and
the series' DELETE (`stepsBackTo`, the nearest entry of the path its ← names;
"Screens that are gone"). A source's list and its tag search are one path, and
neither compares the query: a ← that says the source's name over its tag search
names the screen it lands on, a source's page in another list, as the library's
← names the library over a shelf; and DELETE goes back to the nearest entry of
the source's page, which is the one the series was opened from in every way the
app can now make (a series opened from a tag search's tile is opened from that
search). Comparing what makes two addresses the same list would need the
catalog's own `listKey` in `back.ts`, a second copy of a rule that changes with
the catalog. Pinned in `tests/back-link.spec.ts` ('a source's path is matched
without its query…').

A source's SETTINGS has one more origin: **EXTENSIONS**. EXTENSIONS' SETTINGS cell sends `from=/browse/extensions?<its tab and
filters>` (no open sheet: `extensionsFrom`), and the settings page's ← then
says "Back to EXTENSIONS" and returns to the list; opened from the source's
page it says "Back to <source>" and returns there, keeping a tag's origin as
above. Either way ← is a back link (`backLink`): one step back in history when
the app is behind (a reload of the settings page keeps what was behind it), so
the list is as it was left; with nothing behind (a new tab, a bookmark) it
opens the address in the settings' place. Only the
settings page accepts EXTENSIONS (`settingsOrigin`, tag-search.ts): its path
must be exactly `/browse/extensions` as typed, and every refusal
`backOrigin` makes holds for both, the encoded spellings included (`%2F%2F`,
`%5C`, and a `.`/`..` segment spelled out or as `%2e`, which `backOrigin`
refuses even when the climb lands on an accepted screen).
Tested in `tests/tag-search.spec.ts` and `tests/browse-settings-back.e2e.ts`.

## From a Work

A Work's run rows open their series with `?from=work:<id>` (`tests/work/[id]/
Run.svelte`), and the series' ← then says `← <WORK>` -- `← THE BREAKER` -- and
opens the Work, as a back link: one step back when the Work is behind it, the
Work's address when nothing is.

The id is a claim, not a fact. `backTo` in
`src/routes/series/[id]/+page.server.ts` accepts it only when it is a positive
integer _and_ the series really is a part of that Work; anything else -- a
stale id, a hand-typed one, a Work that has since ended -- says `← LIBRARY`
rather than lying or 404ing. Tested in `tests/work-row-frame.e2e.ts`.

## From the highlights page

`/highlights` ([`HIGHLIGHTS.md`](HIGHLIGHTS.md)) keeps everything it
shows in its URL: the kind, the series, NO WAY BACK, the search and the open
item (`?open=`). Opening an item replaces the history entry rather than adding
one, so ← leaves the page instead of stepping back through the items read.
Its own ← (the phone and the tablet: the desktop has the sidebar) is a back
link: one step back to wherever it was opened from, and with nothing behind
the library, or with `?series=` that series' screen, where its row was.
A highlight's → goes to the place it came from (the reader, at the quote's
paragraph or the page), and is not drawn once the place is gone.

It is reached from the desktop sidebar's foot, **HIGHLIGHTS** after HISTORY,
and from **MORE**'s same row on the tablet, the phone and the TV, both with the
count and both absent while there are none; and by `/highlights` in a bar.

## Screens that are gone

Some actions end what their own screen shows, then redirect somewhere else:

| Action, on the screen it ends                             | Goes to                  |
| --------------------------------------------------------- | ------------------------ |
| GROUP (a singleton, from its suggestion)                  | the new series           |
| UNGROUP, or the UNDO after SERIES CREATED                 | the library              |
| TAKE OUT or MOVE TO… on the series' last book             | that book, or its target |
| TAKE OUT of a Work's second-to-last, or UNGROUP on a Work | the library              |
| HIDE, with reveal off                                     | the library              |
| DELETE on the series' last book                           | the library              |
| DELETE on the reader's end page                           | the library              |

HIDE covers both answers a Work's HIDE can give. `HIDE ALL n` (`HIDE ALL`
with reveal off, when the count would be only the visible parts) redirects with `band=hidden` and
`TAKE OUT` with `band=taken-out`, so the library's band says which of them
happened -- a Work hidden whole, or one series on its own again, naming the Work
it left when that Work ended. UNDO from that band leaves the page it was on.

Followed as an ordinary navigation, each one would push a new history entry
on top of a screen that no longer exists, so the system's back (a swipe on
Android) would land on a 404. Each **replaces** the gone screen in history
(`replacing` / `settleReplacing` in `src/lib/back.ts`), so back goes to
wherever that screen was opened from. DELETE on the series itself does the
same (`leaveDeleted`), and so does DELETE on the reader's end page
(`afterDelete`, which steps back to the library when it is in the trail).

**A preview ends in the same way**. + ADD TO LIBRARY and
ADD AND DOWNLOAD end the preview, so the series they open takes its history
entry rather than a new one: one swipe back from the new series is the catalog
it was found in, at the place it was left ([`BROWSE.md`](BROWSE.md), "The add
replaces the preview"). The ADDED band's **UNDO** ends the series in turn, so
it replaces the series' entry too and lands on the preview with its `from=`
kept: one swipe back from the preview is the catalog, and the preview's
← still says BROWSE ([`SERIES.md`](SERIES.md), "The ADDED band's place in
history"). The hidden band's UNDO, on the source page's route, does the same:
it replaces its landing's entry and hands the preview the catalog the ADD
recorded ([`BROWSE.md`](BROWSE.md), "The add replaces the preview"). An ADD
found by a search hands its query back as well (`q`), so the preview's ← is
that search with its results. Without script either 303 is a full navigation,
which no page can replace, and it still pushes.

GROUP from the library or a person page still pushes: the screen it was sent
from is still there to go back to.

Only the entry being left is replaced. A gone series further back in history
(opened, left, then grouped from somewhere else) still answers 404 if the
back gesture walks that far.

Tested in `tests/books-flow.e2e.ts` ("grouping from a single book's own
screen, then back…"), which fails without it.

## A screen being left writes nothing

A screen keeps its own place in its URL with `replaceState`: the image reader
writes `?p=` and the text reader `?at=` 800 ms after they settle, so a reload
comes back to the page. Such a write lands on whatever history entry is current
when it fires, and a reader stays mounted while the screen it is going to
loads. BACK to the series moves the browser's entry first, and an unguarded
reader timer would then write `/read/<id>?p=1` onto the series' entry: the
series screen drawn under the reader's URL, and its reload, share or BACK
going to the reader. A late `goto` is worse: it replaces the navigation away with one back in.

So nothing late writes the URL or navigates once a reader is on its way out
(`leavingReader()` in `src/lib/reader/leaving.ts`): a navigation to another
screen has begun (`navigating.to`), or the window no longer shows this reader.
The window is read for the moment after a popstate BACK has moved the browser
and before SvelteKit's `navigating` says so. It is another screen when its path
is not a reader route at all (`resolve('/read/[entry]', …)`'s shape, the base
included, one segment after `/read/`), or another reader entry than this one's.
"This one's" is not simply `page.url`: SvelteKit's `replaceState` sets only
`page.state` and leaves `page.url` at the last real navigation, and the text
reader moves between chapters in place, writing `/read/<next id>` with
`replaceState`. So a reader that moves the window itself says so
(`readerMovedTo(path)`, right after the write), and the guard takes that path
as its own until the next real navigation, which `afterNavigate` reports
(`forgetReaderMove`); an invalidation gives `page.url` a new object for the same
entry and isn't one. Comparing against `page.url` alone
would freeze the text reader's `?at=` and its progress after the first settle
in the second chapter it reads into. Each reader's
`beforeNavigate` also drops its settle timer when it leaves the reader route
(its `close` event carries the place). Moving between chapters, `/read` to
`/read`, is not leaving. The writers it covers, every one in
`src/routes/read/`:

| Writer                                                 | Late?                         | Guarded |
| ------------------------------------------------------ | ----------------------------- | ------- |
| Image reader's settle (`?p=`)                          | a timer, 800 ms               | yes     |
| Text reader's settle (`?at=`)                          | a timer, 800 ms               | yes     |
| The strip's crossing (`goto` into the next chapter)    | a scroll still gliding        | yes     |
| A paged turn landing (`next()` / `prev()` past an end) | the slide's 220 ms            | yes     |
| A turn queued during a slide or a settle-back          | taken after the 220 ms        | yes     |
| The player's end flowing into the next episode         | the video's `ended`           | yes     |
| An edition switch, CH. ←/→, CONTINUE ON, ▶ NEXT        | the user's own press, at once | no      |

**An in-place write keeps the history entry's own URL too**.
SvelteKit stores each history entry's URL in its state (`sveltekit:pageurl`,
set by `replaceState` at `client.js:2573`, @sveltejs/kit 2.70.3), and a
popstate into the entry navigates to that URL, not to `location`
(`client.js:2883`). `replaceState` writes it from `page.url`, which stays at
the last **real** navigation, so a reader that moves its chapter (the text
reader) or its page (either reader) in place would leave history naming the
old one: BACK to the series and forward again would load the chapter the
reader was opened at, not the one read on to, while the address bar said the
right chapter (a popstate navigation never rewrites the entry itself,
`client.js:1873`). `keepHistoryUrl()` (`src/lib/reader/history.ts`) patches
that key after each of the readers' own writes.

Tested in `tests/reader-flow.e2e.ts` and `tests/text-reader-flow.e2e.ts`
("left at once, … never writes …onto the series it went back to"),
which hold the series' data past the 800 ms and fail without it.
`tests/text-reader-flow.e2e.ts` also reads on into a third chapter, in PAGED
and in SCROLL ("…read on into a third chapter: the URL and progress follow
every chapter…"): the window names each chapter's entry, a `page` event carries
it, and a reload opens the last one. Both fail with the `page.url` comparison.
The history-URL cases go to the series and back by history: the text reader's
("history into the reader entry after an in-place chapter move opens the
chapter read on to, at its place") and the image reader's in incognito
("history into an image reader entry opens the page it settled on, in
incognito too"), where only the entry's URL can carry the page.
