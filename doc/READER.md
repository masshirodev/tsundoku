# The image reader

Where manga, manhwa and doujinshi are read: `/read/<entry>`, with `?p=<page>`
(1-based, or `last`). Novels use a text reader of their own on the same route
([`TEXT-READER.md`](TEXT-READER.md)).

**The page is the interface.** Nothing is on screen but the art until a tap in
the middle asks for the controls, and the next tap puts them away.

**The reader is always dark,** whatever the library's theme. Its ground is
true black so letterboxing vanishes on OLED, and light chrome over black pages
would glare. The reader root pins the dark tokens.

## Getting there

Every ▶ in the app opens it:

- CONTINUE on the series screen, or the ▶ in its top bar once CONTINUE has
  scrolled away;
- a chapter row;
- a page in a doujin's or book's page grid (at that page);
- the ▶ on a book's sheet, a library CONTINUE row, and the long-press sheet.

With no `?p`, it resumes where the entry was left, or starts it. A read entry
starts again from page 1. `resumeEntry()` (`src/lib/server/library.ts`) picks
the entry the library's ▶ opens, by the same rule as the series screen's
CONTINUE.

← goes back to the series. The root layout draws nothing else around the
reader: no sidebar, no banners, no incognito band, and no reveal frame, which
would crowd the page. The privacy shield still blanks the reader when the app
goes to the background.

## Touch

- **Two 16% edge strips turn the page; the middle shows or hides the
  controls.** Thirds would give two-thirds of the page to turning, which is
  where most speech bubbles are. A Japanese series adds a single rule on top: a
  tap on an OCR'd text block opens the lookup, winning over the strips where
  they overlap. The zones stay as they are ([`JAPANESE.md`](JAPANESE.md), "The
  tap rule").
- **R→L reads forward to the left:** the left strip turns forward, and a swipe
  to the right pulls the next page in. L→R mirrors both.
- **A swipe turns anywhere:** at least 40px, and mostly sideways.
- **Tap zones, shown as a chapter opens.** By finger, in a paged mode, the
  reader opens with its zones drawn over the page: the two edge strips at
  `EDGE`'s width (16%, tapAction's own) and the middle, each labelled on a
  solid chip: `← NEXT` and `→ BACK` in R→L, `← BACK` and `→ NEXT` in L→R,
  `CONTROLS · OR SWIPE TO TURN`. Short words with the arrow above, because a
  phone's strip is 62 px. About 2 s, or until the first tap, swipe or key,
  which still does what it does (the overlay takes no taps); the very first
  time on a device it waits for that tap (`tsundoku.hint.turn`). Only when the
  reader opens, not as it moves on to the next chapter. Never under a mouse,
  whose clicks don't go by zones, and never in the vertical strip, where every
  tap is the controls. **TAP ZONES: OFF | ON** in SETTINGS › 01
  (`tsundoku.reader.zones`, on) turns it off. A one-time line of text was not
  enough: a reader who tapped the edges could still take it for a PC's reader.
- **Vertical scroll never turns on a tap.** Every tap is the controls, and
  scrolling is how you move.
- **With the controls up, a tap on the page only puts them away.**
- **A long press on a page opens the page menu**: HIGHLIGHT THIS PAGE first
  ("Highlights", below), then set it as the book's or the series' cover
  ([`COVERS.md`](COVERS.md), "Chosen").
- **Never the browser's image menu.** A finger held on a page doesn't
  offer to save or share it, in any mode ([`TOUCH.md`](TOUCH.md)).
- **No hardware keys.** On desktop the arrows are spatial (in R→L, ← is
  forward), Space and PageDown go forward, Esc toggles the controls, + − 0
  zoom ("Zoom"), and H keeps the page ("Highlights").

## On a TV and on a remote

A TV has a D-pad, OK, BACK and often MENU ([`TV.md`](TV.md)). With the
controls hidden the reader keeps every arrow — ← → turn pages (nudge a strip),
↑ ↓ scroll a strip — so the focus layer is opted out and the remote's keys are
the reader's own:

- **OK** shows the controls (the remote has no tap for the middle);
- **OK held** (450 ms, the pointer's own hold) or **MENU** opens the page menu
  for the page in the middle of the screen — in a spread, the one a turn leaves
  behind, which is what the menu frames in ink there;
- **BACK** closes the page menu, then the controls, then leaves for the series.
  On a remote that is the app's own BACK (`window.tsundokuBack()`), so it
  leaves; a _keyboard's_ Escape is still the toggle, and with nothing open it
  brings the controls up rather than leaving.

The page menu is a 420px panel from the right on a TV, and it is the one
dialog the pad drives while the controls are hidden (its rows are
`use:focusScope` with `force`). The menu is drawn inside the reader, whose
`data-focus-off` the focus layer reads as "no stop here", force or not, so the
reader lifts its opt-out on a TV while the page menu or a highlight's sheet is
open; otherwise MENU would open a menu with nothing focused and OK would go to
the page (`tests/tv-highlights-manga.e2e.ts`, MENU's case). The reader's
_**end page**_ lifts the opt-out too, so its cells — ← SERIES, the next part's
block and its WORK cell on a series in a Work, the rating, LIBRARY, ANOTHER
SOURCE → on a stale series — are stops.

**With the controls up, the controls are a focus row.** OK brings them up with
the pad on the page scrubber; ↓ reaches the chapter cells either side and
READING; ← → on the scrubber still scrub, and the arrows do not turn pages
while the controls are up. READING opens as a 420px panel, on the mode in use:
← → step along a row, ↑ ↓ between rows, OK takes a value. BACK closes READING
and puts the pad back on the cell that opened it, then hides the controls,
then leaves. Off a TV nothing changes: the arrows are the reader's whatever
the controls, as the desktop keys above say. That holds with the scrubber
focused too, as a click on it leaves the keyboard there: its own ← → step only
on a TV, and at the end page, where the reader takes no arrow (both readers'
chrome). Until 2026-11-24 it stepped off a TV as well,
so one press moved two pages, the scrub racing the turn's slide.

**Over a vertical strip the controls stay where they are.** An arrow that
finds no cell past the row's end does nothing: the reader stands down and
takes the browser's own scroll away too, which would move the strip 40px under
the controls. And the strip's own cells (its end page, the stops between
chapters) are arrow stops only while they're on screen
(`src/lib/reader/offscreen.ts`): the focus layer weighs every focusable in the
page, so otherwise ↓ from the bottom row would find the end page's LIBRARY at
the chapter's foot and scroll thousands of pixels to it. Read the strip to its
end with the controls hidden, and OK, ↓ reach the end page. With the controls
hidden ← → nudge the strip 100 px, as a keyboard's do ("Scrolling on a PC"):
`tests/tv-strip-keys.e2e.ts`. `tests/tv-reader.e2e.ts` reaches the strip from
READING (its mode is session state) and checks both.

## Turning pages

Paged turns slide; they don't pop.

- **The page follows a sideways drag,** with the screen it would turn to
  beside it: in R→L the next page lies to the left, and is pulled in by
  dragging right. Let go past the swipe threshold (`swipeAction`: 40px, mostly
  sideways) and it slides the rest of the way; short of it, it goes back.
  Where there's no page that way in this chapter (the end page or the chapter
  before), the drag gives a quarter as much and the turn happens without a
  slide.
- **Taps, keys and clicks slide too:** the neighbour is drawn beside the page,
  and both slide over in 220ms.
- **Quick taps all count.** A turn asked for mid-slide is taken the moment the
  slide lands, and one asked for while a short drag goes back into place is
  taken when it is back.
- **A newer move wins.** The scrubber, another chapter opening or WIDE PAGES
  changing, moving the reader mid-slide, stops the slide where it put the
  page, and the turn gives way, rather than choosing its page when the slide
  ends, one past wherever the scrub had left it.
- **A drag waits for the turn under way.** A scrub that cuts a slide short
  leaves the turn's last step to come 220 ms after the key, which puts the page
  back at rest; a drag begun inside that time would have its offset zeroed
  under the finger, and the page would snap back and jump forward again. A
  drag is not followed until the turn is done, as the text reader's isn't.
