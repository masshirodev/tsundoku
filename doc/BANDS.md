# Bands, and which ones can be dismissed

A band is the strip under a screen's bar that says one thing and offers one
act. `src/lib/components/chrome/Band.svelte` draws most of them; a few are
`Banner.svelte`'s. This is the account of which of them carry a ✕, and why.

## The rule

- **A band that reports something that already happened gets a ✕.** ADDED,
  MOVED, HIDDEN, a refusal: done, and being told so again helps nobody.
- **A band that says what is true now does not.** SCANNING while it runs,
  offline, a source not answering, incognito: hiding one of those would hide
  the truth, and the band goes by itself when the thing stops being true.
- **A band that is both gets no ✕ of its own**, and is named below.

The ✕ only clears the band. **It is not UNDO: the thing stays done, and UNDO
goes with the band**: a band's UNDO is only offered for as long as the band
is there.

A screen turns the cell on by passing `ondismiss` to `Band`. The cell comes
after the band's action, 48 px wide, inside the band's own height, so its hit
area stops at the hairline and cannot overlap the band below. Its accessible
name is `band_dismiss` ("Dismiss this band"), chosen to contain no control's
word ([`I18N.md`](I18N.md)). On a TV it is a focus stop after UNDO.

### Where a dismissed band stays gone

| Where the band lives                       | What ✕ does                                                                            | Stays gone                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| The URL (`?added=`, `?moved=1`, `?band=`)  | `clearBandUrl`: a replacing navigation without those parameters, no scroll, focus kept | A reload, and Back: the entry was replaced           |
| A form answer (`form`)                     | Remembers that answer object (`latest` is null while it is the one drawn)              | Until the next answer: a new `form` is a new band    |
| The page's own state                       | Clears it                                                                              | Until the event happens again                        |
| The workstation (`scan_jobs.dismissed_at`) | `?/dismissScan` with `stay=1`                                                          | Every device. A second tab's ✕ is the same row again |

**Two URL bands' ✕ in quick succession clear both**: while the first ✕'s
navigation is still landing (a slow load), the second builds on where the
first is going, not on the address still shown, which holds the first band's
parameters (`clearBandUrl`'s `pendingClear`; `band-dismiss-flow`, "two ✕
during a slow load").

**A URL band's names are said once**, in a plain module beside its route that
imports nothing of the server's (SELECT's imports `PACKAGE_ID`, a plain
module of `$lib`'s; the others import nothing at all), so its ✕ and its
writers read the same list:

| Band                                         | Its list                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The library's (`band`, `name`, `n`, `facts`) | `HOME_BAND_PARAMS`, `src/routes/home-band.ts`                                              |
| The series screen's eight                    | `SERIES_BANDS`, `src/routes/series/[id]/series-bands.ts`, one list a band                  |
| BROWSE's ADDED                               | `ADDED_PARAMS`, `src/routes/browse/added-band.ts`; its ✕ takes `ADDED_DISMISS`, with `new` |
| CONCEAL's                                    | `CONCEAL_PARAMS`, `src/routes/browse/conceal-band.ts`                                      |
| SETTINGS' sign-in band                       | `SIGNIN_PARAMS`, `src/routes/settings/settings-band.ts`                                    |
| EXTENSIONS SELECT's                          | `BAND_PARAMS`, `src/routes/browse/extensions/select-band.ts` ([`BROWSE.md`](BROWSE.md))    |

Each writer builds its query through its module's own function
(`homeBandQuery`, `seriesBandQuery`, `setAdded`, `concealQuery`,
`signinQuery`, `bandQuery`), which takes only that list's names by type (the
first five walk the list, in its order, which is the order their writers
wrote before): a name a writer starts writing goes into the list, or
`yarn run check` refuses it, and so ✕ clears it. The ADDED band's ✕ also
takes `new`, its + NEW SHELF sheet open, which the band writes itself. The
ADDED band's two posts without script (a chip's `?/shelve` and UNDO's
`?/undoAdd`) build their addresses through `addedPost`, which walks
`ADDED_PARAMS` the same way and encodes each value as the band always did,
with the screen's `from` where the band wrote it; BROWSE's source page takes
what it keeps as the list pages on and what its other links drop from the same
module (`ADDED_KEPT_ON`, the band's names less `refused` and `catalog`;
`ADDED_SAID_ONCE`, what its ✕ takes less `catalog`, which rides every
link). The sign-in band's three ways back all build it through
`signinQuery`: the server's own sign-in route
(`settings/catalogues/[service]/+server.ts`), the public app's load and the
tab's page (`return/+page.server.ts`, `return/+page.svelte`). The tab's page
first narrows its action's answer with `signinOutcome`, which says `failed`
for any word outside `SIGNIN_OUTCOMES`, as the band reads one.

