# Waiting

The time between a tap and the next screen, on every screen.

It's one state shared by every screen (`src/lib/waiting.svelte.ts`), started
and ended by the root layout from SvelteKit's `beforeNavigate` and
`afterNavigate`. No screen draws its own.

## The scale

`src/lib/waiting.ts` holds the thresholds:

| Since the tap | What's drawn                                                              |
| ------------- | ------------------------------------------------------------------------- |
| 0 – 150 ms    | Only the tapped element, holding its pressed inversion (`.nav-pressed`).  |
| 150 ms – 1 s  | The header's bottom rule becomes a 2px progress line over the old screen. |
| 1 s and up    | The next screen in outline.                                               |
| 10 s and up   | A band: `○ WORKSTATION NOT ANSWERING / ASKED 12 S AGO · STILL ASKING`.    |
| (web edition) | The same band says `○ STILL WORKING ON IT`: its server is the tab itself. |

A fast answer draws nothing but the pressed state, so nothing flashes.

The pressed state itself is the press layer's from the moment the pointer goes
down ([`MOTION.md`](MOTION.md), "Pressing"); `.nav-pressed` takes over at the
click and holds it to the next screen. When the next screen arrives it slides
in, and when its outline shows first, the outline is what slides in
([`MOTION.md`](MOTION.md), "Screens").

## The line

The line sits over the header's own hairline (`NavLine`, in `TopBar` and the
series screen's bar), so the header never changes height.

- It's ink while the workstation is working.
- It fills with accent as the screen's `__data.json` arrives, measured against
  its `content-length`. The fill moves in steps, with no easing.
- Nothing is faked: without a length, or before the first byte, it doesn't
  move. So `prefers-reduced-motion` has nothing to remove.

The bytes are counted by a small wrapper around `fetch` in `src/app.html`,
installed before SvelteKit starts and keeps its own reference. It passes the
same bytes straight through and only counts screens' data.

The top edge belongs to incognito's dashed rule and reveal's band and frame,
so progress never goes there.

## Outlines

The outline cells are flat panel grey, with grey bars where text will go.
They're never dashed, because dashed means "not stored yet". Nothing is
dimmed either, since dimmed already means "offline and not cached".

An outline fills the viewport and stops (`GridOutline` counts the cells from
the screen, not the shelf). It never scrolls, so it can't say how long a list
is or count a hidden series.

Per destination:

- **Library shelf → library shelf:** CONTINUE, the tabs and the KIND band
  stay as they are. The grid goes to outline, and the label's right side
  reads LOADING. A band tap (`?kind=`) is the same wait as a tab's
  (`tests/waiting-flow.e2e.ts` slows the band's MANGA).
- **Elsewhere → library:** header, tabs, the KIND band's row (empty grey
  cells: its counts are the next screen's to say) and the grid in outline
  (`WaitingScreen`).
- **Series:** opens once the line shows (150 ms), not the frame after the
  tap, with what the tapped tile knew (`SeriesOutline`). That's
  the real `SeriesPanel` in its `outline` mode:
  - cover, title, kind, rating, FAV and the list's counts are real;
  - rating and FAV already work;
  - alternate titles, the rows below and the list are outlined, the rows in
    the order the screen lands them: TAGS first where nothing folds, after the
    direction row and SHELVES in the fold (`tests/series-outline.e2e.ts`);
  - ▶ CONTINUE is drawn without its chapter and doesn't open until the chapter
    is known, so it can't open the wrong one.

  A series reached without a tile (a link) waits the full second and shows
  the outline with no title. The series screen usually answers in about
  50 ms, so an outline drawn at once would flash for a frame or two before
  the real one on most taps; on a slow network it shows as soon as the line
  does.

- **Person or tag page:** the name comes from the URL, so it's drawn in full
  over a grid in outline, from 150 ms as a series is.
- **History:** day labels and rows, all in outline.
- **Search** never outlines. The last answer stays up under the line, because
  it's closer to right than an empty list.

While an outline is up, the old screen stays mounted but hidden, so nothing on
it is lost.

## Not answering

From 10 s the band says how long it has been asking, and the request carries
on. ← BACK stays where you are, which ends the wait and asks the workstation
nothing. While the window is still on one of the screen's own history entries
(a tap or a link: the next screen's entry is pushed only once its load
answers), it navigates to the address the window shows, in its place, and a
parameter the screen took off its own address (the search's `go=1`, by
`replaceState`) stays off. The screen's own entries are the one it arrived on
and any it added with no navigation of its own: a hash link (`#…`) adds an
entry that SvelteKit numbers on but gives the screen's navigation index, and
the app notes nothing for it. But once the window has moved to another
navigation's entry (a back or forward trip, even one taken during the wait),
that entry is the destination's, so there ← BACK steps back through history to
the screen's own entry, as far as the window moved (`stayOnDrawn`,
`src/lib/back.ts`). Moved means onto another navigation's entry, not any index
past the screen's: a step from a hash link's entry back to the screen's would
be one SvelteKit takes without a navigation, which ends no wait. The screen
drawn is the one it lands on, nothing is fetched for it, and the destination's
entry stays where it was: the same back or forward reaches it later. The step
lands as a trip back does: at the place SvelteKit kept for that entry, or at
the top when it kept none (where the navigation in place left the library and
the search too, when measured), and with focus back on what the keyboard had
focused when the trip began. A second press before the step is taken does
nothing.
These bands say what is true now, so they carry no ✕ ([`BANDS.md`](BANDS.md)).