- **Nothing lands after the reader is left:** a turn landing past an end, or
  one queued, would go on into the next chapter in place of BACK
  ([`NAVIGATION.md`](NAVIGATION.md), "A screen being left writes nothing").
- **One finger turns.** A press follows the pointer that began it; a second
  finger going down (a pinch beginning) ends it as a cancel would, so a drag
  goes back rather than jerking towards the new finger, and on the strip a
  pinch is never a long press (`src/lib/reader/pointer.ts`, shared with the
  text reader). **A drag is never a long press either**: once a drag starts
  (8 px) the hold is given up. It used to give up only past 10 px, so a drag
  that paused between the two opened the page menu over a page pulled aside,
  and the menu took the second finger that should have dropped the drag.
- **Nothing redraws at the end.** The screens are keyed, so the neighbour's
  element becomes the page's own, with its image already decoded.
- **Split wide pages slide half to half,** since each half is a screen.
- **FIT HEIGHT** lets the browser pan the page sideways, so it doesn't follow
  the finger there; turns still slide. **Reduced motion** turns without any
  slide.

The track is in `ImageReader.svelte` (`turn`, `after`, `screens`); tested in
`tests/reader-flow.e2e.ts`, and the queued-turn and newer-move rules in
`tests/reader-layout.e2e.ts` on every device. Its numbers (the 220ms slide and
its curve, the 8px before a drag is followed, the quarter an edge gives, the
40px release) are in `src/lib/reader/reader.ts`, shared with the text reader,
whose paged turns slide the same way ([`TEXT-READER.md`](TEXT-READER.md),
"Turning").

## Preloading

A turned-to page is already there, not a box saying "P. 15".

- **Paged:** the next two screens and the one before are fetched and decoded
  as soon as a page shows (`pagesAhead`, `src/lib/reader/reader.ts`), next
  first. Page URLs carry their version, so the browser keeps them as
  immutable; the reader holds the decoded images (a dozen at most) so a turn
  draws at once. That also means the neighbour sliding in beside a swipe is
  usually already drawn. A chapter read online is `no-store`, which the
  browser won't keep, so the reader holds those pages' bytes itself
  ([`READING-ONLINE.md`](READING-ONLINE.md), "Manga online").
- **A page whose image is already there draws in the first frame.** A turn
  mounts a new element for the page turned to, and the image's load event
  comes a task after the element, which would draw the loading box for a frame
  on every turn back. `PageImage` looks at the image when it mounts and shows
  it straight away if it is already complete. A page read online is held as
  a `blob:` URL whose bytes are already in the tab, but on a slow device (or a
  loaded test box) its decode can still miss the first frame, so such a page is
  never drawn as its loading box at all: the image is shown while it decodes.
  The strip's guess (`data-guessing`) and the OCR rings still wait for the
  image itself. `tests/browse-online.e2e.ts`' "turning back and forth" case
  watches every frame for the box.
- **Near a chapter's end** (its last two screens), the next chapter's first
  two pages are fetched too, so going on past the end page doesn't wait
  either. Not while offline.
- **Each page is asked for once.** One preloader asks for the screens ahead;
  for an online page any second request would be another request to the
  source.
- **Vertical:** every page of the chapters on the strip is in the page and
  loads as it nears the screen, and the next few pages ahead of the one being
  read (`STRIP_AHEAD`, 3) are asked for at once, as are the next chapter's
  first two in the chapter's last few pages (`stripEager`,
  `src/lib/reader/reader.ts`). Lazily, a tall page read online over a slow
  link was still on its way when it reached the screen: at the band the next
  chapter met the reader as loading boxes, which read as the chapter
  reloading (c1158, 2026-11-27). So a test that finds a strip's page by its
  name ("Page 1") names its chapter too (`data-entry` on the page's slot): in
  a chapter a few pages long, the next chapter's pages of the same names are
  already in the strip from the first page (`web/tests/read.e2e.ts`' `shown`).

The device cache (`keepAhead`, doc/OFFLINE.md) is a different thing: it
keeps whole chapters for reading offline.

## Mouse

On a PC, in L→R and R→L, the buttons turn the page, not the side you click on
(`mouseAction`):

- **A click anywhere turns forward**, the middle of the page included;
- **a right click turns back**, and the browser's menu never opens over the
  page;
- **the middle button** shows the controls, as Esc does;
- **vertical scroll** keeps the touch rules: the wheel scrolls, and a click
  shows the controls.
- **the mouse at the top or bottom of the window** (within 56px) shows the
  controls, as a PC reader's bars do; they stay while the pointer is on them
  and go when it moves back onto the page. Controls brought up any other way
  stay until put away (`hoverAction`). With a click turning the page,
  clicking can't reach them. The text reader does the same.
- **CURSOR** in READING, **off** by default: it hides the cursor after three
  seconds without the mouse moving; a move or a press brings it back at once.
  **A key and the wheel do not**, so reading on by arrows stays clean, and it
  never hides while the bars, the sheet, the page menu, the lookup or the end
  page is open — the reader is about to click something. Only where there is a
  mouse (`pointer: fine`): a phone, a tablet and a TV draw none, so the row is
  left out there. It is one device setting (`tsundoku.reader.cursor`) shared
  with the text reader, and turning it on only toggles a class, so nothing
  reflows. SETTINGS lists it under 01. The player has a key of its own, on by
  default, and no timer of its own: its cursor goes with its controls
  ([`SETTINGS.md`](SETTINGS.md), "03").

**The page never tints under a mouse.** The image reader catches taps on its
stage and the text reader on its page, both plain elements, so motion.css's
hover rule never matches them; the player's tap zone is a button and says
`data-press="off"` instead (doc/ANIME.md). `tests/reader-hover.e2e.ts` hovers
the middle and both edges of each reader's page on a desktop, finds nothing
pressable and no tint there, and checks a control of the same reader still
tints.

The pointer's type decides, so a finger on the tablet keeps the strips above.
With the controls up, a click only puts them away, as a tap does.

`tapAction`, `mouseAction`, `swipeAction` and the rest of the reader's rules are in
`src/lib/reader/reader.ts`. `tests/reader-domain.spec.ts` covers them.

## Modes

| Mode        | Default for   | What it does                                                                                           |
| ----------- | ------------- | ------------------------------------------------------------------------------------------------------ |
| R→L (paged) | manga, doujin | One page (or spread) per screen. The chapter boundary is a page of its own.                            |
| L→R (paged) | —             | The mirror.                                                                                            |
| Vertical    | manhwa        | Pages stitched full-width with no gap, each sized from the manifest before it loads, so nothing jumps. |

The mode starts from the series' direction (or its kind's default). The
READING sheet changes it **for the session**, and REMEMBER makes it the
series' own, using the series screen's `direction` action, and waits on the
device when nobody answers ("The rating, FAV and REMEMBER, with nobody
answering"). FIT (width, height
or screen), SPREADS, CROP BORDERS, WIDE PAGES, SIDES and DIM belong to the
**device**, kept in this browser's `localStorage` under `tsundoku.reader.*`:
they're about the screen, not the book. They're read and written through
`settings/local.ts`, which stamps each change and keeps the workstation's copy
of the device in step ([`SETTINGS.md`](SETTINGS.md), "Devices"), and a kind's
default mode is SETTINGS' MODE row. The sheet ends with ALL SETTINGS →, the
page at its section. A row that doesn't apply to the mode is dimmed with the
reason (PAGED ONLY, VERTICAL ONLY, VERTICAL FITS WIDTH, LANDSCAPE ONLY), never
removed, so the sheet doesn't jump when MODE changes. A long sheet scrolls
under a head that stays at its top, so ✕ is always reachable; the sheet's
`scroll-padding-top` keeps a focused row from stopping beneath it.

In vertical, the controls use the L→R arrangement: the scrubber fills from the
left, and the previous chapter is on the left.

**The reading settings' cell says what it does.** It shows the summary
(R→L · FIT SCREEN) and ends in SETTINGS ↑, which stays when a phone's width
cuts the summary short.

### Spreads

Spreads are landscape only and off by default -- **on except a TV**, where a
16:9 surface seen from the couch opens two pages (a stored choice still wins).
The first page, a cover, stands alone, then pages pair up. A wide page (wider
than it is tall) is already a spread, so it stands alone and restarts the
pairing. SHIFT PAIRING moves the pairing by one for a chapter whose spreads
split wrong. In R→L the first page of a pair sits on the right, and the two
meet at the gutter. On a TV, and only there, the vertical strip is 520px wide
([`TV.md`](TV.md)).

### Crop borders

CROP BORDERS (paged) shows each page without its plain white or black
margin, so the art uses the screen.

- **Measured by the server, once a page** (`cropsFor`,
  `src/lib/server/pages/crops.ts`): the workstation's, or in a tab and on
  THIS PHONE the one running in the browser. The first time a chapter is asked for
  (`GET /api/entries/<id>/crops`), each page is shrunk to 300px wide and
  trimmed of its corner's colour with some tolerance for scans (sharp's
  `trim`, threshold 24). The result goes into `page_crops` (migration 17) as
  fractions of the page, so the reader's screen never decodes a page to measure it,
  and no page is measured twice. In a tab and on THIS PHONE the measure is the
  browser's own, by sharp's rule (`web/sharp.js`, `trimBox`). A page that can't
  be measured keeps no row and is measured again at the next ask (`measure`),
  and the rows such a library kept before its browser could measure (each as
  no border) are forgotten once (`forgetUnmeasured`, `CROPS_CLEARED_KEY`); a
  computer's rows stay. A rescan that gives the chapter another file
  drops its rows.