`tests/band-params-db.spec.ts` reads each writer's address against its band's
list, and between them a band's writers write every name it holds. The
server's writers are driven as SvelteKit drives them, with the library stood
in for: the actions (the Work screen's TAKE OUT and UNGROUP; the series
screen's HIDE ALL, TAKE OUT, MOVE BACK, UNDO of a move, RENUMBER, UNGROUP, a
season taken out and ADD TO SHOW; MOVE's screen; the library's GROUP, as a
show and into a series; the preview's ADD and ADD AND DOWNLOAD, inside reveal
and out; a source page's UNDO refused once its source is not found; CONCEAL),
the public app's load and the server's sign-in GET (refused, unconfigured,
signed in and failed). The writers that run in the browser cannot be driven
from a unit case, a component's markup and a client `goto`, so the functions
they write through are read instead: `addedPost` against the bytes the band's
hand-written template wrote, the source page's two lists against their
members, and `signinOutcome` over every outcome and stray answers.

**A URL band's ✕ navigates, and SvelteKit resets `form` on navigation**, so it
also clears any form-answer band on screen, and that band's UNDO goes with it
(measured in `band-dismiss-flow`). A form-answer band's ✕ does not touch the
URL's bands.

A new event brings a new band, however recently the last was dismissed. Bands
stack, so one going moves the next up under the pointer, which is fine; the
second press of a double tap must not take that one too, so a press inside
400 ms of a band a ✕ removed does nothing. Only a ✕ starts that wait: a band
that a new answer replaced has not just been pressed.

### `?added=` on the series screen means three things

| The URL                                       | `added` is             | Read by                             |
| --------------------------------------------- | ---------------------- | ----------------------------------- |
| `?added=<source id>&queued=N`, after ADD      | The source id          | ADDED TO THE LIBRARY (`addedFrom`)  |
| `?moved=1&added=N&kept=N`, after a MOVE       | A count of chapters    | MOVED's detail (`moved.added`)      |
| `?created=N&order=…&added=1,2`, after a GROUP | Entry ids (or volumes) | The created band, and its `undoAdd` |

`addedFrom` is null when `moved=1` or a `created` parameter is present, so
ADDED TO THE LIBRARY draws only after an ADD. Read without that rule, a move's
count passes as a source id: an ADDED band would draw above MOVED, and its
UNDO would post `?/undoSourceAdd` for a series that was moved, not added.

Because the created band reads `added` to tell a new series from books added
to an existing one (`?/ungroup` against `?/undoAdd`), no other ✕ may remove
`added` from under it.

## Every band

### Dismissable

| Screen                              | Band                                                                                                       | Lives in                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Library (`src/routes/+page.svelte`) | `… IS NO LONGER A WORK`, `… HIDDEN`, `HIDDEN · TAKEN OUT`, `UNGROUPED · …`                                 | URL (`band`, `facts`, `name`, `n`)                             |
| Library                             | Work made, `ADDED TO …`                                                                                    | Form answer                                                    |
| Library                             | HIDDEN (loose or whole) with UNDO                                                                          | Form answer                                                    |
| Library                             | A refused UNDO, `NOTHING CHANGED`                                                                          | Form answer                                                    |
| Library                             | `SHOWN · …`                                                                                                | Form answer                                                    |
| Library                             | REFRESH's batch band                                                                                       | Form answer                                                    |
| Library                             | `IMPORT FINISHED` (a `Banner`)                                                                             | The workstation                                                |
| Series (`series/[id]/+page.svelte`) | `ADDED TO THE LIBRARY` after an ADD, and its shelf chips with it (one URL)                                 | URL (`added`, `queued`)                                        |
| Series                              | `MOVED TO …`                                                                                               | URL (`moved`, `added`, `kept`, `lost`)                         |
| Series                              | The kind switch done, with UNDO                                                                            | The page                                                       |
| Series                              | `SERIES CREATED`, `N … ADDED`                                                                              | URL (`created`, `added`, `order`, `unit`)                      |
| Series                              | A refusal, `NOTHING CHANGED`                                                                               | Form answer                                                    |
| Series                              | `N NOT AT THE SOURCE`                                                                                      | Form answer                                                    |
| Series                              | REFRESH's answer                                                                                           | Form answer                                                    |
| Series                              | `MARKED READ THROUGH`, `PUT BACK N CHAPTERS` (EPISODES, WATCHED on video)                                  | Form answer                                                    |
| Series                              | `ADDED TO … · PART`, Work made, `UNLINKED`, `PUT BACK · …` (an edit's UNDO), `TAKEN OUT`                   | Form answer                                                    |
| Series                              | `EDITED · …`, with UNDO                                                                                    | The app's memory, until the screen is left (`held.svelte.ts`)  |
| Edit (`series/[id]/edit`)           | Changes not saved, offline, a save not answered, the series gone: each is what is true now, with no ✕      | The page                                                       |
| Series panel (`SeriesPanel.svelte`) | `TAKEN OUT OF …`, `… IS NO LONGER A WORK`, `HIDDEN · TAKEN OUT`                                            | Form answer                                                    |
| Series panel                        | `NOT A SERIES · WON'T ASK AGAIN`, `NOT THIS · WON'T ASK AGAIN`                                             | Form answer                                                    |
| Pages (`PageGrid.svelte`)           | A cover set, with UNDO                                                                                     | The page                                                       |
| Work (`work/[id]`)                  | `TAKEN OUT`, `ADDED`, `RENAMED`, a refusal                                                                 | Form answer                                                    |
| History                             | `REMOVED · PROGRESS KEPT`                                                                                  | Form answer                                                    |
| History                             | `ADDED · PROGRESS KEPT`                                                                                    | The page                                                       |
| Downloads, a source's preview       | A refusal, `NOTHING CHANGED`                                                                               | Form answer                                                    |
| Extensions                          | A refusal, a refused command                                                                               | Form answer, the page                                          |
| A source's page                     | A refused command                                                                                          | The page                                                       |
| A source's settings                 | A refusal                                                                                                  | Form answer                                                    |
| BROWSE, a source's page             | `ADDED TO THE LIBRARY, AND HIDDEN` (`AddedBand`)                                                           | URL (`added`, `series`, `preview`, `queued`, `new`, `refused`) |
| BROWSE, a source's settings         | `N SERIES HIDDEN NOW` (`ConcealBand`)                                                                      | URL (`of`, `concealed`)                                        |
| BROWSE, every screen                | `ADDED 14 SERIES · …`, a press's result, with RETRY and UNDO (`PressBand`)                                 | The app's memory (`browseSelection`)                           |
| Duplicates                          | `KEPT B · A TO THE TRASH` and the other decisions, with UNDO                                               | The page                                                       |
| Duplicates, many at once            | `N BOOKS SETTLED · N COPIES WAIT TO GO`, with MOVE THEM NOW and UNDO                                       | The server: the batch still waiting                            |
| Library, duplicates moved           | How far the move is, then `N DUPLICATES WENT TO THE TRASH` (`DupesMove`)                                   | The server: the last move, until dismissed                     |
| Links                               | `LINKED · …`, `NONE OF THESE · …` and the other decisions, with UNDO                                       | The page                                                       |
| Highlights                          | `HIGHLIGHT DELETED`, a refusal                                                                             | Form answer                                                    |
| Highlights                          | `COPIED · N`                                                                                               | The page                                                       |
| Search                              | `HIDDEN`/`SHOWN` a Work whole, with UNDO                                                                   | The page                                                       |
| SETTINGS                            | The AniList/Ranobe sign-in band                                                                            | URL (`signin`, `service`)                                      |
| SETTINGS                            | `TMDB KEY SAVED`                                                                                           | Form answer                                                    |
| Layout, the web edition only        | `NOTHING CHANGED · …` after a takeover, with TRY AGAIN ([`WEB-EDITION.md`](WEB-EDITION.md), "Taking over") | Form answer                                                    |

**`IMPORT FINISHED` and the default shelf.** With no `?shelf=` in the URL the
library's default is the NEW shelf only while the import is current
(`scan ? 'new' : 'all'`), so its ✕ ends that view: at a bare `/` the grid goes
from JUST IMPORTED on NEW to ALL, without a navigation (measured in
`band-dismiss-flow`'s stored-band case). A library opened with `?shelf=` stays
on it. What else a ✕ changes depends on where its band lives (the table
above): a URL band's ✕ navigates and so clears a form answer too, while this
stored band's ✕ leaves the page's `form` alone. Its answer is never applied as
`form` (`keepForm`, which reads the page again instead), so a HIDE band on
screen keeps its UNDO (`band-dismiss-flow`, "IMPORT FINISHED's ✕ leaves a HIDE
band on screen").

### Says what is true now: no ✕

| Screen                        | Band                                                                      | Why                                |
| ----------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| Layout                        | Incognito, reveal                                                         | The state itself                   |
| Library                       | `SCANNING ON WORKSTATION`, offline, the update bands' running states      | While it lasts                     |
| A source's page, its settings | `NOT ANSWERING`, `DID NOT ANSWER`, `ASKED TO SLOW DOWN`, `FAILED TO LOAD` | A source not answering is true now |
| A source's page               | `PASSING THE SITE'S BROWSER CHECK`, `STILL ASKING`                        | A wait in progress                 |

### Both: no ✕ of the band's own

- **FIRST READ's variant of ADDED (`StartTrail`, on the series screen just after
  ADD, with its UNDO).** It says which step comes next as well as what was
  done, and the trail owns when it goes: its only ✕ is the trail's, which ends
  the GET STARTED trip ([`ONBOARDING.md`](ONBOARDING.md)) and the band with
  it.
- **`KEPT BOTH · 1 EARLIER DECISION COULDN'T BE CARRIED OUT`
  (`SeriesPanel`).** It reports the past and points at something still true:
  SEE DUPLICATES → leads to a decision that is still waiting.

### Banners

**A progress band's door is its end cell.** `Banner.svelte`'s `progress` kind
is a column (title and detail, the 4px bar, the meta line) at 16px/10px, and
with `cell` and `cellHref` a link after it: accent, as the action kind's cells
are, its own hairline against the column, the band's whole height (about 90px
on the four devices, 97 on a TV, so well over `--hit-min`), out to the band's
edge, and `data-focus-mark="in"`. It holds the door's words only; the count
beside it stays prose on the meta line (`metaRight`), so the cell fits a 360px
phone beside the title. Three bands carry one: the library's import bands,
`LOG →` (a backup importing, and a library file opening), to the job's own
entry in IMPORT LOG; the downloads page's three progress bands, `NEW →`, to
the last hour's arrivals on the NEW shelf, with `N DOWNLOADED IN THE LAST HOUR`
(`N IN 1 H` on a phone, `N IN THE LAST HOUR` on the episode lane) left as
prose; and THIS PHONE's keeping band, `ON THIS PHONE →` (`ON THIS TABLET →`),
to its settings. A scan's band with no door keeps its right side
(`<SOURCE> · 1 OF 3`) as prose and draws no cell. The band keeps
`role="status"`; `tests/closed-blocks.e2e.ts` measures the cell on the four
devices and a TV, and `tests/start-flow.e2e.ts` follows `LOG →`.

`Banner.svelte`'s `action` kind takes the same optional ✕ cell as `Band`
(`ondismiss`): after the action cell, its own hairline, 48px, plain rather
than accent, `data-focus-mark="in"`, named `m.band_dismiss()` unless the caller
passes a `dismissLabel` that says more. Two `Banner`s use it: `IMPORT FINISHED`,
whose ✕ follows TIDY NEW → (the accent action stays, and SEE LOG stays the
detail line's link), and `SERIES TO LINK` ([`LINKS.md`](LINKS.md)), whose ✕
follows REVIEW → under its own name, "Put away the series to link until the
count grows". `IMPORT FINISHED`'s ✕ is still a stored band's: it submits a
hidden `?/dismissScan` form with `stay=1` through `keepForm`, as the web
edition's scan end does, so its answer never becomes `form`. The update bands
and the other kinds have no ✕; only `action` takes one, because the others
are either true now (`progress`, `info`) or reveal's own (HIDE AGAIN).

**The double-tap guard is one, shared.** `Band.svelte`'s module script holds
when a band last went (`lastGone`) and exports `mayDismiss(timeStamp)` and
`dismissed()`; `Band` and `Banner` both use them, and so do the bands drawn
by hand: BROWSE's press band (`PressBand.svelte`, which sits above every other
band of a browse screen), and the decision bands of DUPLICATES and LINKS. So a
double press on one ✕ cannot reach the ✕ that moves up under it, whichever
component each band is (a form answer's `Band` over `IMPORT FINISHED`, for
one; the press band over `ADDED TO THE LIBRARY, AND HIDDEN`, for another). A
band that goes as its ✕ is pressed starts the wait there; one that goes later
(a URL band, when its navigation lands) starts it when it is destroyed.

**DUPLICATES' ✕ and a decision still waiting.** A KEEP or a fold is carried
out when the review is left, not when it is pressed ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md)).
Its band's ✕ takes the UNDO away, as every ✕ does, and leaves the decision
waiting as it was: leaving still carries it out.
`tests/band-dismiss-flow.e2e.ts` holds the cells and the guard.

### The save stack and sheets

A failed save's bands (`SaveBand`, [`WAITING.md`](WAITING.md), "Writes that
fail") are pinned to the bottom of every screen, over the scrim, and every
sheet, the bulk bar and every footer pinned at a screen's foot sit above them
by their height (`--save-band-h`), so the stack covers nothing and stays
pressable while a sheet is open. Which pinned
things follow it, and why a CSS variable, is `WAITING.md`'s.