A page that has arrived and still waits on a source has its own words
([`BROWSE.md`](BROWSE.md), "Waiting, and without script"). In the web edition
the first of those is the engine's start, which every visit has: its steps
and seconds are `engineStartingLine`'s, beside the other lines here
([`BROWSE.md`](BROWSE.md), "While the engine starts").

The engine not answering is said with where it runs (`engineDownLine`): `ON THE
WORKSTATION`, `IN THIS TAB`, or on THIS PHONE `ON THIS DEVICE`.

The band has no CACHED · N →: reaching the cached shelf is itself a request to
the workstation that isn't answering. The offline states
([`OFFLINE.md`](OFFLINE.md)) take over once the device knows it's offline.

Most waits stay under the line's threshold on a home Wi-Fi: the library's
shelves answer in tens of milliseconds. The outline and the band are for a
sleeping workstation and poor Wi-Fi.

### One request: `send`

A screen's own request, a write above all, goes through `send`
(`src/lib/net/send.ts`), which answers `{ ok, status, body, lost, redirected,
res }` and never throws. It has a time limit, `ANSWER_MS` (20 s), on the
answer and its body: a workstation that stopped mid-answer (asleep, a tunnel
that dropped the connection without closing it) would otherwise hold a press
at KEEPING…, a rating with no band, or a queue's one sender, for good. A
request given up is `{ status: null, lost: true }`, the same as no answer at
all. A download can rightly take minutes, so the device cache's asks limit
only the wait for the headers (`until: 'headers'`) and stream what follows.
The timer is an `AbortController`'s, not `AbortSignal.timeout`, which the
Android app's oldest WebView can predate.

A form posted by `use:enhance` doesn't go through `send`, and SvelteKit's
fetch has no limit of its own, so an enhanced save form takes the same
`ANSWER_MS` through enhance's own controller: `formSave`, `formSaveOrUndo`
and `formSaves` (`src/lib/saves.svelte.ts`, `answerLimit`) abort it that long
after the press and clear the timer when the answer comes. The abort carries
a reason of its own, a `TimeoutError`: `enhance` returns without calling back
when its fetch fails with an `AbortError`, which is what a plain `abort()`
gives, so the save would be neither settled nor waiting, only silent. With
the `TimeoutError` the result is an error with no status, read as no answer.
The limit is not started where a POST given up has nowhere to wait: in a tab
and on THIS PHONE, whose server is the browser itself (where `send` still
limits every request); on an engine whose `AbortSignal` has no `reason`,
where the fetch fails with an `AbortError` whatever is passed, so a slow
answer cut off would be dropped unheard, and such an engine keeps waiting for
the answer as before; and on a press that never waits (+ NEW SHELF, UNHIDE,
the UNDO bands, REFRESH, FOLD), which has nothing to hand to the device. A
workstation that sends its headers and then stalls the body is not covered
yet: the abort then rejects enhance's `response.text()`, not its fetch, and
Chromium (153, measured) rejects that read with an `AbortError` even when the
abort carries a reason, so `enhance` returns without calling back and the
press is given up with nothing waiting and nothing told. The door's callback
is the only place that knows the url, fields and facts to queue, so the fix
moves them into each door's submit function (a card of its own). The
answer can now come up to 20 s after the press, after the reader has gone
elsewhere by a link or changed the selection. What it does on the device
still happens, on what was pressed: forgetting what the device keeps,
unnaming on the library's bands and the phone's unkeep work on the series and
the selection taken in the submit function, never on the screen's `series` or
`selected` read when the answer comes, which by then can be the next part a
link opened or a selection changed since. An answer that went through is a
success or a redirect alike: with reveal off the series screen's HIDE ALL n
and TAKE OUT answer a redirect to the library (with its band), and the
phone's unkeep of the part pressed (HideSheet's `taken`) runs on it as on a
success. The screen's own effects (leaving for the library or following that
redirect, reading the screen again, the error page) run only while the
screen that pressed is still the one shown (`stillShown`). Those are what a
late answer could show on another screen: `enhance` only reads the page
again on a success and applies no failure of another page's action, so what
the guard holds back is a redirect followed or the error page. The bulk bar
guards its `bulkAnswer` the same way (`SelectionBar`), and
`tests/highlights-queue-flow.e2e.ts` holds it with a FAV answered with an
action's error after the reader left for `/search`, and the bulk HIDE
sheet's `pressed` with HIDE ALL and TAKE OUT whose selection changed before
the limit.