- **Left alone** (`insetOf`, `src/lib/reader/crop.ts`): a margin under 1% (the
  page would only twitch), and any trim that would keep under 60% of the
  width or height. A lone figure on white is art, not border.
- **Drawn with `object-view-box`**: the file is never changed, and the page's
  box takes the cropped shape from the numbers, so nothing jumps when the
  image arrives.
- Offline, a chapter whose crops weren't fetched shows uncropped.

### Wide pages

WIDE PAGES decides what happens to a page wider than it is tall on a screen
showing one page: paged, and not in spreads (spreads show a wide page whole
anyway, so the row is dimmed there).

- **WHOLE:** the page fit to the screen.
- **SPLIT:** its two halves, one screen each, in reading order. In R→L the
  right half comes first. Forward and back step through the halves before
  leaving the page, and going back into a split page lands on its second
  half. Each half is the one image at twice the box's width, so nothing
  more is downloaded.
- **ROTATE:** turned a quarter clockwise, to fill a portrait screen. Turn the
  tablet to read it.

The rules are `wideTreatment` and `firstHalf` in `src/lib/reader/reader.ts`.

## Highlights

A page kept for good, as a copy on the workstation and a way back
([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "Pages", for the record and the copy).

- **HIGHLIGHT** in the bottom row, before FULL SCREEN; **H** on a keyboard;
  **HIGHLIGHT THIS PAGE**, the page menu's first row; on a TV, OK on the cell
  (it is a stop in the controls' row) or MENU and OK on the row. H stays the
  reader's where the focus layer runs (a TV with the controls up), never the
  layer's h for ←: the reader's root says so with `data-focus-keeps`
  ([`FOCUS.md`](FOCUS.md), "h j k l").
- **Which page.** Paged, the one on screen; a spread asks, in reading order,
  then BOTH as one image. The strip keeps the page under the middle of the
  screen (the one it reads as the page being read), outlined while the
  controls are up, and the cell names it (`HIGHLIGHT P. 23`).
- **The cell**: HIGHLIGHT; KEEPING…, dashed, until the workstation has the
  copy, and while a page waits on the device for the next connection
  (`aria-disabled`, not `disabled`, so a TV's focus stays on it; pressed then,
  it brings the band back); ✓ HIGHLIGHTED, inverted, which opens the page's
  sheet; ○ HIGHLIGHT at 0.4 offline, whose press keeps the page on the device
  ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "Pages"; [`OFFLINE.md`](OFFLINE.md),
  "Writes that wait"), and says it needs the workstation only where nothing
  may wait (a hidden series, reveal, or storage the device refused);
  INCOGNITO at 0.4, disabled. A failure says why in the band (`P. 9 NOT KEPT · THE SOURCE DID
NOT SEND IT`) with TRY AGAIN, and nothing is kept.
- **Nothing over the art.** A yellow tick on the scrubber at each kept page;
  a 4px yellow rule in a letterboxed page's gutter, 6px off its outer edge
  (PageImage's `rule`), at 100% and below.
- **The page's sheet**: NOTE, SAVE IMAGE, DELETE with HIGHLIGHT DELETED · UNDO
  in the band, as the cover's band draws (its own class, `hl-band`).

## Zoom

Pages bigger than the fit, and a size that stays.

- **Zooming.** + and − (or =) step through 20, 25, 33, 50, 75, 100, 125,
  150, 175, 200, 250, 300, 400 and 500%, and stop at either end; Ctrl + the
  wheel and a two-finger pinch zoom freely in the same range; **0 is RESET**.
  The READING sheet's ZOOM row has the same: − · 125% · + · RESET, and so has
  SETTINGS' ZOOM and the TV's READING panel, which step through the one list
  (`ZOOM_STEPS`).
- **Paged:** the page box is the fit times the zoom (`--zoom`, which
  `PageImage` multiplies its `vw` and `dvh` by), so a zoomed page scrolls both
  ways inside its screen and each page starts at the top (at its right in
  R→L). While zoomed a drag pans the page instead of turning it; the edges
  and the keys still turn. **↑ / ↓ scroll the page** whenever it is taller
  than its screen (zoomed, or fit width): a screen at a time less the strip's
  overlap (`screenStep`), Ctrl + ↑ / ↓ the 100 px nudge, eased unless motion
  is reduced. The page scrolls in its own box, which the browser's arrows
  reach only once a click has put the keyboard in it, so the reader moves it
  itself. Its bottom is not a turn: → / Space turn.
- **Paged, zoomed out:** the page box shrinks inside its screen, centred both
  ways on the reader's black, in every fit and in a spread (the pair is
  centred). Fit width starts a page at the top, so below 100% it takes
  `align-items: safe center` (`.screen.shrunk`): centred while it is shorter
  than the screen, at the top once it is taller.
- **Vertical:** the strip's width is SIDES' width times the zoom. Past 100%
  it scrolls sideways inside its lane, and a drag down the lane still
  scrolls the page, the Android app's no-overscroll rule included (c1162);
  under it, it narrows as SIDES does,
  centred in the lane (at 20% a phone's strip is 82px of 412). The page under
  the middle stays there (Strip's own width-change anchor), unless the zoom
  has a point of its own (below). A chapter's band is words, not art, so it
  never narrows below `min(100vw, 360px)`: wider than a zoomed-out strip, it
  is centred over it. A tap anywhere in the lane, the black beside the strip
  included, is the strip's (the controls, or a double tap's zoom).
- **The scrubber on the strip** puts the page it names under the middle of the
  screen, which is where the strip reads the page being read: a page as tall
  as the screen at the top, a shorter one centred. With its top at the top, a
  page a fifth of the screen tall would leave the middle on a later page, or
  past the chapter's end in the next chapter.
- **Double tap:** a double tap in the middle of the page zooms **to 100% from
  under it, to 200% from 100%, and back to 100% from over it**. Two taps make
  one within 250 ms and 32 px (`DoubleTap`). So a single tap in the middle
  waits 250 ms before it shows or hides the controls, which then fade in
  ([`design/README.md`](design/README.md)). A tap elsewhere in that time lets
  the waiting one happen first, so a tap at an edge right after one in the
  middle doesn't turn the page under controls about to appear. By finger only
  in paged mode: there a mouse click turns the page.
- **Zooms keep their point.** A double tap's point, a pinch's middle and the
  pointer under Ctrl + wheel stay where they are on the page, rather than the
  page growing from its top left. Paged: the page's box is measured either
  side of the zoom and the screen scrolled back (`fractionOn`, `keepUnder`). A
  pinch holds the spot where the fingers began, not where they are each step:
  a page still narrower than the screen is centred and can't scroll, so
  measuring afresh drifts. The strip does it in its own place-keeping
  (`Strip`'s `anchorAt`), which otherwise keeps the middle of the screen when
  its width changes.
- **KEEP FOR ALL PAGED / ALL VERTICAL** makes the zoom where every series in
  that mode starts. It's kept **per mode and per screen class on this
  device** (`tsundoku.reader.zoom.<paged|vertical>.<phone|wide>`, phone below
  600px), so manga and manhwa keep different values, and a phone, a tablet
  and a desktop never overwrite each other's; a desktop window narrowed to
  phone width uses the phone's. RESET goes to the kept zoom first, then to
  100%.
- **A double page has its own zoom,** so reaching one doesn't force the
  reader to zoom out and lose the kept zoom. One image wider than it is tall,
  shown whole on a paged screen (not SPLIT into halves, not ROTATEd, not a
  landscape pair), fits at about half a single page's scale, so the single
  pages' zoom overflows it. It reads its own zoom instead (`showsDouble` in
  `zoom.ts`), starting at its kept one or 100%: zooming on it, by key, pinch,
  wheel or the ZOOM row, changes only it, and the next single page is back at
  its own. The ZOOM row says so (`DOUBLE PAGE ·`), and its KEEP is **KEEP FOR
  ALL DOUBLE PAGES**, kept per screen class like the others
  (`tsundoku.reader.zoom.double.<phone|wide>`, SETTINGS' DOUBLE PAGE cells).
  Each screen carries its own `--zoom`, so a turn slides the next page in at
  the size it settles at. A page's shape is the manifest's, or for an online
  source what its image arrived at, so an online double page switches to its
  zoom once it has loaded. Keeping the text the same size instead would make
  every double page wider than the screen to pan sideways, with ← → already
  turning pages.

The rules are in `src/lib/reader/zoom.ts` (`tests/reader-zoom.spec.ts`, which
walks the whole step list both ways and the clamp at both ends);
`tests/reader-zoom-range.e2e.ts` walks the ZOOM row to 20% and to 500% in
paged and in the strip, keeps 20% across a reload, and measures the geometry
below 50% on every device (paged, fit width, a spread, the strip's band, the
scrubber, a finger's taps); the zoom tests in `tests/reader-flow.e2e.ts` check
the page grows and scrolls, KEEP across a reload, RESET's two steps, the
strip, and the double tap's three cases with its point held and no controls
on the way, the single tap's controls arriving late and faded, the strip's
double tap, and a pinch holding its point. That last one dispatches its
touches to the page itself: devtools' synthetic touches go through Chrome's
own gesture handling on a scrollable screen, which takes some of them at
random.

## Boundaries

- **Paged:** after the last page comes a page of its own. It names the chapter
  that ended and the one that starts, in full ("Chapter 42", from the entry's
  own title when it has one), with "← TAP OR SWIPE TO CONTINUE" (the arrow
  follows the direction), and going forward opens the next chapter at page 1.
  Going back from a chapter's first page opens the previous chapter at its
  last page. The top bar's chapter (or book) buttons open it at page 1 too.
  Moving from one entry to another inside the reader never resumes where that
  one was left: resuming is for opening an entry from outside it, so a book in
  a series of books doesn't open mid-way.
- **Vertical:** the strip carries on, both ways, as in Mihon's webtoon
  reader. See "Vertical", below.
- **The end of what's available:** "END · LAST AVAILABLE", the series' title,
  RATING with FAV (the blocky 0–10 slider, as everywhere else:
  [`RATINGS.md`](RATINGS.md)), and a row under them that deletes the series
  (DELETE, the series screen's own action and confirmation:
  [`DELETING.md`](DELETING.md)) or adds a browsing record to the library (+
  ADD, BROWSE's own). A hidden series is read only under `/reveal`, so its row
  also offers **UNHIDE** (`?/hide on=0`, `UNHIDDEN ✓` once it answered). A
  press the action refuses says so in the row, in the row's own words and
  never the action's, whose lines may name a control this page also draws:
  **COULD NOT SAVE**, or, when UNHIDE's `?/hide` answers a `failure` (its one
  refusal: the series was taken into a Work since the page was drawn), **THE
  SERIES CHANGED · RELOAD**, since a reload draws the Work's row. A failure
  from the other forms, and any `error`, is COULD NOT SAVE. A series in a Work
  draws DELETE and no UNHIDE — its Work is hidden or taken out whole from the
  series screen. The block stays once the rating is set, showing what was
  chosen, so rating on this page never empties it; the note, `SHOWN WHILE
UNRATED`, goes with the first rating. An ongoing series whose source has added
  nothing for eight weeks adds one line — `ASURA SCANS HAS ADDED NOTHING SINCE
6 SEP` — and a cell ANOTHER SOURCE → that opens MOVE ([`MOVE.md`](MOVE.md)).
  No band: a quiet source isn't a broken one.
- **The end of a series in a Work** offers the next part
  ([`WORKS.md`](WORKS.md), "The end of a series"): a NEXT IN THE WORK block
  with the next part's cover, title, its own kind's line, `▶ START · CH. 1` and
  WORK →, between the title and the rating. **It is a tap, never a swipe**: a
  chapter boundary swipes on because the next chapter is the same thing, while
  the next series may read the other way and this is the one moment the rating
  is asked. A swipe or a key at the end page stays where it is; only the
  block's own cells cross. Caught up on an ongoing part keeps END · LAST
  AVAILABLE and offers a MEANWHILE row instead; a next part with no file reads
  online from its source (or says `○ OFFLINE · NOT CACHED` with START dimmed);
  and a run that is read says `THE WORK IS READ · n OF m` with WORK → in place
  of START at its last part. The kicker names the series when the Work carries
  on, and the foot gains `<WORK> · WORK`. A novel reaches the same page in
  either layout: in SCROLL its last volume's own end is the end page, so the
  block and the rating are there too. **On a TV the text reader's end page
  takes the pad**, as the image reader's does: the block, its WORK → and the
  rating are stops. **On a phone** (under 600px) the block's row of cells is
  one line each, and beside the 64px cover the column is about 270px, while
  START, DOWNLOAD FIRST 10 EPISODES (or NOT QUEUED · TRY THE SERIES, or
  ALREADY QUEUED) and WORK → are over twice that. So on a phone the row leaves
  the column (`.col` is `display: contents`) and spans the block under the
  cover, and wraps: START on a line of its own, its note beside it or under
  it, and the other cells sharing the next line, each a 64px stop. The
  MEANWHILE row's cell wraps to two lines there rather than squeezing the
  row's words, and its MEANWHILE label is 84px, whole (72px cuts it).
  `tests/work-end-frame.e2e.ts`, "on a phone", measures every cell inside the
  block at the phone project's Pixel 7 (412 wide), refused cells included.
- **The next chapter isn't downloaded** (imported from a backup, read online):
  the boundary says so, "○ NOT DOWNLOADED", and doesn't pretend it opens.
- **Offline:** "○ OFFLINE · CACHED STILL OPENS" and "○ NOT CACHED" on the next
  chapter. "↓ CACHED" shows only when the next chapter is on the tablet
  ([`OFFLINE.md`](OFFLINE.md)), and offline a cached next chapter continues as
  usual. The offline sentence names what can't open, not a count of what is
  cached.

## Vertical

The strip holds a **window of chapters**: the one being read, the one
before it and the one after (`stripWindow`, `src/lib/reader/reader.ts`).
Between each two is a 320px band, ruled above and below, naming the chapter
that ended and the one that starts, with ↕ KEEP SCROLLING (↓ LOADING while
its pages are on their way).

**Pages are asked for as they near the screen** (`loading="lazy"` on the
strip's images; every page's box is sized from the manifest already, so the
browser knows where each is). Asking for all three chapters' pages at once,
well over a hundred images, starves the ones being read on a slow or relayed
link: they sit on their loading box while pages far below download, and the
service worker's fetches time out. Measured on a link throttled to 4 Mbit/s
and 300ms: all at once, one page shown after 40 seconds; lazily, each page
shown within half a second of scrolling to it.

- **Across a band, either way.** Once a page of another chapter crosses the
  middle of the screen, the reader moves to that chapter: the URL, the
  controls, the progress events and the rating follow (a navigation with
  `replaceState` and `noScroll`). The strip stays as it is, so nothing on
  screen moves. A chapter read online gets its data in more than one step,
  and the step for the chapter being left can land between the crossing and
  the arrival: only the arrival ends the crossing, or the arrival looked like
  CH. → from the controls and snapped the new chapter's first page to the top
  of the screen (until 2026-11-24; `tests/browse-online.e2e.ts`, "nothing
  jumps at a band"). Going on past a band marks the chapter left as read. Going
  back up past one goes back into the chapter before, still loaded, as Mihon
  does.
- **The window moves with the reader.** Arriving in a chapter loads its
  neighbours (their manifests, then pages as they scroll in) and lets go of
  anything further away.
- **Nothing jumps.** A chapter arriving or leaving above the page being read
  would shove it. `keepPlace` notes the page under the middle of the screen
  first and puts it back after. It does this by hand: the browser's scroll
  anchoring is off on the strip (`overflow-anchor: none`), since it does
  nothing at the very top of a page and would otherwise do it twice.
  **Changes that land together are kept once.** A chapter's data and its
  neighbour's pages can arrive in the same moment, read online above all. A
  `keepPlace` started while another is still waiting for the DOM joins it:
  its change is made, and the one already waiting measures both. Two
  measuring side by side each took the place from before either change and
  each told the Page Down glide the content had moved. The window was put
  back once, the glide went twice as far, to the top of the strip a chapter
  back, and from there the strip crossed back and forth or walked back
  through the series by itself (c1153, 2026-11-26; `tests/browse-online.e2e.ts`,
  "never walks back by itself", whose pages arrive 0.3 to 2 s late).
  **The page under the middle is the strip's, whatever covers it:** READING's
  sheet, the controls, the lookup or a banner over the middle are looked
  through (`stripSlotAt` in `src/lib/reader/strip-slot.ts`, every element
  under the point, the first page slot or band inside the strip). Otherwise
  the strip can lose a whole chapter: VERTICAL picked in READING opens the
  strip at the reader's page, the chapter above arrives while the sheet still
  covers the middle, the top element there is the sheet, nothing is kept, and
  the strip shows the chapter above under a URL naming the one below. The
  rotation's and a reshaped page's look-ups use the same rule; nothing under
  the point (a gap) keeps nothing.
- **Nor while the strip moves.** What lands above the page being read waits
  until nothing is moving the strip: a neighbour arriving or leaving above it,
  its pages coming in, or a page above arriving another size (`splitAbove`,
  `pagesWait` and `boxesHeld` in `src/lib/reader/reader.ts`, `whenStill` in
  `ImageReader.svelte`). Changes below it land at once, since they can't shove
  it. Still is no finger on the screen and no scroll for 250 ms (`STILL_MS`);
  then everything that waited is made at once, in one `keepPlace`. A chapter's
  pages wait too while the chapter itself is not on the strip yet: its landing
  above waits, and its slow list can answer first. Made at once, they found no
  chapter to go into and were lost, and the chapter landed with none, a
  LOADING band until the next crossing asked again (c1743, 2026-12-30;
  `tests/browse-online.e2e.ts`, "lands with its pages once it is still").
  Putting the place back is a scroll set by hand, and a touch browser can drop
  that while a finger or a fling is moving the page: the owner, reading a
  manhwa online on a tablet over Tailscale, scrolled up into ch. 57 while
  ch. 56 landed above it, eleven screens of pages, and was at 57's first page
  two seconds later; crossing into 58 again, the strip walked back to 57 and
  56 by itself (c1158, 2026-11-27; the library's `reading_events` showed every
  step). `tests/browse-online.e2e.ts`, "waits for a still strip", models that
  browser on chapters of 25 tall pages from a source slow to list them, their
  images late and all one shape, with a finger (CDP touch events): `scrollBy`
  does nothing from the finger's touchStart to its touchEnd, so a keeping the
  reader makes while the finger is down is lost, as on the tablet. It waits
  for the states it names, never for a time: the chapter above on the strip
  before it moves, the strip's own crossing (the page under the middle, not
  the address, which waits for the slow source too), and the chapter above's
  list answered while the finger moves before it stops. Until c1743
  (2026-12-30) the wheel moved the strip, a round trip either side of it set
  "moving", and an 8 s wait stood for the chapters either side: it was red
  about one run in five. When the chapter above took longer than the 8 s (its
  list queued behind the images' own asks for lists, in a world that trusts a
  list 15 s), the wheel met the top of the document and scrolled nothing, the
  reader was still under a strip the test called moving, and its keeping of 25
  pages was dropped (the reader's still was right: no finger and no scroll).
  Or the strip walked past its five pages of slack while the loops waited for
  the address.
- **Nor on turning the device.** Portrait to landscape, or back, changes the
  strip's width, and every page's height scales with it while the scroll
  offset doesn't: in a manhwa that lands several pages away. The strip notes
  on every scroll which page is under the middle of the screen and how far
  down it, and when its width changes (a `ResizeObserver`, so SIDES and a
  resized window too) it puts that point back under the middle. It notes the
  place ahead of time because by the time a rotation is seen the layout has
  already moved; and pages crossing the middle while it settles aren't read,
  or the reader would follow the jump into another page or chapter.
- **Nor when a page arrives another size.** A page read online has no size
  until its image arrives ([`READING-ONLINE.md`](READING-ONLINE.md), "Manga online"), so
  its box is a guess that can grow or shrink above the page being read. When
  one arrives, the strip notes the page under the middle, lets the box (and
  any still guessing) take the new shape, and puts that page back, as
  `keepPlace` does for a chapter. While the strip moves, the boxes above the
  page being read that would change keep the shape they wore, and take the new
  one once it is still, in the one keeping of "Nor while the strip moves"
  (`boxesHeld`): an arrival changes every guessing box, and the scroll putting
  the page back, tens of thousands of pixels, was dropped under the finger
  (c1743; `tests/browse-online.e2e.ts`, "arrives another size while the strip
  moves", holds one page of the chapter above for it). Below the page being
  read, and on a paged screen, the shape is taken at once. Not the
  `ResizeObserver` above: it can't tell a page's new shape from a chapter
  arriving, which `keepPlace` has already put right, and the two corrections
  fight. The rule for the guess is
  `shapeOf` in `src/lib/reader/reader.ts`; `tests/browse-online.e2e.ts` ("tall
  pages") reads a 600 × 3000 page, paged and on the strip. **The page's move is
  measured in the document, as `keepPlace`'s is, never on the screen.** Every
  guessing page wears the last shape learned, below the page being read too,
  so one arrival can shorten the strip by chapters: Asura opens each chapter
  with a 1200 × 800 banner and fills it with 800 × ~15,000 strips, and the
  next chapter's banner landing turned every guessing page into a banner. The
  document then ends above the scroll position, and the browser pulls the
  window back to its new bottom before the strip puts the page back. Measured
  on the screen, that pull read as part of the page's move: the page was put
  back right, but a ↓ glide in flight was told the wrong move, kept an aim past
  the end, and rode to the bottom of the strip, from mid-chapter to the next
  chapter's last page in one frame (c1207, 2026-12-01; in Chromium and
  Firefox). `tests/browse-strip-reshape.e2e.ts` and its `-firefox` twin hold
  the banner until a glide is under way, then let it land. A page the reader
  unmounted before its image came (a switch to VERTICAL while the first page
  still loaded) does not teach its shape: that would move a box with no strip
  keeping the place.
- **A page still guessing its size is never shorter than the screen, and a key
  step stops at it** (`$lib/reader/strip-guess`, `PageImage`'s `guess`,
  `ImageReader`'s `stripStep`). A page whose size the reader does not know is
  drawn at another page's shape until its image arrives. On a narrow strip
  (SIDES on a tablet, a TV at 520 px) that box can be well under a screen
  tall, so one ↓ would cross a whole page a slow source had not sent,
  `reshaped` would then keep the wrong page under the middle, and at a
  chapter's end a step would reach the end page or the next chapter. The size
  is unknown for a page read online (sources never say) and for a stored page
  the manifest could not measure (an AVIF or JXL, or a JPEG whose frame header
  is past the head the reader takes). So on the strip, while it is a guess:
  - its box is at least `100dvh` tall, and marked `data-guessing` while it
    loads;
  - a forward key step (↓, PageDown, Space) that would carry the _middle of the
    screen_ past the bottom of such a page goes only as far as putting that
    page's top at the top of the screen, and no further while it loads. Every
    guessing page in the step's path is asked, not only the first. A page whose
    bottom is already above the middle (read past with a wheel or a thumb)
    holds nothing;
  - ↑ is free, the wheel and touch scroll as before, and a held key and
    reduced motion take the same stop (a held key's hold ends, then glides to
    the page's top).

  A page that _failed_ keeps its screen-tall box but is not a stop (a TV has no
  wheel to go round it, and RETRY is a press away). A page that never answers
  stops holding after `GUESS_WAIT_MS` (10 s), counted from the first step it
  held, not from the chapter's mount: counted from the mount, every page
  reached after the first 10 s, the chapter's end included, would be no stop
  at all. A page that has loaded is never a guess: it learns its own shape,
  even where the manifest had none. Tested in `tests/strip-guess.spec.ts` (the
  rule) and `tests/browse-strip-guess.e2e.ts` (slow, sizeless online pages
  held by `page.route`, at a narrow strip and at full width).

- **Opening** puts the page the reader resumes at at the top of the screen,
  or, when the reader left it partway down, that point of it back at the
  reading line ("The place in the page", below).
  That happens after SvelteKit's own scroll on arrival (`afterNavigate`),
  which would otherwise put it back at the top of the document and open a
  chapter on its first page, whatever its progress said. **Only for the entry
  that navigation arrived at:** a mode switch opens the strip with no
  navigation, so a place left set would be replayed by the next crossing's
  arrival, scrolling the strip back a whole chapter. "The entry it arrived at"
  is the navigation's own target (`to.params.entry`), not the reader's data:
  a chapter read online keeps the reader and its data while the next
  chapter's comes ([`READING-ONLINE.md`](READING-ONLINE.md), "Only when
  opening"), so on a crossing the data still named the chapter left, matched
  a place left by a mode switch, and sent the strip to that chapter's first
  page (c1158). The document's own load (a reload, a link opened anew) names
  no params there, so its target is the reader's own chapter: matched against
  nothing, it dropped the place before the opening's own tick, and a reload
  kept the scroll SvelteKit put back, measured before the device's zoom
  widened every page, pages away from where it was.
- **CH. ← / →** in the controls go to a neighbour already on the strip by
  scrolling to it, and to anything else by starting the strip over there.
- **The scrubber** moves within the chapter being read.
- **SIDES** (0, 10, 20 or 30% a side) brings the strip in from both edges, for
  a strip that fit to a landscape tablet's width would be enormous. A tap on
  the margins still shows the controls.

### The place in the page

A manhwa's page is several screens tall, so a page alone sends the reader back
to its top, screens before where they stopped. The strip also keeps **how far
down the page the reading line is** (the middle of the screen, where the strip
reads the page being read), as a fraction of the page's height in
ten-thousandths, 0 to 9999 (`src/lib/reader/strip-place.ts`). A fraction, not
pixels: the same point of the page comes back at another width, another zoom
or SIDES, or on another device.

- **Where it goes:** with every `page` settle, the `open` it was opened at, and
  the `close`, as the event's `offset` ("Progress", below), **with the page it
  was measured on**: page × 10,000 + the place (`storedPlace`), so page 3
  (index 2) seven tenths down is 27000. In the URL as the bare place, `?in=`
  beside `?p=` (`?p=3&in=7001`), and so in the history entry.
- **Where it comes from:** `?in` counts only beside a `?p` naming the same
  page, and never with `?p=last`. With no `?p`, the server's saved place, only
  when it names the page the entry resumes at (`placeOnPage`, in
  `+page.server.ts`'s `startIn`). An importer, a duplicate's merge or a book's
  UNFOLD that moves `last_position` clears `last_offset` with it
  ([`READING-LOG.md`](READING-LOG.md), "The place beside the page"), so the new
  page opens at its top. A row one of them moved before they did keeps the
  old place, which names the old page and is refused, so it opens at the top
  too, never seven tenths down a page nobody left there. A folded book read in
  another edition is another case, when its matched page has another number
  there (`recordReading` maps the page, not the place): refused the same way.
  Anything else, an old record with no fraction included, opens the page at
  its top.
- **Opening, a reload and a step back in history** each scroll that point to
  the reading line, once the page's box is laid out. A page whose size the
  manifest gives stays put after that: a chapter arriving above is kept by
  `keepPlace`, an image above by Strip's `reshaped`, both keeping the top of
  the page under the middle, which keeps the point too.
- **A page whose box is a guess** (every page of a chapter read online, whose
  manifest gives no sizes, and a stored page it could not measure) is
  another matter. Its box is the strip's guess until its image arrives, and
  images arriving above change the guess too, since the guesses wear the
  last shape learned. Keeping its top would shrink the point by the guess
  over the real height: a place at 0.70 of a guess 2.7 screens tall landed
  at 0.13 of the page's real 14. So the place is **held** (ImageReader's
  `pendingPlace`, Strip's `hold`): after every reshape, the same point of
  that page goes back to the line. It is let go once the page has learned
  its own size (and been put back a last time), or **the moment the reader
  moves the strip themselves**: a wheel, a finger dragging, a key, or a press
  anywhere but on a page (the scrubber, CH. ← / →, the scrollbar). A tap on
  a page only shows the controls. Scrolls are no sign of the reader, since
  the strip's own placing and keeping scroll too. A reader who has read on
  is never pulled back. While it is held, the settles and the closes send
  the held place, never one measured on the guessed box (which, near the
  strip's ends, may not even reach the line). The hold is set when the strip
  opens, while the page is still loading; an image that fails after that
  does not end it (nothing is learned), and RETRY is a press on the page, so
  the place holds through the failure and the image RETRY brings. No opening
  places a page whose image had already failed: each comes before any image
  can answer.
- **Once:** the place belongs to the strip's opening alone. A later mode
  switch to the strip opens its page at the top, and so does an entry opened
  in a paged mode and switched to the strip on the same page: its paged open
  sent no place, so the server's is gone too, and the device keeps none
  (ImageReader's `startPlace` is set only when the entry opens on the strip).
- **Two settles, on two timers.** The page's own still comes 800 ms after the
  page under the middle changes, whether the strip is still moving or not.
  A second comes once the strip has been still for 800 ms, so a place moved
  inside one page is sent too. Nothing is sent when neither page nor place
  changed. One timer re-armed by every scroll would send nothing during a
  long unbroken read, and each event's time is capped. Each event is a lap
  of the clock, so the minutes read add up the same (the text reader's
  scroll mode does likewise).
- **Paged modes send no place:** a page settle there clears it, so a page
  left in paged mode opens at its top in the strip.

Tested in `tests/strip-place.spec.ts` (the fraction, its round trip at another
height, what the URL may carry) and `tests/reader-resume-flow.e2e.ts` ("the
vertical strip resumes inside the page it was left on": pages three screens
tall, left seven tenths down page 3; the row and the URL, then a reload, ▶
CONTINUE with no `?p`, and a popstate into the reader; and a slow scroll that
never stops still sending the page it reaches). Its describe "a chapter read
online" serves the reader's data with no sizes and 800 x 6000 images late:
page 3 left at 0.7 is back at 0.7 once it and the pages above have arrived,
and the row still says so; what is sent while the page is a guess is the held
place; and a wheel before the image arrives lets the place go. A chapter left
seven tenths down page 3 on the strip and opened paged by ▶ CONTINUE, then
switched to VERTICAL in the READING sheet, opens page 3 at the top of the
screen, and its row has no place once the paged open is in. And a page 3 whose
first image request fails is held while it has failed (the row and `?in`
exactly the place), and after RETRY brings its image it is back at 0.7.

Tested in `tests/reader-flow.e2e.ts`: across the band and back, that the page
being read stays put through a rotation both ways, and that nothing moves when
chapters arrive above or when the reader crosses a band; and in
`tests/reader-strip-keys.e2e.ts` ("a chapter arriving above while READING is
open keeps the page being read"), which holds the chapter above until the
sheet is open.

## Two choices for the strip

Device settings in SETTINGS › 01 — READING · IMAGES, vertical only:

- **CHAPTERS: RUN ON | STOP AT THE END.** Run on is the strip as above, the
  next and previous chapters loaded beyond a band. Stopped, the strip holds
  the chapter being read alone: after its last page a band ends it with NEXT
  CHAPTER →, and at its top ← PREVIOUS CHAPTER, each a button that opens that
  chapter. For a reader who wants to decide when a chapter ends.
- **TO THE TOP: OFF | ON** (off unless asked for). On, once past the chapter's
  first page a square ↑ sits bottom right and glides back to the chapter's
  first page. Above the 56 px edge where a pointer brings the controls up, so
  reaching it with the mouse doesn't summon them over it (they would vanish
  from under the pointer); away while the controls are up.

## Scrolling on a PC

The vertical strip on a computer scrolls smoothly, as Mihon's does, without
losing responsiveness, and the keys move it a screen at a time.

- **A mouse wheel's notch eases** the strip instead of jumping it
  (`src/lib/reader/smooth-scroll.ts`). An exponential approach, not a timed
  tween: each frame covers the same share of what's left, so the first frame
  already moves most of the way (the response is immediate) and the rest
  settles in ~120 ms; a second notch extends the target instead of queueing,
  so it never trails the hand. Measured headless in Chromium: 20 notches are
  136 frames of shrinking steps, where the browser's own scroll makes 20
  one-frame jumps of 100 px.
- **Only a mouse wheel's notches.** Firefox reports them in lines; Chromium
  in CSS pixels, a notch being 100 or 120 device pixels divided by the
  screen's scale (66.67 at 150%). A trackpad's or touchscreen's stream, which
  the browser already scrolls smoothly with momentum, stays native, as do
  Shift + wheel (sideways, when zoomed past the screen) and Ctrl + wheel
  (zoom). A notch goes as far as its event says, as the browser's own scroll
  would.
- **↑ / ↓, PageUp / PageDown, Space / Shift + Space move a screen**, less 15%
  so the last lines read stay in sight, eased the same way. At any zoom: the
  strip scrolls the window, so a screen is the window's height.
- **Keys glide, the wheel doesn't.** The wheel's approach starts at full speed
  so a notch feels instant; over a whole screen that would be a lurch. A key's
  move eases in and out instead, 220 ms for a screen and 160 ms for a nudge.
  Pressed again mid-glide (a double ↓), it adds the step to where it was going
  and glides on from where it is. A glide never starts backwards: a frame is
  stamped when it began, which under load is before the key, so the ease would
  otherwise run the wrong way first.
- **A held key scrolls steadily and stops when it comes up.** If every repeat
  added a step to where the strip was going, the aim would run far ahead and
  the strip would keep travelling after the key was released (measured: 30
  repeats at ~30/s ran another 23,210 px after the keyup). Repeats add no
  step: the strip scrolls at the speed one press covers in its glide — a
  screen per 220 ms, a nudge per 160 ms — and the release eases out over 160
  ms, about a third of the nudge further (33 px on a 100 px nudge, 185 px on a
  screen). **It gets to that speed over the glide's own length:** the speed
  climbs in a straight line from rest, so the first 16 ms frame of a held
  screen moves 2 px where the steady speed moves 56, and the full speed
  arrives at 220 ms (160 for a nudge). What it covers is the ramp's own
  integral between two frames, so the shape is the same at any frame rate, and
  it adds up from the strip's own position, because a browser's `scrollY` is
  whole pixels and a fast screen's first steps are less than one. A repeat
  leaves a ramp under way alone. A key up mid-ramp eases out from the speed it
  had, not the full one. Something else scrolling stops the strip for a frame
  and the next repeat carries on up the same ramp, because the browser's
  scroll anchoring does that as images come in above and a fresh ramp would
  sag for 220 ms each time. A hold that reached the end starts from rest if
  the strip grows, and one that finds a press's glide or a wheel's approach in
  flight starts at the speed it has. A tap still glides one step and two
  separate presses still add two. Everything that can take the keyup away ends
  the hold, in one of two ways. The key's own release and the window losing
  focus **ease it out**, as a keyup does. A lock (the lookup panel or the page
  menu opening, each locking the page), the READING sheet opening, a change of
  mode, a jump to another chapter and the page being hidden **stop it at
  once** (`endHold(true)`): the strip it was moving is covered, locked or no
  longer the one on screen, so it does not ease on under them and the repeats
  are not the new chapter's. Hidden is on that side because rAF is suspended,
  so an ease would wait for the return and land on its target in one frame.
  **A strip crossing is not a jump**: scrolling on across a band keeps the
  strip and the pages around it, so the glide, the wheel's ease and a held
  arrow all read on through it. A second scroll key during a hold takes over
  from where the strip is: the hold ends and the new key glides its own step.
- **The speed and direction are the press's own.** A repeat re-reads its own
  modifiers, so releasing Ctrl mid-hold would jump a nudge to a screen's speed
  and Shift mid-Space would turn it round; the first press's step is what the
  hold keeps until the key comes up.
- **Ctrl + ↑ / ↓ nudge** 100 px: to bring a panel the screen cut in two into
  view without the mouse.
- **← / → nudge too**, the same 100 px: **← is Ctrl + ↑ and → is Ctrl + ↓**,
  reading on to the right as a paged L→R reader's → does, so a panel reads
  with one hand and no modifier. They follow the mode, not the kind: a manhwa
  set to paged still turns pages on ← →, and a manga on the strip nudges.
  Ctrl + ← / → do nothing new. **Zoomed wider than the screen** (the lane
  scrolls sideways, "Zoom" above) ← → pan the strip 100 px sideways instead:
  they are the one way a keyboard has to reach its sides, which the browser's
  own arrows reach only after a click has put the keyboard in the lane. On a
  TV they nudge with the controls hidden (a remote has no Ctrl, so this is its
  only nudge); with the controls up they stay the focus layer's ("On a TV and
  on a remote").
- **Anything else scrolling stops it** (the scrollbar, a drag), except the
  strip keeping its place: when a chapter or a reshaped page arrives above,
  the strip scrolls with it (`keepPlaceBy`) and says so, and an ease in flight
  moves with the content rather than losing the notch.
- **Reduced motion**: the wheel stays native and a key moves at once.

Tested in `tests/smooth-scroll.spec.ts` (the approach, notches at any scale,
place-keeping, the steady hold, its stop and its first frame not running
backwards, and the ramp with every event that can meet it),
`tests/reader-flow.e2e.ts` (a notch eased through the real strip to where it
aimed, ↓ and ↑ by a screen) and `tests/reader-strip-keys.e2e.ts` (← and → on
all four devices against Ctrl + ↑ and Ctrl + ↓, Ctrl + → / ← doing nothing,
the zoomed pan, a paged reader still turning; and the held ↓, which stops on
the keyup, on a second key, on blur, on the page being hidden, on the page
menu, on the READING sheet and on a jump to another chapter, and which reads
on across a band — those cases measured on a page slot, since a crossing
reshapes the strip; the start from rest, frame by frame after a real press; a
jump through history to a chapter off the strip, and the page hidden
mid-ramp, which stops there and is not moved by a later repeat or the
return).

## Full screen

FULL SCREEN, a cell in the controls' bottom row of both readers
(`src/lib/reader/fullscreen.svelte.ts`), takes the browser's bars away and
EXIT FULL gives them back. A phone over home Wi-Fi gets plain http, where a
browser won't install tsundoku as an app ([`WIFI.md`](WIFI.md)): this is how it
loses the frame. Offered only where the browser can
(`document.fullscreenEnabled`: Android's browsers, desktops; not an iPhone's
Safari, which allows it for video only), not in an installed app, which is
full screen already, and not in tsundoku's own Android app either: its window
is the screen, so there is no frame to take away, and asking the WebView for
one only swaps the page for a black picture ([`ANDROID.md`](ANDROID.md), "A
fullscreen picture"). The player's FULL asks the same question
([`ANIME.md`](ANIME.md), "Portrait"). Decided after hydration: the server
can't know (`fullscreenOffered`, counted by `tests/fullscreen.spec.ts`).

**A phone's bottom row scrolls.** At 360 px its cells are wider than the
screen: on the text reader FULL SCREEN would be off the right edge at 100%
text, and on the image reader `CH. 28 →` at 130%. The cells keep their size
and order and the bar keeps its 64 px (a second row would take the reading
area's); SETTINGS ↑ keeps its whole width, with the summary ellipsized beside
it, and a sideways drag on the row reaches the rest. While more of the row
lies past the right edge, a 28 px fade of the bar's own ground covers that
edge, and it is gone once the row is scrolled to its end: it follows the
scroll (`more-edge.ts` sets `data-more="right"` on the row from its
`scrollLeft`), since a fade that stayed would say there is more on a row that
has none. It is drawn over the cells, so a pressed cell at the edge does not
hide it, and only under 600 px; a TV's and a tablet's row are untouched.

## Loading, failure, missing

A page shows "P. 15" and a sliding bar in its own box, sized from the
manifest, until it loads. If it fails: "P. 15 DID NOT LOAD / WORKSTATION DID
NOT ANSWER" and RETRY, which asks again with a new URL. An entry with no file
at all is one screen: "CH. 29 IS NOT DOWNLOADED", and ← SERIES.

**A page that didn't load says so from its top**, and keeps the message in
sight while it scrolls past (sticky at about the screen's middle). Centred in
the page's box, a manhwa slice's message would be a scroll through black away;
a page that fits the screen shows it centred.

## Pages

`src/lib/server/pages/` decides where an entry's pages come from:

- `entry_pages` rows (a Hentoid folder, in its stored order);
- a ZIP (`.cbz`, `.zip`): its images, naturally sorted as Mihon does;
- a RAR (`.cbr`), a 7z (`.cb7`) or a tar (`.cbt`): unpacked once to a cache
  and read as a folder (`src/lib/server/archive/comic.ts`);
- a PDF: each page its picture read from the file as it is, or drawn the first
  time it is asked for and kept in that cache, in a tab and on THIS PHONE. A
  computer reads one whose every page is one picture, and refuses one with a
  page to draw;
- a plain folder;
- a `sample:` series from the seed, whose pages are generated PNGs with the
  page number drawn on (every seventh one wide), so the reader is developed and
  tested against something that turns.

An archive is told by how its file starts, not by its name
(`src/lib/server/archive/format.ts`): a ZIP called `.cbr` is read as a ZIP.
One that can't be read answers the page and manifest asks with a 415 that says
why. What the importer takes, and how each kind is read in each edition, is
[`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "Loose comics".

`GET /api/entries/<id>/pages` is the **manifest**: every page's width and
height, read from the first 64 KiB of each image (JPEG, PNG, WebP, GIF), and a
version that changes when the files do.
`GET /api/entries/<id>/pages/<n>?v=<version>` is one page, `private` and
`immutable`, so a turn back is instant ("Preloading"). Hidden means hidden: a
hidden entry is a 404 while reveal is off.

## Progress

Everything goes through `POST /api/reading` ([`READING-LOG.md`](READING-LOG.md)):

- `open` when an entry opens;
- `page` once the reader has settled on a page (800ms), which also keeps
  `?p=` in the URL, so a reload resumes; in the strip, with the place in the
  page as `offset` and `?in=` ("The place in the page"); never once the reader is being left
  ([`NAVIGATION.md`](NAVIGATION.md), "A screen being left writes nothing"),
  when `close` carries the page;
- `finish` on reaching the last page or crossing out of the chapter;
- `close` on leaving: when the page itself goes, a beacon from a computer
  (kept instead when the beacon can't go, and always kept in a tab and on THIS
  PHONE, whose server goes with the page), and otherwise posted and kept until
  the workstation has it ([`OFFLINE.md`](OFFLINE.md), "Reading offline doesn't
  lose stats"); in the strip with the place in the page: a close with none
  clears the saved one, and the `pagehide` close of a document being left
  comes after the navigation's own.

**A history entry into the reader opens the page it was left on**, incognito
included: the reader keeps `?p=` in the entry as well as in the address bar
(`keepHistoryUrl`, `src/lib/reader/history.ts`;
[`NAVIGATION.md`](NAVIGATION.md), "A screen being left writes nothing").
Otherwise a popstate into the entry would open the page the last real
navigation named; incognito, with nothing saved, that is page 1.

Durations are the gap since the last event, capped at two minutes, and time in
the background isn't reading (`ProgressClock`). The text reader's cap is five
minutes, and the player counts only what played
([`READING-LOG.md`](READING-LOG.md), "The caps").

**Incognito** is decided by the server: while it's on, `/api/reading` answers
`{saved: false}` and writes nothing ([`PRIVACY.md`](PRIVACY.md)). A reader
opened incognito also sends nothing itself: leaving the app ends the cookie
while that page may still have a settle, a finish or its close to send. The
reader shows it:

- a 2px dashed rule along the top edge;
- a dashed INCOGNITO cell in the controls;
- NOT SAVED on the meta line;
- the dashed note on the boundary page.

Rating and FAV still save, through the series screen's actions (a book in a
series of books rates itself).

## The rating, FAV and REMEMBER, with nobody answering

The end page's RATING and FAV, the READING sheet's RATING and the top bar's
FAV save through the series screen's own actions, under its keys
(`rating:<series>`, `fav:<series>`; a book in a series of books, the book
sheet's `book-rating:<series>:<entry>` and `book-fav:<series>:<entry>`). Each
tap saves in its field's turn behind the series screen's and the tile's
(`saveHeld`, `src/lib/saves.svelte.ts`), so a drag on the slider never lands
out of order, and the value stays drawn after it was stored: the reader is
not read again for it.

- **On the self-hosted app, a save that got no answer waits on the device**
  ([`OFFLINE.md`](OFFLINE.md), "Saves on it"): the slider reads **WAITING TO
  SEND** with its blocks still drawn inside the dashed outline, and FAV is
  drawn dashed. The item is the series screen's, so a rating made here and one
  made there offline (in another tab too) are one item, the later winning.
  When the outbox has sent it, the reader is read again and draws what the
  workstation has. Never in a hidden series, with reveal on or in incognito.
- **An answered failure** (an action's `fail()`, a 5xx, a 404), or no answer
  where nothing may wait (incognito, reveal, a tab, THIS PHONE), reads **NOT
  SAVED**, the value still drawn. Before, the reader dropped every failure
  and drew the tap as if it were stored.
- **The reader draws no band** (the layout draws none on `/read`): a band
  raised here, and a refusal of a waiting save, are told by the band on the
  next screen out of the reader, once. The refusal is counted on the device,
  so it survives the reader's close.
- **REMEMBER on DIRECTION** saves the same way, held in its field's turn
  (`saveHeld`), under the key a novel's LAYOUT shares, since both are
  `series.direction`: `direction:<series>`, the series' own even in a series
  of books. On the self-hosted app one nobody answered waits on the device
  (never in a hidden series, with reveal on or in incognito), and the
  READING sheet's SERIES DEFAULT note says the remembered mode under the
  waiting mark's dashed underline while it is not stored, waiting or failed;
  once the outbox has sent it, the reader is read again and the note draws
  what the workstation has, unmarked. Its band, DIRECTION NOT SAVED with PUT
  BACK, is told on the next screen out, as the rating's; a refusal is told
  on the series' band. An answered failure, or no answer where nothing may
  wait (a tab, THIS PHONE, incognito, reveal, a hidden series), raises that
  band too, where before the reader dropped it. A REMEMBER that waits is
  the mode a reader starts in when another screen opens it; a whole page
  load starts at the stored mode, its note still marked
  ([`OFFLINE.md`](OFFLINE.md), "Limits").

**The screen stays awake** while the reader is open (`navigator.wakeLock`),
re-acquired when the app comes back to the foreground. A browser that refuses
(no secure context, battery saver) just lets it sleep.