What came back is read once, here:

- `ok` is a 2xx that wasn't redirected, and for a form action
  (`x-sveltekit-action`) one whose own `type` is `success` or `redirect`. An
  action's `failure` and `error` are not `ok`, whatever the status.
- `lost` is `nobodyAnswered` (`src/lib/web/words.ts`): no answer at all, or in
  a tab the relay's plain-text 503 for a server gone with its tab, where the
  write may have been made. It is never drawn as a refusal.
- `redirected` is a page answering for the address (the sign-in, a captive
  portal), not for the write: neither taken nor refused.
- Anything else that is not `ok` is the workstation's answer, and its band
  says so ("Writes that fail" below).

### One loop: `poll`

A screen that follows something (a scan queued behind an import, a download,
a site's browser check) asks through `poll` (`src/lib/net/poll.ts`). It asks
again `everyMs` after the last _answer_, never on a clock, so a slow answer is
not thrown away by the next ask; it asks nothing while the tab is hidden
(`pauseHidden`, the default) and asks at once when it is shown again; it may
end after `maxMs`, calling `onEnd` once; and `refresh` reloads the screen
after each answer the way a poll must (`'background'` is
`refreshInBackground`, `'leaving'` `refreshUnlessLeaving`,
[`NAVIGATION.md`](NAVIGATION.md)). `pollWhileVisible` in `src/lib/refresh.ts`
is `poll` with its defaults. A site's check (`SiteCheck`) asks on it, for the
readers, the player and the browse page alike, and keeps its clock apart, so
the clock still ticks each second while an answer is slow.

UPDATE's loop (`installAndWait`, [`UPDATES.md`](UPDATES.md)) is not a poll:
it has no end but the new version answering or a failure, since an install
can take minutes on a slow disk. Each of its asks has `send`'s limit, so a
server that stalls mid-answer counts as away, the modal's clock of how long
nobody has answered goes on, and the loop asks again.

## Writes that fail

Rating and FAV, on the series screen and on library tiles, and a page set as
a cover show their new value at once and save behind it (`src/lib/saves.svelte.ts`). When a save
fails:

- the new value stays, drawn dashed (on the series screen, the rating label
  reads NOT SAVED; on the library's tile, the FAV corner and the rating bars
  wear the same dashed mark, for as long as the page holds that tap,
  a RETRY in flight included);
- each failure keeps its own band: the store (`saves`) holds a list keyed by
  save (`fav:<id>`, `rating:<id>`, `cover:book|series|both:<entry>`), so a
  second failed field or tile does not take the first one's PUT BACK or RETRY
  (a failed BOOK COVER and SERIES COVER on one page are two; a cover's UNDO
  shares the key of the choice it undoes), and the bands stack
  at the bottom, the newest where a lone band sits. The stack keeps its order,
  oldest first (the pad walks it top to bottom), and scrolls past 60dvh; when a
  band lands that the stack did not hold before (a new failure, or a key that
  failed again, which `saves.fail` moves to the end) it is scrolled to its end,
  so the newest is in view. A RETRY or PUT BACK that only takes bands away, or
  a redraw with the same newest band, leaves the scroll where the user put it.
  A band's words take at most two lines (a long title is clamped), and the
  whole line is still its alert's text and its `title`. The list is the app's,
  so they survive leaving the screen that raised them;
- a tile drawn again after a trip away draws the stored value with no mark --
  the page no longer holds the tap, and the mark means "this value is not
  stored", not "a save of this field failed";
- a band at the bottom says "RATING 4 NOT SAVED · WORKSTATION DID NOT ANSWER ·
  TRIES AGAIN WITH THE NEXT REQUEST" (`TSUNDOKU DID NOT ANSWER` in the web edition
  and on THIS PHONE), with PUT BACK 3 and RETRY (a library
  tile's band names the tile, since several can be up at once, unless the
  card is hidden when the save fails: the band outlives reveal, and with
  reveal off a hidden title does not reach the browser. The name is kept apart
  from the band's words (`FailedSave.about`, drawn by `saves.words`), so a
  series hidden after its save failed loses it at once: the library's HIDE
  answers and the series screen's HIDE call `saves.unname`, and so does a list
  that now draws the card hidden. A hide made on another device is not seen
  until the band goes);
- RETRY and PUT BACK end only their own failure; a newer failure of the same
  field replaces it, and a retry that lands leaves that newer one up;
- the next navigation that reaches the workstation tries each held failure
  again, once.

The value only goes back if you ask.

**One mark.** "Drawn dashed" is one line, Index's "not stored yet": 1.5 px
dashed in the accent. Its tokens are in `src/lib/styles/waiting.css`
(`--waiting-line`, `--waiting-dash`, `--waiting-ink`, and the offsets
`--waiting-in-cell`, `--waiting-on-tile` and `--waiting-outside`). The
controls below keep their own selectors, which know their own `.on`, and read
them, in one of five shapes:

- a cell in a row of cells, outlined inside, the line taking the ink drawn
  on the accent when the cell is on: FAV on a book's sheet, on the Work
  screen, and in the image reader's and the text reader's top bars;
- a tile, outlined at 3 px inside: the library tile's rating bars and FAV
  corner, and a series of books' tile in the books grid, each with a ghost ☆
  in the accent where a FAV turned off has no badge to carry the mark;
- a filled box, its border turned dashed and, when on, the line just outside
  it: the readers' FAV switches on their end screens (`EndPage`, and the
  text reader's `TextScreen`), and the EDIT sheet's shelf rows;
- a chip, its border turned dashed: the EDIT sheet's tags, and DETAILS'
  shelves line;
- a text tag, its underline dashed in the accent: the series screen's TAGS
  line, a book's circle, artist and author lines on its sheet, and the
  readers' READING sheets' SERIES DEFAULT note while its REMEMBER is not
  stored.

`tests/waiting-mark.spec.ts` holds each of these to the tokens. The ink on a
cell that is on stays `--on-accent`, read at the control, since the readers
set their own.

**An answered failure, and a write that waits.** On the self-hosted app a
save that got **no answer** at all (offline, `send`'s time limit, a page
answering for the address) is not a failure: it waits on the device's outbox
and is sent when the workstation answers, in this tab or another (doc/OFFLINE.md,
"Saves on it", which lists every door: the series screen and its sheets, the
book's sheet, the Work screen, the library's tile, sheet and bulk bar,
SETTINGS, and the readers' rating, FAV and REMEMBER). Its
value is drawn dashed as above, since it is still not stored, and its band
keeps the shape: the same words, then "WAITS ON THIS DEVICE · SENT WHEN THE
WORKSTATION ANSWERS" in place of "TRIES AGAIN WITH THE NEXT REQUEST" (on the
series screen the rating label reads WAITING TO SEND, its blocks still drawn
in the dashed outline). RETRY sends what waits
now, PUT BACK takes it off the device before it puts the value back, and the
mark and the band go when the outbox says it went. After a reload, or in
another tab, the band is rebuilt from the waiting item, named by its field
(`FAV NOT SAVED`, `ON A SHELF · NOT SAVED`), never by a title. A save the
workstation **answered** with a failure (an action's `fail()`, a 5xx) is the
workstation speaking: the bands above, as always. So is every failure in the
web edition and on THIS PHONE, whose server is never out of reach, and in a
hidden series, with reveal on or in incognito, which leave nothing on the
device. A press of those that got **no answer** keeps no band either:
nothing was drawn that is not stored, so there is nothing to PUT BACK, and
nothing will be sent, so nothing to RETRY. Its key is marked in
`saves.lost` (by `formSave`, `formSaves`, `saveRequest` and `saveActions`,
cleared at the key's next press), and the control that pressed says **NOT
SAVED · THE WORKSTATION DID NOT ANSWER** beside it (`lostWords`; TSUNDOKU DID
NOT ANSWER in every edition but the self-hosted one, a tab and THIS PHONE
alike, since `noAnswer` answers so for each): a list's STATUS under the EDIT
sheet's STATUS, and, once the sheet closes, on the series screen's LISTS
line for the season tapped (a fold that holds that season says NOT SAVED in
ink); a setting in its row's scope cell. The readers draw no band: a save made there that waits is drawn
dashed in the reader, and its refusal is told on the next screen out. One
that waited and is then refused is told on a band with no title, and OK,
one band per kind of key, each in words true of it: a series' save (the
series deleted or hidden since) as "1 CHANGE NOT SAVED · THE SERIES IS GONE
OR HIDDEN"; a Work's RATING or FAV (the Work ended, hidden since, made again,
or its parts no longer agreeing) as "1 CHANGE NOT SAVED · THE WORK ENDED,
WAS HIDDEN OR CHANGED"; a book's rating, FAV or TAG (its series gone or
hidden since, or the book deleted or moved since) as "1 CHANGE NOT SAVED ·
THE BOOK IS GONE, HIDDEN OR MOVED"; a setting as "1 SETTING NOT SAVED · THE
WORKSTATION REFUSED IT". Each OK forgets only its own band's.

### The stack covers nothing: sheets sit above it

The stack is pinned to the bottom of every screen but the readers (the
layout mounts `SaveBand` outside `/read`), at `z-index` 45, over every sheet.
**The owner's rule (2026-11-30): the band pushes sheets up.** While a save
band is up, every sheet, the bulk bar and every footer pinned at a screen's
foot sit above it by the stack's height, so the band stays visible on every
screen and covers nothing: a sheet's last row (the long-press sheet's HIDE on
a tablet), the bar's last row and a footer's last control are pressed as they
are without it.

How: `SaveBand` observes its stack's height with a `ResizeObserver` (it
changes with every band, the two-line clamp and the 60dvh cap) and publishes it
as `--save-band-h` on the document root, removing it when the stack goes. It
is a CSS variable, not a store, because every reader but one is a stylesheet:
the media queries and the first paint stay in CSS. Those readers write
`var(--save-band-h, 0px)`. The one reader in script is `panelFit`
(`src/lib/panel-fit.ts`, below): it reads the variable from the root's computed
style, and hears it change through a `MutationObserver` on the root's `style`
attribute, measuring again only when the height differs from the one it last
used (a sheet's scroll lock writes the root's style too). So `SaveBand` stays
the one writer, and the removal when the stack goes is heard the same way.
Readers:

- `Sheet.svelte`: `bottom` and `max-height` (92dvh less the stack), and on a
  TV the right-hand panel's `bottom` and `height`. The scrim stays the whole
  screen, under the stack, so RETRY and PUT BACK stay pressable while a sheet
  is open.
- `BulkBar.svelte`: `bottom`.
- `/search`'s `SelectionBar.svelte`: the refusal line and REFRESH's band,
  pinned over the bulk bar at 121px, rise by it too; and `/search`'s 122px
  room under its rows while selecting.
- The library (`src/routes/+page.svelte`): the room it keeps under the grid
  for the bar (122px, 182px with REFRESH's band) and for BACK TO TOP, and BACK
  TO TOP itself.
- `NewShelfSheet.svelte`, the library's one sheet that is not a `Sheet`.
- The series screen (`src/routes/series/[id]/+page.svelte`): its bulk bar's
  `bottom`, and the room it keeps under the list while selecting, which is the
  bar's measured height plus the stack. The bar is 76px, but its KEEP line in
  the phone app (`.noted`, 119.39px) or, under 600px, its second row of cells
  (`.wrap`, with DOWNLOAD or REMOVE FILE) makes it taller and `height: auto`,
  so the screen measures its border box to the fraction
  (`bind:borderBoxSize`'s `blockSize`: its top rule and safe-area padding
  included, where `offsetHeight` would round the KEEP line's bar down to
  119px and leave the room short of it) and publishes it as `--bulk-h` on
  `.series`, the bar's ancestor, never on the root; until it is measured the
  room is 76px. Below 1024px the room is `.series`' own, in the page's flow,
  so it ends the page. From 1024px the list scrolls inside its column, which
  is the frame's only one while selecting (the details column is not drawn),
  and the body is the window's height, so the room is the column's own
  (`.series.selecting .list-col`) and the page keeps none: the window never
  scrolls, and the column's end alone brings the last row onto the bar. On
  the page it had made the window scroll too, left the last row under the
  bar at the column's end, and then slid the column's top under the sticky
  top bar by the room. A TV (960px) reads neither 1024px rule and keeps the
  room on `.series`. While nothing is selected, the list column (`.list-col`, which
  holds every list the screen draws: the PAGES grid with an extra's link
  under it, the books, the chapters, the episodes) keeps a room of the
  stack's height at its foot, so its last row and an extra's link are pressed
  above the stack: below 1024px the column is in the page's flow and the room
  lengthens the page, and from 1024px, where the column scrolls on its own (the
  book view's lone column included), it is the column's own scroll. Not while
  selecting, whose room (`.series`', or the column's from 1024px) counts the
  stack already, and not on a
  TV, whose two columns leave the band over the list's last rows by design
  (doc/FOCUS.md, "Sections": ↓ reaches it from a row it covers). From
  1024px the details column (`.panel-col`) beside the list scrolls on its
  own too, and keeps the same room at its foot, so its last control scrolls
  clear of the stack and is pressed: without it, at 1024x600 and 1280x600,
  that control ended 75 px under the stack's top. The column is not drawn
  while selecting, so it needs no exception for it. Only from 1024px: below
  it the details sit above the list in the page's flow, and the list's room
  already ends the page; and a TV (960px) reads no 1024px rule
  (save-band-flow, "from 1024px the details column keeps the stack’s
  room…").
- `PageMenu.svelte`, the PAGES grid's page menu on the series screen: its
  sheet's `bottom` and `max-height` (90dvh less the stack), and on a TV the
  panel's `bottom`. Its layers sit under the stack as a `Sheet`'s do: the
  catcher (z 40, the whole screen) and the dimming hole (41) are below the
  stack's 45, so the band is not dimmed and RETRY and PUT BACK are pressed
  while the menu is open (a press on the band does not close it), and the
  sheet (42) is lifted onto the stack rather than drawn over it. They stay
  over everything else the screen draws (a `Sheet` at 21 the highest) and
  over the layout's reveal frame (30).
- BROWSE: `PressBar.svelte`'s bar, and the 120px room `/browse` and a
  catalog (`/browse/[source]`) keep under their rows for it; and
  `/browse/extensions`' bar and its two rooms (64px, 192px on a phone).
  BROWSE saves nothing itself: the band there is one carried in.
- `/highlights`: the open item (the whole screen but the stack below the
  desktop; on the desktop its height is panelFit's `--panel-room`, which ends
  at its column or at the stack's top, whichever comes first: a short list's
  column already ends above the stack, so the stack is taken off once, and a
  band coming or going is measured again with no scroll),
  EXPORT's panel (top to the stack), and the page's own end, so the disk
  line's EXPORT → clears the stack; and `SaveClipSheet.svelte`'s `bottom` and
  `max-height` (90dvh less the stack). Each scrim stays the whole screen,
  under the stack.
- The sticky footers pinned at the foot, each now at
  `bottom: var(--save-band-h, 0px)`, and, where the footer ends the page, a
  room of the stack's height under it (on the screen's own block,
  `padding-bottom`, or on the footer itself, `margin-bottom`), so at the
  page's end its last row and its own controls scroll clear of the stack and a
  short page ends on it with no scroll: `/words`' `.actions` (room on
  `.words`); `/duplicates`' `.actions` (room on `.review`);
  `/duplicates/many`' SETTLE bar `.settle`, and on a TV its `.hint` (room on
  `.many`); `/settings/save`'s `.confirm` (room on
  `.save`); ON THIS PHONE's `.foot` (room on `.phone-list`); the import
  preview's `.imp :global(.confirm)` in `import/+layout.svelte` (its own
  `margin-bottom`), a rule that lifts the library file's preview and password
  screens the same way, since both are drawn under `/import/[id]` by
  `FileScreen.svelte` (`OpenPreview.svelte`'s and `OpenLocked.svelte`'s
  `.confirm`; no case runs either with a band up); `/links`' `.actions`, with
  the tools pinned over them at `calc(64px + var(--save-band-h, 0px))` (room
  on `.review`, at every width);
  a catalog's FILTER panel's `.foot` (`FilterForm.svelte`, no room: the
  results follow the panel, so the page's end is already the results'); and
  the web edition's `/cloud/[service]` `.foot`, Drive-Pick's and Drive-Back's
  and the browse screens' (room on `.cloud-page`, whose 100dvh is border-box,
  so the room comes out of it).
- MOVE (`src/routes/series/[id]/move/+page.svelte`): from 1024px its two panes
  are a frame of the window's height, so the frame is that height less the
  stack, and the candidates, the comparison and MOVE's bar end on it; when the
  band goes the frame is the window's again. Below 1024px the comparison's
  `.confirm` is sticky with `bottom` of the stack's height, and `.cmp` clips
  without being a scroll container (`overflow: clip`), so the bar pins to the
  window's foot, on the stack when one is up, while the comparison runs past
  the window. At the page's end its own `margin-bottom` of the stack's height
  keeps the stack off it, so the bar never covers the comparison's last
  stack-height (the map's SHOW ALL among it). A TV (`pointer: none`, 960px
  wide, so in the one pane) keeps `.cmp`'s `overflow: hidden`, a scroll
  container that never scrolls, so there the bar ends the page as before:
  pinned over the screen's foot, its CANCEL was nearer to ← for ↓ than the
  comparison's own stops under the fold (doc/MOVE.md, "On a remote").

`/links`' review on a desktop is not such a frame, though its stylesheet gives
it the window's height from 1200px: it is a column's `flex: 1` item, and in a
content-sized column the flex basis wins over the `height`, so it is as tall
as what it holds. It keeps the room under it like the narrower widths, rather
than a height less the stack.

`duplicates/many/Confirm.svelte`'s `.two` footer, at `bottom: 0`, is exempt:
it is sticky inside a `Sheet`, which already sits on the stack, so its foot
is the sheet's and lifting it as well would take the stack off twice.
`tests/save-band-flow.e2e.ts` pins that (its foot ends at the sheet's end).

The readers' own sheets and menus (`ImageReader`, `TextReader`,
`ReadingSheet`, `ReaderPageMenu` and the rest under `src/routes/read/`) are
exempt: the layout mounts no `SaveBand` under `/read`, so no band is ever
over them.

`tests/sticky-footers.spec.ts` holds the rule. It reads every component's
stylesheet with Svelte's own parser, rules inside `@media`, `@supports` and
nesting included, and joins a selector's rules within a file, so a media
query's `bottom: 0` override of a footer counts as that footer. It fails on any
`position: sticky` rule whose `bottom` (or the bottom an `inset` shorthand
sets) does not read `--save-band-h`, naming the file, the selector and the
value. It allows exactly the two footers above, by file and selector, each for
the reason given there: Confirm's `.two`, and the one sticky footer under
`/read` that sets a `bottom`, VideoPlayer's
`.player:not(.filled) .servers.over .foot` (CHOOSE's foot in a server's
notice, with the player held upright).
An allowed footer whose rule is renamed, moved or fixed fails too, so the list
cannot outlive its footers.

The stack is not a stop the focus layer moves: `src/lib/focus/geometry.ts`
keeps treating it as pinned over the bottom edge (on a TV's two columns ↓
reaches its buttons from a row it covers, and ↑ goes back to that row:
doc/FOCUS.md, "Sections"), and nothing there reads the variable. The lift is a jump, not a slide: the sheet's `bottom` follows the
variable at once, with no transition of its own (doc/MOTION.md has no token
for it). `tests/library-flow.e2e.ts` ("a failed save’s band pushes sheets and
the bulk bar up") presses HIDE on the long-press sheet and on the bulk bar with
a band up, on a tablet and a phone. `tests/save-band-flow.e2e.ts` does the
same for the series screen's bar and room, its page menu (with PUT BACK
pressed while it is open) and `/highlights`' open item, EXPORT and SAVE
CLIP's sheet (on a desktop also on a short list, with one band and two, and
after PUT BACK with no scroll; `tests/panel-fit.spec.ts` holds panelFit's
arithmetic; and SELECT's bar with its KEEP line, through a stand-in for the
phone app's keeper, on a tablet and a phone, with the band and without; each
room read where the browser resolved it equals the bar's border box and the
stack within a hundredth of a pixel; and on a desktop, at 1440×900, the room
at the list column's foot, with the band and without: the page does not
scroll, the column's end puts its last row on or above the bar and a press
ticks it, and the column's top stays clear of the top bar; and at 1024×600
and 1280×600, beside the sidebar, the details column scrolled to its end
with a band up, its last control clear of the stack and reached by a
press), and
`tests/browse-save-band.e2e.ts` for BROWSE's bars and rooms, with the band
carried in from the library, and for the series screen's two-row bar on a
phone (DOWNLOAD among its cells, from the world's own source).
`tests/cover-menu-flow.e2e.ts` presses the book view's extra link under the
PAGES grid with a failed BOOK COVER's band up, on a tablet in the page's flow
and at 1280×600 in the column that scrolls on its own: at the scroll's end
the link is clear of the stack and a press on its middle lands on it, before
it is clicked (a click alone scrolls again at other alignments when its
target is covered, and could pass where a finger at the end lands on the band).
The footers: `tests/save-band-flow.e2e.ts` carries a FAV's band from the
library by a plain link to `/words`, `/duplicates`, `/duplicates/many` (SETTLE
pressed for real, and its Confirm sheet on the stack), `/settings/save`, ON
THIS PHONE, the import preview and `/links` in both its states (its
candidates, and THE SAME WORK FOR THESE? after a Ranobe LINK, in a world of
its own, since the LINK writes), on a tablet and a phone, and
reads each footer on the stack while pinned (in a 480px window where the page
would not otherwise run past), then at the scroll's end the block above it
ending on or above it, and its last control clear of the stack and reached by
a press; and `/links` on a desktop with its tools on its actions, and back on
the window's foot when the band goes. `tests/browse-save-band.e2e.ts` does
MOVE's comparison on a tablet and a phone (MOVE by trial, CANCEL pressed), and
on a phone a comparison longer than the window (the map's fold opened): the
bar on the stack at the page's top and mid-scroll with its MOVE TO clear of
it, the comparison ending above it at the end, the bar on the window's foot
mid-scroll after PUT BACK, and nothing pushed sideways at 412px and 360px,
even by a source name longer than the window; MOVE's
two panes on a desktop (on the stack once, then on the window's foot when it
goes), and a catalog's FILTER panel in a window it runs past (APPLY pressed).
`web/tests/cloud.e2e.ts` does the Drive foot, in Chromium and Firefox, on a
real band: a save fails in the web edition only in the tab's own server, which
the page reaches through its service worker, out of `page.route`'s reach, so
the suite's build carries a switch that makes that server refuse saves
(doc/TESTING.md, "The web edition"). A library FAV raises the band, and clicks
carry it to Drive-Pick.
`tests/tv-series-sections.e2e.ts` runs PageMenu's TV panel with the remote
(the `tv` project, `pointer: none`): a band raised by a refused FAV, OK held on
a page of the PAGES grid, the panel ending on the stack's top, ↓ reaching its
last control inside it, and, since the open menu is a scope that keeps the pad
(doc/FOCUS.md), BACK closing it before ↓ reaches PUT BACK.

## The reader

Between chapters, the reader keeps its page box. On a chapter's first page the
box names the chapter: "CH. 43 · P. 1".

## Limits

- **← BACK doesn't show the browser's copy at once.** SvelteKit re-runs a
  screen's data on back, and screens don't keep their last data to redraw it
  first. Back waits like any navigation: pressed, then the line.
- **The page box's bar slides** rather than filling with the page's bytes: an
  `<img>` doesn't report its bytes.
- **Only rating, FAV and a chosen cover keep a failed save.** Shelves, HIDE,
  MARK READ and the reader's own rating and FAV keep whatever the server says.

## Tests

- `tests/waiting-domain.spec.ts`: the thresholds, the fill, the destinations.
- `tests/waiting-flow.e2e.ts` slows the network on purpose. It covers:
  - a slow shelf (pressed, then the line, then the outline, then the grid);
  - a slow series opening with the tile's title and counts, and CONTINUE
    disabled until known;
  - not answering, and ← BACK;
  - a rating the workstation refuses (the action's own 500) staying dashed,
    NOT SAVED through RETRY, until PUT BACK: an answered failure, which never
    waits (a save nobody answers waits on the device: `highlights-queue-flow`'s
    'a rating and FAV made offline wait on the device, and are sent when it is
    back online');
  - the failed-save stack on a phone: the newest band scrolled into view, a key
    that failed again moved to the end, a long title clamped to two lines.
- `tests/back-link-flow.e2e.ts` holds a navigation away from `/search` past
  the 10 s, once the search has taken `go=1` off its address: reached by the
  router and opened by address, ← BACK stays on `/search?q=a`, in the same
  history entry, before and after the held answer arrives. On a back trip
  from HISTORY to the search that stalls, ← BACK stays on HISTORY, by a step
  to HISTORY's own entry with every page's data held, the history's length
  unchanged, and the same back then reaches the search. On a forward trip
  from the search to HISTORY that stalls, ← BACK, pressed twice before the
  step is taken and once more on the step's own popstate, steps back to the
  search's entry, `go` left off, and the same forward then reaches HISTORY.
  And when HISTORY stalls from the search and a back to the library is taken
  during the wait (its data held too), ← BACK stays on `/search`, the screen
  drawn, in the search's own entry. And after a hash link on the search
  (`#x`: an entry SvelteKit numbers on, with no navigation) and a stall to
  HISTORY, one press of ← BACK ends the wait in place on `/search?q=a#x`, in
  the hash link's entry, asking nothing and adding no entry.
