# Focus, and the D-pad

tsundoku runs on a TV ([`TV.md`](TV.md)), and a TV is driven by a remote: the
D-pad sends arrow keys, OK sends Enter, Back is a history back or Escape. Tab
order is not how a D-pad moves (the arrows go to the nearest focusable thing
_in that direction_), and Android's WebView does not expose Chromium's own
spatial navigation. So this is tsundoku's own small layer, for the whole app.
Desktop keyboard users get it too, with the same focus mark, and h j k l move
as ← ↓ ↑ → do wherever the arrows move focus ("h j k l", below).

## What runs

`src/lib/focus/`:

| File          | What                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `geometry.ts` | The pure decision: given the focused rect, a direction and candidate rects, pick the next. No DOM, unit-tested. |
| `dom.ts`      | What counts as a stop, what is visible, and which keys (arrows and letters) a text entry or a screen owns.      |
| `keys.ts`     | The remote's keys as decisions: BACK, MENU, OK's press-versus-hold (`OkPress`), and h j k l. Unit-tested.       |
| `layer.ts`    | The key listener, scopes, the start of a screen, scrolling, BACK's climb, and focus across history.             |
| `index.ts`    | What the app imports.                                                                                           |

The root layout installs it once (`installFocusLayer()` in `onMount`). A screen
does not opt in.

## How it decides

An arrow goes to the nearest thing that way, and "that way" is an edge test: a
thing is to the right only if its left edge is at or past the focused thing's
right edge (and so on for the other three). So → at the end of a row stops
there; it never wraps to the next row the way Tab does.

Among the things that way:

1. One that overlaps the focused thing across the way wins: in a grid ↓ keeps
   its column rather than sliding one cell sideways.
2. Then the smaller gap along the way.
3. Then the smaller gap across the way (a ragged last row lands on its nearest
   cell).
4. Then the larger overlap, then DOM order. A wide CONTINUE card over two of a
   six-wide grid's columns lands on the left one, under the card's left edge.

An off-screen candidate still counts; focusing it scrolls it into view. An
element that is hidden (`display:none`, `hidden`, `inert`, a closed `<details>`,
a zero rect) is not a stop, and neither is one inside `[aria-hidden="true"]`.

**`tabindex="-1"` is not an opt-out.** It takes an element out of the browser's
own Tab order, but it does not hide it from the layer: a stop is
`button:not([disabled])` (beside `a[href]`, the form controls, `summary`, and
`[tabindex]:not([tabindex="-1"])`), so an enabled button is a stop whatever its
tabindex. `data-focus-skip` is the opt-out: `isVisible` refuses anything inside
it, as it does inside `inert`, `hidden`, `data-focus-off` and
`[aria-hidden="true"]` (`src/lib/focus/dom.ts`).

`tests/focus-geometry.spec.ts` pins these: rows, a ragged last row, a card over
two cells, an overlapping candidate, nothing that way, a candidate scrolled
off-screen.

**Nothing focused yet.** A screen in outline draws no mark. The first arrow puts
focus on the screen's start and does not also move it.

**The start of a screen** is its `data-focus-start` element (the first
CONTINUE card on the library, ▶ CONTINUE on a series); without one it is the
first stop in the scope, or the top-left one on the page.

**Scrolling** is `reveal()` in `layer.ts`: `scrollIntoView({ block: 'nearest',
inline: 'nearest', behavior: 'instant' })` when the thing is off screen and in
no fixed box (instant, never smooth; in a uniform grid that moves a whole row),
and then a
`scrollBy` for whatever a pinned bar still covers. `nearest` counts a thing
under a sticky or fixed bar as shown, so `uncovered()` finds the bars drawn
over the thing's own top and bottom edges (stacked: the library's focus line
under its KIND band, under the top bar) and the difference is made up. It
moves the thing's own vertical scrollers first, innermost out, each measured
against its own clip as well as the bars, and only then the page: the series
screen's columns scroll themselves, so moving the page alone would do nothing
and leave a row under the bar or the list's sticky head after ↑. That holds
with a top band up too (incognito's, RESCAN's note, the stalled band): the
screen's height subtracts the bands' measured height (`--bands-h`, set by the
root layout) beside reveal's `--banner-h`, so a walk down the list moves the
list and not the page; without it, from the list's sixth ↓ on, a 48px band's
height of page scrolled away under the walk. A
`position: fixed` box ends the walk, because nothing outside it moves what is
in it: a sheet drawn inside a column leaves the column alone. Inside one
`scrollIntoView` does not run either, since it scrolls every ancestor, the
fixed box too, overflow hidden or not: the text reader's CONTENTS opened by a
key moved the reader's root 113 px under the rising sheet, and on a TV, where
the sheet comes from the right, 791 px sideways. The box's own scrollers are
measured against their own clip there, not one cut to the screen, because the
box's entrance brings it on screen: a sheet still under the screen's foot has
a clip the screen cuts to nothing, and a row below the list's view stayed out
of it. So a fixed box gets no `inline` half: the only horizontal rows inside
one are the readers' bars of cells (`.cells`), and both fit a TV's 960 px in
English and in Portuguese. A bar is looked
for at the middle of the thing's width, so one covering only its right part
(SELECT's bulk bar on a TV) does not count. A scrim or a sheet, half the
screen or taller, is not a bar. The TV's focus line and pinned rows are
[`TV.md`](TV.md)'s.

**A held arrow** repeats at the remote's rate and the layer does nothing
special: every keydown is one move. (The vertical strip's own held arrow is the
reader's, not the layer's: its repeats scroll steadily instead of stacking
steps, [`READER.md`](READER.md), "Scrolling on a PC".)

**Nothing that way.** On the page, an arrow with no stop in its direction
still scrolls, so prose (HELP, a series' ABOUT) can be read past the last
stop. A desktop keyboard leaves it to the browser. **A TV's ↑ and ↓ are
scrolled by the layer** (`stepScroll`): the browser's own step (Chromium's
40 px line step) on the nearest ancestor that scrolls vertically **and can
still move that way**, else the page, but instant, and only once the key has
been through every listener with none taking it (the player and the readers
read some arrows themselves). ← and → stay the browser's: a reader's sideways
scroller snaps a whole page for one step. The layer scrolls ↑ and ↓ itself
because the browser's keyboard scroll is animated, and BACK's instant
`scrollTo(0)` does not stop an animation already running: BACK pressed just
after a ↓ past the library's last row would land 2 to 47 px under the top,
still moving. Inside a sheet the key is swallowed: the scope keeps its keys.

**A scroller at its end is passed over**, as Chromium's own arrow scroll
chains to the next scroller out and finally to the page; otherwise ↓ in a
list at its end inside a longer page would do nothing. An ancestor counts
only with `overflow-y: auto` or `scroll` (a key never scrolls `hidden`), and
only if it can move in the key's direction: `canScroll` in `geometry.ts`,
`scrollTop > 1` for ↑ and `scrollTop + clientHeight < scrollHeight - 1` for
↓. The pixel (`SCROLL_SLACK`) is rounding, not content: `scrollHeight` and
`clientHeight` are integers each rounded from a fractional layout and
`scrollTop` is not, so a scroller at its very end can read up to a pixel
short of it. The page at its own end scrolls nowhere, and that is no error.
More than that pixel is content, and a key spends a press on it: the TV's
chapter list once stood 2px past its column (its hairline border left out of
the rail's height), so the first ↓ at a short list's end scrolled 2px and
showed nothing (`tests/tv-series-sections.e2e.ts`, "a short chapter list does
not overflow its column").

**A page a screen has locked** (`overflow: hidden` or `clip` on the root, or
on `body`, which CSS hands the viewport when the root is `visible`) scrolls
nothing either, as Chromium's own arrow stops there (`overflow: hidden`, and
a clipped viewport too, is still a scroller a script can move, so the layer
has to check). The image reader locks the page while its lookup panel or
page menu is open, and so does every open `Sheet.svelte` and every overlay
that draws its own scrim, all through `lockPage()`
(`src/lib/scroll-lock.ts`, counted, so a cover closing never unlocks the
page under one still open).

The rule reaches every vertical scroller on a screen a TV opens
(`rg -l "overflow(-y)?:\s*(auto|scroll)" src/routes src/lib/components`): the
series screen's panel and list columns, a Work's panel and list, MOVE's
lists, `/links`' candidates and siblings, the layout's own scrollers, the
readers' READING and text sheets and their views, the lookup panel and the
page menu. A `Sheet.svelte` panel is one too, but a sheet is a scope, so its
arrows are swallowed before they get here.

## h j k l

A keyboard's **h j k l** are **← ↓ ↑ →**: the same decision from the same
place, the same mark, the same scopes and sections, the first one on a
screen putting focus on its start as the first arrow does. They are for a
keyboard on a computer (and a keyboard plugged into a TV); a remote has no
letters. The letter is read from `e.key` (`letterDirection` in `keys.ts`),
never from `e.code`, so on a Dvorak or AZERTY layout it is the key labelled
h that goes left. `directionOf` stays arrows only: the layer must know a
letter from an arrow, because a letter has rules of its own:

- **Lower case only.** Shift+H, and H with Caps Lock on, are `H`, which the
  layer does not read; a screen may give them a meaning of their own. Alt,
  Ctrl and Meta leave every key to the browser as they always did
  (`browserOwns`): Ctrl+L is the address bar, Ctrl+H the history, Ctrl+K the
  search.
- **A text entry types every letter** (`entryKeepsLetters`, read off the
  element by `keepsLetter` in `dom.ts`): a textarea, a contenteditable, a
  `<select>` (its type-ahead), and an `<input>` of any type that takes text,
  a type the list does not know included. Not `keepsArrow`'s rule: a
  single-line field lets ↑ ↓ leave, but a `j` typed into the search box is a
  `j`. A box to tick, a radio, a range, a button (`button`, `submit`,
  `reset`, `image`), a colour or a file picker types nothing, so a letter
  there moves on (the browse filter's radios, a source's settings
  checkboxes). An IME's composition never reaches the layer
  (`e.isComposing`).
- **A screen keeps the letters it reads itself** by saying so:
  `data-focus-keeps="h n l"` (space-separated, any case) on an element
  around the key's target or the focused thing. With nothing focused the
  target is the page, outside every screen's root, so then any
  `data-focus-keeps` on the page counts. Two screens say it:

  | Screen       | Keeps                         | When                                                                                                                                                              |
  | ------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Image reader | H (keep the page)             | Not at the end, and with no lookup, page menu, highlight sheet, spread question or sheet up                                                                       |
  | Text reader  | H, N, L (keep, note, look up) | While a selection is up and nothing else has the keys (lookup, quote, image, sheet, CONTENTS); H N only where a span can be kept, L only where a pack looks it up |

  A reader's root is `data-focus-off` except on a TV with the chrome (or the
  image reader's page menu or highlight sheet) up, and at the end page. On a
  computer the layer still runs when nothing has focus, because the key's
  target is then the page itself, outside the opted-out root; it finds no
  stop outside that root, so a letter moves nothing, and any
  `data-focus-keeps` on the page counts besides (`keepsLetter` in `dom.ts`).
  The attribute is what keeps a keyboard's h on a TV's chrome the reader's H
  (`tests/tv-highlights-manga.e2e.ts`).

- **A thing that keeps the arrow keeps the letter**, and does nothing with
  it: h and l on a slider or a `data-focus-adjust` row are left alone, never
  turned into a value change (a synthetic arrow would move no native range
  and no caret), and j k on a horizontal slider leave it, as ↓ ↑ do.
- **The screens that read the arrows themselves gain no letters**: the
  layer leaves their arrows, so it leaves the letters there too, and the
  screen ignores them. They are the series' scrub rail (`EntryList.svelte`,
  `role="slider"` under `data-focus-off`), the reorder grids
  (`BookGrid.svelte`, `work/[id]/Run.svelte`, `data-focus-off` while
  reordering), the readers' page scrubbers (`Chrome.svelte`,
  `TextChrome.svelte`), the dim sliders (`TextSheet.svelte`,
  `ReadingSheet.svelte`), `RatingSlider.svelte`, the TV's FILTER panel ← →
  (`FilterPanel.svelte`), and the player's LOOK page (`lookKeys` in
  `VideoPlayer.svelte`).
- **No other screen reads h, j, k or l.** The player's own keys are F I O M
  C S N and ?, with no h j k l, and on a computer the player is
  `data-focus-off` throughout. The image reader's + = - 0, the library's `/`
  while selecting and Delete in an open quote are not letters the layer
  maps. (`rg -n "e\.key|event\.key" src` lists them.)
- **Nothing that way, a letter scrolls nothing outside a section.** An
  untaken ↓ on a computer is the browser's own scroll; an untaken `j` is not
  a key the browser scrolls on, and the layer leaves it so. On a TV an
  untaken ↑ ↓ past a screen's last stop is scrolled by the layer
  (`stepWhenUntaken`), but j and k are not: a reader's chrome guards only
  the arrows against that step, and a j would scroll a strip under its
  chrome. Inside a section (the series' columns on a TV) j and k step and
  scroll exactly as ↓ ↑ do.

The player's KEYS sheet has no h j k l row: on a computer the player is
`data-focus-off`, its ← → seek and its ↑ ↓ set the volume, and nothing in it
moves focus by the arrows.

## Sections

On a TV a screen of two columns is two **sections**: the mark goes where the
arrows send it, and the arrows do not walk out of a column at its edge. Put
`data-focus-section` on the column (`src/routes/series/[id]/+page.svelte` is
the one user, its `.panel-col` and `.list-col`).

The series screen wears the mark **only while both columns are drawn**
(`twoColumns`: not in SELECT, not while reordering, not on a book's page grid).
A lone column has nothing to be kept apart from, and as a section it would
strand SELECT's bulk bar, so those screens take the ordinary rule.

Why it exists: an arrow goes to the nearest thing that way over the whole
screen, so without sections ↓ at the left column's last row goes into the
chapter list, and the rest of the column can only be reached by a candidate
landing in it. Rows that are not stops, labels and prose, never get a turn,
and part of the details column could never be seen.

**What it does**, on a TV and only there (`sectionOf`; a section on a phone or
a tablet stack is not a column, and a desktop's browser scrolls for itself):

- **↑ and ↓ stay in the section** (`stepInSection`, pure, in `geometry.ts`,
  and `tests/focus-geometry.spec.ts` pins it). The nearest stop of its own,
  unless the way there would carry more than the section shows past the screen
  unseen (prose between two stops, taller than the column): then a step instead,
  so it can all be read. With no stop that way, a step of the section's scroller
  (`stepScroll`, the layer's 40 px) while it can still move. The focused thing
  keeps the mark while the column moves under it, so it may be out of sight for
  a press or two.
- **At the section's real end**, ↑ or ↓ does nothing, the page behind included.
  "Real end" is `canScroll` on the nearest ancestor up to and including the
  section's own element (`scrollerFrom`), so a stop inside an inner scroller
  scrolls that first. The one exception is ↑ or ↓ with a stop **outside any
  section** that way, and another section is never it. ↑ looks from the
  section's top edge, for the series screen's bar above the columns; it is not
  looked for from the stop, because a stop the column scrolled away below the
  screen would count what is pinned at the bottom as above it. ↓ looks from the
  focused stop's bottom, held inside the section's box (a stop scrolled away
  above the screen starts from the section's top, so the bar above is not below
  it).
- **A stop pinned over a section's bottom edge is below every stop it
  covers.** `position: fixed` puts it over the edge, so measured from the edge
  it would be nothing's next: that is `SaveBand` on the series screen, a failed
  save's PUT BACK and RETRY, drawn on every screen and so while both columns
  are. ↓ reaches it from the section's last stop once the section's own stops
  and its scroll are spent, whether that stop ends above the band (at 960×540
  a list of six rows or fewer; touching counts) or under it: a list of seven
  rows, whose last row the band covers in part, a long list whose last row it
  covers whole, and `SHELVES`, the details column's last stop when the column
  is long. "Pinned over the edge" is `pinnedBelow`: the stop reaches down to
  the section's bottom edge and starts below its top. It is measured from the
  focused stop's bottom, so the one in line with the column comes first, as
  anything below does; the band's buttons sit right of the details column
  and are still taken. ↓ only: ↑ never takes it, and a bar over a stop's top
  half, which ends above the edge, or a rail the section's whole height,
  which starts at its top, is not below. **↑ from it goes back to the row ↓
  left** (`outsideRows`, keyed by the band's stop, carried along the band's
  own cells by ← →), because the geometry cannot find that row: a row the band
  covers is not above the band. A row that can no longer take focus is refused
  and the ordinary rule used. The way back lasts while the pad stays on the
  bands' stops: once focus lands anywhere else, ↑ from a stop reached again
  another way (Tab, a tap, a script's `focus()`) takes the ordinary rule, since
  the row ↓ left may have scrolled far off by then. The next ↓ out of a section
  writes it again. Between two bands it holds: ↓ from the upper to the lower,
  ↑ back to the upper, and ↑ again gives the row. **When the band goes from
  under the pad** (PUT BACK, or a RETRY that stores), the pad goes back on the
  row ↓ left, with the mark and no further press, rather than falling to the
  page with none: the layer watches the stop ↓ reached while the pad is on it
  (and the cells the pad then walks to along the bands), and on its removal, a
  frame later, takes the row if focus is still on nothing and no sheet is open.
  That holds for the upper of two bands too: the pad goes to the row, not to the
  band that stays. A RETRY that fails again keeps its band and its element, and
  the pad stays on RETRY. `reveal` takes a bar for a top or a bottom one by the
  half of the scroller's clip it sits in, so the band covering a row whole is
  never read as a bar over its top. SELECT's bulk bar (`.bulk`) is the same
  shape and is reached the other way: in SELECT the list is the only column,
  wears no mark, and the ordinary rule reaches the bar.
- **← and → cross**, to the nearest thing the other side, by the ordinary rule.
- **Coming back lands on the row left.** Leaving a section by ← or → notes
  the row left, for that section only (`sectionRows`). A later crossing into it
  goes there instead of the nearest. It holds the element itself, and a row
  that can no longer take focus is refused and the nearest used: the row is
  gone (the list redrew), a fold it was in closed, or the page reloaded. A
  sheet opened and closed does not end it; each crossing writes its row anew.

**What beats it.** A scope first: a sheet is not a section's, even one drawn
inside the column (the WORK row's), because the scope owns the keys whatever
the sheet sits inside. Then `data-focus-up` / `-down`, `data-focus-skip`,
`data-focus-off` and a hidden copy are as they are everywhere else: a named
target goes first, and what is not a stop is no candidate (the panel draws
`fold-only` and `screen-only` copies, and the `display: none` one has no
box).

## Scopes

A **scope** owns the keys while it is open. `Sheet.svelte` is a scope
(`use:focusScope`): arrows and Tab stay inside it, its first row takes focus
when it opens, and focus goes back to whatever opened it when it closes. The
screen under the scrim takes no keys: a press that would act there moves focus
into the sheet instead. Nor does it scroll: the sheet locks the page while it is
open (`lockPage()`, `src/lib/scroll-lock.ts`), so neither a drag on the scrim
nor a sheet scrolled to its end moves the library behind MORE, and the sheet's
own scroll is `overscroll-behavior: contain`.

The overlays that draw their own scrim rather than use `Sheet.svelte` take the
same lock: FILTER and BROWSE's filter, the SORT menu, NEW SHELF, the update
modal, the highlights page's EXPORT and its open highlight off the desktop
(where it fills the screen), and the image reader's READING and highlight
sheets and the text reader's quote sheet. Each scroller among them contains
its own overscroll. Four rules come with it:

- **A dropdown scrolls itself.** FILTER's panel and the SORT list hang under
  their cell; with the page locked they cannot reach their last rows by
  scrolling it, so each is capped at `70dvh` and scrolls inside, as BROWSE's
  filter does. Opening one low on a page still brings it into view, since a
  locked page is a scroller a script can move.
- **A cover a media query can hide holds the page only while it is drawn.**
  The desktop's top-bar FILTER is hidden with its cell below 1024px, open or
  not, and a plain lock would leave the page locked under nothing. The filter
  panels take `lockPageWhileShown(el)`, which lets go while the box is gone
  and takes the lock again when it comes back.
- **The lock keeps a scrollbar's gutter only where a scrollbar took space.**
  `scrollbar-gutter: stable` holds a desktop scrollbar's room while the page is
  locked, so nothing shifts sideways. On a page with no scrollbar taking space
  (a short page, an overlay scrollbar, a TV) it would add room that isn't
  there, and the page and its sheets would move 10px left under every cover
  (the TV's sheets ending at 950 of 960, the desktop's FILTER at 1430 of
  1440). So `lockPage()` asks `innerWidth > clientWidth` first.
- **The text reader's CONTENTS and the player's sheets take no lock.** Each of
  those screens scrolls its own element (the text reader's `.page`, the
  player's rows) over a document that doesn't move, so locking the root would
  change nothing; they only contain their overscroll. The quote sheet takes the
  lock all the same, as every sheet drawn only while open does, though in the
  text reader it holds a page that was still already.

A scope is a stack, so a sheet opened from a sheet restores to the lower one.

**A scope's start.** A scope opens on its `data-focus-start`, or its first stop.
A panel that hosts another screen's list, and so cannot put the attribute in
that list's markup, names it instead: `use:focusScope={{ start: [selectors] }}`,
tried in order, the first that finds a stop winning, before the markup's own
start. The text reader's CONTENTS is that: it hosts the series' own
`EntryList` and starts on the row being read (`#entry-<id> .entry-btn`), then
any row, never the list's `#` tool above them. BACK closes it, and focus goes
back to the CONTENTS cell, which the panel never removed.

**A scope closes when its sheet starts to leave, not when it is gone.** A
sheet with `out:leave` ([`MOTION.md`](MOTION.md)) stays in the page for its
180 ms exit, and Svelte makes it `inert` the moment the exit starts, so
`focusScope` watches the attribute. Inert, the sheet stops being a scope at
once: a ↓ pressed in those 180 ms reaches the screen, not a sheet that takes
nothing. Focus then goes back to the opener **only if it was lost** (on the
body, or inside the leaving sheet), never over a place the screen has already
chosen: the text reader puts the pad on its scrubber when READING closes, and
the READING cell that opened it can still be there, since a footer brought back
before its own exit ended is the same element. A sheet opened again before it
was gone loses `inert` and becomes the scope again, and its opener is the one
that opened it this time: the library's MORE, pressed while SERVERS (opened
from the server cell) is still leaving, gives focus back to MORE's cell when
it closes, not the server cell. `tv-text-reader.e2e.ts` checks the first two;
`tv-servers.e2e.ts` the opener, in one task so the exit cannot end first.

**A stop that leaves an open scope with focus on it is not the layer's.**
The browser drops focus to the body, the layer leaves it there, and the next
arrow lands on the scope's start. Chromium (a TV's WebView too) sends
`focusout` as a focused node is removed, and Firefox sends none (measured on
Chromium 153 and Firefox 155), so a sheet that redraws its rows under the
focus catches it itself: the player's settings panel puts focus on its
`data-focus-start` a frame after a `focusout` to nothing, when a stream
fails over and when the connection goes and the AUDIO row drops the focused
cell (`tests/tv-player.e2e.ts`).

**Opting out.** A screen that already reads the arrows puts `data-focus-off` on
its root and keeps every one of them:

- `ImageReader.svelte` (pages, scrolling a strip) and its panels, **while its
  chrome is hidden**, and everywhere off a TV, whatever the chrome. On a TV
  with the chrome up the pad walks the chrome's cells instead: the page
  scrubber is the screen's start, ↓ reaches the chapter cells and READING,
  and the reader's own turn keys stand down. Its **end page** lifts the
  opt-out everywhere, because there is no page left to turn;
- `TextReader.svelte` the same way: opted out while its chrome is hidden, and
  off a TV always. At its end it lifts the opt-out everywhere, as the image
  reader does: the last volume's end page and the END · LAST AVAILABLE
  screen of a novel downloaded so far both take the pad, their ruled cells
  marked inside;
- `VideoPlayer.svelte` (seek and volume) **while its bar is hidden**, on a TV
  only, except while SKIP or the next-episode card is up, which take the pad
  for themselves. With the bar shown the pad moves among its cells and the
  seek bar, and the player's own arrows are the player's again once BACK
  hides it;
- `EntryList.svelte`'s scrub rail and `BookGrid.svelte` while reordering, which
  use the arrows themselves.

The readers keep every arrow while their chrome is hidden, and off a TV
always, because that is what turns pages and scrolls a strip.

A sheet inside an opted-out screen is left alone too, unless it forces the
scope in (`use:focusScope={{ force: true }}`, the reader's page menu). A sheet
inside a reader whose chrome is up is a plain scope, the way it is on a tablet
(the reader's READING, the text reader's).

**Opened from a computer's keyboard, such a sheet still takes focus.** It is
not a scope (the screen reads its own keys; only Tab is held, below), but when the
last input was a key and the device is not a TV, `focusScope` hands it focus
one frame after it opens, and back to what opened it as it leaves, if focus
was lost in the sheet or on the page (`handOff` in `layer.ts`). Without it the
player's PLAYBACK and KEYS sheets and a reader's READING opened by Enter left
focus on the bar, Tab walked the whole bar before reaching them, and closing
one dropped focus to the page. A pointer's sheet, and a TV's, are as they
were. Where the focus goes follows the sheet, as a scope's start does:

- **A sheet that has already placed focus keeps it.** The clip's NOTE sheet
  in the player focuses its field as it mounts, so Enter on NOTE leaves the
  field focused and the words typed land in it; the hand-off moves nothing,
  and the field's save on leaving does not fire for nothing.
- **Otherwise its declared start wins**: the `start` selectors it gave
  `focusScope`, then its `data-focus-start`, then its first control. So a
  reader's READING opens on the mode or layout in use, the text reader's
  CONTENTS on the chapter being read, the player's PLAYBACK on the quality in
  use (its first when none is) and KEYS on its first row, rather than each
  one's ✕.
- **And it is shown**, as a scope's start is (`take`, then `reveal`). The
  text reader's CONTENTS scrolls itself, as it mounts, to the series' current
  chapter (the unread one opened last), and the chapter in the reader is
  another one whenever an earlier one is reopened: focus landed on that row
  out of the list's view. The list scrolls only itself as it mounts, and the
  reveal moves only the sheet's own scroller, so nothing under the sheet moves
  while it rises.

**Enter on a reader's control is the control's.** The readers read Enter
themselves (a TV's OK brings the chrome), and on a computer the layer does
not run under their root to take it first, so the readers leave Enter to a
focused link, button or control (`takesEnter` in `dom.ts`); without that,
Enter on a chrome cell reached by Tab did nothing.

**A forced scope.** A dialog opened over a screen that reads its own keys can
say `use:focusScope={{ force: true }}`: the reader's page menu is that. Force
lets the dialog take the keys; it does not make its rows stops while they sit
inside the screen's `data-focus-off` (`isVisible` refuses anything under it),
so the screen lifts its opt-out while the dialog is open, as the image reader
does, and the pad reaches it even though the page behind keeps every arrow.

**Within it.** Three attributes keep a screen's own controls out of the pad's way
without hiding them from Tab:

- `data-focus-skip` on a subtree: not an arrow stop. A tile's rating and FAV
  buttons are skipped: a tile is its cover, its options are a held OK, and
  three stops per cell would make a six-wide grid unwalkable. Tab still
  reaches them;
- `data-focus-mark="in"` on a focusable cell of a ruled block: the mark is drawn
  inside it (see below);
- `data-focus-up` (and `-down`, `-left`, `-right`) on a control, with a
  selector: that arrow goes there instead of to the nearest thing. It is for
  the case the geometry cannot choose: the player's seek bar sends ↑ back to
  PLAY NOW, where the card's two buttons above it are equally near.

**Text entries.** ←/→ keep the caret in a single-line input; ↑/↓ leave it. A
textarea or a contenteditable keeps all four. A `<select>` keeps ←/→ to change
its value in place (a remote has no other key for it) and lets ↑/↓ leave, or it
would trap the pad. No screen draws a `<select>` (the library's SORT is a
`ChoiceMenu`, whose open list is a focus scope); the rule is there for one
that does.

**A slider is a slider without being told.** An element with `role="slider"`,
or a native `<input type="range">`, keeps the two arrows along its axis for
its own value and lets the other two leave: ← → on a horizontal one (the
default), ↑ ↓ on one that says `aria-orientation="vertical"`. A remote has no
other keys for a value and no other way out of a row, so a new slider needs
no attribute and cannot forget one. A key it keeps is not touched by the
layer: it reaches the slider's own handler, or the browser's step for a
native range. A native range that kept all four would trap the pad, as in
the player's DIM on a TV.

**Anything else that adjusts a value** says so with `data-focus-adjust` and
keeps ←/→ only, so ↑/↓ still leave it: the series screen's rating row, a
`role="group"` of half-bar buttons, moves by half a bar, saved as it
changes. On a slider the attribute means the same ← → and wins over its
axis. The reader's page scrubber and its dim slider, the text reader's two,
and the player's seek bar carry it, saying what their role already does.

**The nearest decides.** The layer looks from the focused element outward and
the first slider, range or `[data-focus-adjust]` it meets rules: a slider
inside an adjusting row is its own slider, and a button inside one is the
row's (`arrowKept` in `keys.ts`, read off the DOM by `keepsArrow` in
`dom.ts`).

**The way out** is `data-focus-adjust="none"`: a slider that must not adjust
under the pad (its value moved some other way, or a screen that wants the
pad to walk past it) lets all four arrows go to the layer. A slider that
reads every arrow itself (the series' scrub rail) opts out with
`data-focus-off`.

**On every device.** The rule is the layer's, and the layer runs on a
keyboard too, where a slider that lost its arrows to the focus layer would be
a broken slider. Off a TV, every slider
(`rg -n 'role="slider"|type="range"' src/routes`) sits inside a
`[data-focus-off]` screen (the readers' chrome and sheets, the whole player)
or opts out itself (the series' scrub rail), and the layer never reads those
keys, with one exception: the readers lift the opt-out at their end page,
where the chrome can still be up (a pointer at the edge brings it). There a
keyboard's ← → on the page scrubber, or on READING's dim, reach the slider's
own handler, which steps the page or the dim; ↑ ↓ leave.
`tests/focus.e2e.ts` (the desktop project) puts the mark on the page
scrubber at the end page and wants a page step with the mark still on it.
On a TV the player's DIM range keeps ← → and lets ↑ ↓ leave, pinned by
`tests/tv-player.e2e.ts`.

## The remote's other three keys

A D-pad and OK get the pad around the app; a remote's other keys are the ones
that open things and get out. All three live in `layer.ts`, with the pure part
of them in `keys.ts`, and `tests/tv-keys.e2e.ts` walks them.

- **OK held** is Enter kept down past **450 ms**, the same hold the pointer's
  long press has (`src/lib/actions/longpress.ts`, `HOLD_MS`). It dispatches
  `contextmenu` on the focused thing, the very event every long-press sheet
  already listens for, so a remote and a finger open the same sheet through
  one path: `CoverTile`, `BookTile`, `use:longpress` (the chapter, episode and
  page rows, history), `PageMenu`. A thing with no handler for it is simply
  pressed, so a held OK on a plain button is not a dead press. The release
  after a hold presses nothing, and `e.repeat` neither opens twice nor clicks:
  a short press is the click a keyboard's Enter would have made, made on the
  release (`keys.ts`, `OkPress`).
- **The continue row** (`ContinueRow.svelte`) answers a held OK, on the band
  and on ▶, with the options sheet a grid tile opens.
- **MENU** (`ContextMenu`) is the same event at once, where the remote has the
  key. A computer's keyboard without a Menu key has **Shift+F10**, the
  platform's own: Chromium fires a native `contextmenu` on the focused thing
  for it, so it opens the same sheet with nothing in the layer (measured on a
  library tile: one `contextmenu` event, the options sheet open with focus
  in it). It is not in `isOptionsKey`, which stays the remote's key.
- **BACK** is Escape, `BrowserBack` or `GoBack`, and it climbs the screen
  before it leaves:

  1. **A screen's own step first.** A screen that has something to close but is
     not a focus scope (the player's bar and panel, the reader's chrome and
     its page menu, a history row's REMOVE, the series screen's SELECT) says
     so with `registerBack(step)`, the innermost first. The step returns true
     when it took the key. Steps run before an open sheet is closed, so a step
     for a state a sheet can open over (SELECT) returns false while a dialog
     is shown, or BACK on the sheet would end the state beneath it. A step
     whose state took the stop the pad was on puts the pad back with
     `placeFocus(el)` (focus, then `reveal`, as an arrow would).
  2. **An open sheet.** A scope closes itself on Escape, so the layer sends it
     one (`sendEscape`, and a guard keeps it from coming back round).
  3. **A dialog that is not a scope** (a lightbox, the new-shelf sheet) gets
     the same Escape, because it is the page's own to close and not the
     climb's to take from it.
  4. **Climb.** From inside a `[data-back-climb="<selector>"]` container, to the
     first stop that selector names: the library's grid climbs to the KIND
     band's chosen cell. Only to a place out of full view: where that is
     already shown, BACK goes on to the screen's `[data-focus-start]`, or its
     top-left stop, and the page goes to the very top first (`scrollTo(0)`,
     header and all), then `reveal()`s the start. BACK never moves the mark
     downward. A start in a bar that stays on screen (`TopBar`, a box with
     `position: sticky` or `fixed`) is in view from anywhere on the page, so it
     counts as the top only when the page itself is scrolled to the top
     (`inPinnedBar`; a screen that scrolls a box of its own, not the page, is
     judged by full view alone). The top allows `SCROLL_SLACK`'s pixel, as ↑'s
     own test for it does (`canScroll`): `reveal()` scrolls by fractional rect
     deltas, and Chromium reads a scroll to 0.5 back as 1, so a page a pixel
     down is at its top for BACK as it is for ↑. ↑ reaches such a start
     without moving the page (MOVE's ← from its comparison's MOVE bar), so the
     pad can already be on it with the page scrolled: BACK then takes the page
     to its top (`scrollTo(0)`, no focus move) and keeps the press, and the
     next BACK is the app's. That one `scrollTo(0)` is the only script that
     scrolls after BACK (checked by logging every `scrollTo`, `scrollBy`,
     `scrollIntoView` and `scrollTop` write with its stack for 6 s after BACK
     from deep in the grid). What could still move the library off the top is
     the browser's own animated scroll from a ↓ with nothing below (see "Nothing
     that way"): an instant `scrollTo` does not stop it, so its remaining
     distance is applied from the top. On a TV the layer scrolls for that key
     itself, and `tv-library-top.e2e.ts` samples `scrollY` every frame for 2 s
     after BACK and holds it still. The climb is **on a TV only** (the `TV`
     query), and never inside a `[data-focus-off]` screen: on a keyboard, Escape
     belongs to whatever listens for it (a tile's rating picker, the lookup
     panel), and a climb that took it would leave those open. `focus.e2e.ts`
     pins that a keyboard's Escape leaves focus where it was.
  5. **Nothing.** `window.tsundokuBack()` returns false and the app leaves or
     goes back natively (the contract in [`TV.md`](TV.md)). Escape is then
     left to the browser, because it is also the way out of a filter panel, a
     lightbox or a typed field; `BrowserBack`/`GoBack` take the history step
     themselves.

  A text entry keeps Escape (the go-to row's own cancel).

## The mark

One treatment: a **4 px frame in text ink** (`--text-1`) held off the thing
by **3 px of page** (`--surface-page`). Never the accent (which means
"yours") and never magenta. Both palettes get it because it reads only theme
tokens.

`--focus-ring` and `--focus-ring-in` are in `src/lib/styles/spacing.css`, and
`src/lib/styles/focus.css` applies them to `:focus-visible`, so a mouse or a
finger never sees a mark, and a desktop keyboard sees exactly what a TV does.

- **Outside** a thing that stands alone: a cover, a button, a chip, a field.
- **Inside** a cell of a ruled block, so the frame never crosses the hairline: a
  band cell, a bar cell, a list row. Those say so with `data-focus-mark="in"`.
- **On a cover tile**, the mark frames the cover, not the tile's title and
  rating bar: `CoverTile` and `BookTile` move it to the `.cover` child, and
  BROWSE's `ResultTile` draws it there too: its own three hairlines outweigh
  the global ring, so without that a focused tile would have none, and in a
  grid with a 1 px gap an outer ring on the tile would be painted under its
  neighbours. The cover's ring ends 7 px out, inside the tile's 10 px
  padding. Under FILTER's scrim the focused tile is lifted over it.
- On a selected cover the mark replaces the accent select ring while focused;
  the two rings would sit on the same pixels.

It jumps and never animates or grows: there is no transition on it.

## Going back

Before a screen is left, `saveFocus` stores the focused thing's
`data-focus-id` under the URL the screen belongs to: the URL it was _left_
from, which on a popstate is not `location` any more. Coming back (`popstate`,
the system's back or a `use:backLink` ←) puts focus back on it. It waits for the
element (the library's grid arrives a page at a time, and a catalog's way back
may ask a slow source again) for up to 60 s, the engine's own limit on a list,
and once it is there holds it for 180 frames while the page can redraw the
tiles; the reader's first key, tap, wheel or finger
scroll ends it (each held frame scrolls the tile into view, so a wheel left
running would be pulled back).

**On the screen, only a reader's own input ends the hold**, so focus a script
puts somewhere else during it is taken back by the next frame: a test that
focuses a stop right after a way back presses a key first, as a remote would
(`tests/tv-library-top.e2e.ts`, the forgetting case, whose OK on REVIEW →
landed on the held CONTINUE card in up to 10 runs of 15 before it did).

**One restore at a time.** Leaving the screen or a newer trip back (another
`restoreFocus`) ends the one still running. Leaving is told by `saveFocus`, run
on every navigation: a step through history (a popstate), or a navigation to
another path. The TV's BACK arrives as `tsundokuBack()` and the browser's own
back as a popstate, neither of them a key the restore listens for, so without
this a restore still waiting for its tile (a list whose answer has moved on, a
slow source) outlived them for up to its minute and took focus on the next
screen wherever the same id stood there: the catalog's `result-<id>` is the
same on POPULAR, LATEST and a search, and it fought that screen's own restore
frame by frame.

A navigation that keeps the path keeps the screen, and the restore goes on
across it: the catalog's next page, which the scroll-on asks for by a `goto`
with `replaceState` and no press, may be the very page the tile waits for (a
list whose fresh answer moved it on by a page). Everything else that navigates
on the same path starts with a key or a pointer (a tab, FILTER, a band's ✕, the
stalled band's ← BACK, a search typed), and those end the restore by
themselves. A whole load ends it with the document.

**Only after a keyboard.** Focus is saved only when the last input before
leaving was a key (a remote, a desktop keyboard). A tablet's tap also focuses
the tile it pressed, and putting that back on a swipe back would scroll the page
against [`NAVIGATION.md`](NAVIGATION.md)'s own restore; leaving by touch forgets
any older id for that URL instead. Leaving by a key from something with no
`data-focus-id` (a link with none, a hidden copy, the body) forgets it too:
the back would otherwise put focus on what an earlier visit left from, not on
what the reader left from now (the catalog's tile, after its FILTER panel).

The ids the app sets:

| Screen  | ids                                                                                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library | `series-<id>` (the tile), `work-<id>` (a Work's tile), `continue-<id>` and `cont-<id>` (the resume cell and its link), `shelf-<key>`, `kind-<kind>` and `kind-shelf` (the KIND band), `library-more`, `library-server` (the TV app's server cell) |
| Series  | `series-back`, `series-continue` (the bar's ▶ and the panel's), `entry-<id>`, `book-<id>`                                                                                                                                                         |
| BROWSE  | `result-<mangaId>` (a catalog tile: back from its preview puts the mark on it again), `catalog-popular`, `catalog-latest`, `catalog-filter` (BACK from FILTER's panel)                                                                            |
| Sheets  | none: the opener is remembered in memory, not by id                                                                                                                                                                                               |

## Screen by screen

Every action on the library and series screens is a `<button>` or an `<a>`;
what the layer adds is where the pad lands and how the mark is drawn.

- **Library.** Tiles, the rating and FAV buttons, the CONTINUE cells, the
  KIND band, MORE and the bar's cells are all real buttons and links. Focus
  ids as above, the start on the first CONTINUE cell, inside marks on the
  band and the bar, and `data-focus-skip` on a tile's rating and FAV so ↓
  does not stop twice in every cell.
- **Series.** The bar's ←, ▶ and selection/reorder cells and the panel's CTA
  are links and buttons. Marks inside the bar's cells, the start and id on
  ▶ CONTINUE (in the bar and the panel; the one on screen wins), ids on
  chapter and book rows, and `data-focus-off` on the reorder grid and the
  scrub rail, which use the arrows themselves.
- **Sheets.** `Sheet.svelte` is a scope; MORE's rows and its ✕ are marked
  inside. Rows in the other sheets are buttons, links, chips or a rating
  slider; the scope makes them reachable and trapped.
- **Readers and player.** Opted out (above), so their arrows are untouched
  while their chrome is hidden. Where the layer does run in a reader, its
  root says which letters are its own with `data-focus-keeps` (the image
  reader's H, the text reader's H N L with a selection: "h j k l").

## Keyboard only, on a computer

Measured by walking every screen with the keyboard alone, at the desktop's
1440 × 900 (no click, hover or pointer), on 2026-12-11:

- **What works.** The library (Tab order: the sidebar, Search, FILTER,
  SELECT, the banner's link and ✕, CONTINUE, SORT, the KIND band, the tiles
  with their rating and FAV, which are Tab stops, not arrow stops); SORT
  (Enter opens, the arrows walk, Enter picks, focus comes back to SORT); the
  library's FILTER (its choices and ✕ by Tab and Enter, focus kept on a
  choice); a KIND or a shelf chosen by Enter keeps focus on it; a tile's
  options by MENU or Shift+F10, focus back on the tile when the sheet
  closes; SELECT, ticking tiles by Enter, and its ✕; search's box, results
  and SELECT; a series' bar, panel, MORE ↓ (it becomes LESS ↑ and keeps
  focus), its tags (under MORE), its chapter rows and page cells; a
  reader's controls (Escape brings them, then Tab walks them, Enter presses
  them, and their sheets take focus and give it back); SETTINGS'
  groups by Tab; browse's tiles and its FILTER link. Nothing in the app shows
  a control only on hover (`:hover` is a colour, but the player's volume
  slider, which ↑ ↓ and M set from the keyboard anyway); nothing is
  drag-only (the import page's drop zone has CHOOSE A FILE beside it, and the
  reorder grids take the arrows).
- **Where focus falls to the page.** SELECT and its ✕ (library, search,
  browse), the SERIES TO LINK banner's ✕, a chapter row's MARK READ THROUGH
  (its long press, so MENU, a held OK or Shift+F10) and the UNDO after it,
  and browse's FILTER panel, which opens without taking focus. Reachable
  again (the next arrow lands on the screen's start), but the place is lost.
  Filed as cards.
- **Where the first arrow lands in the sidebar.** A screen with no
  `data-focus-start` starts at its top-left stop, which on a computer is the
  sidebar's TSUNDOKU link: HELP, `/links`, DOWNLOADS, GET STARTED, IMPORT,
  HISTORY, SETTINGS, BROWSE, a source and its preview. ↓ then walks the
  sidebar and → enters the page. Filed as a card.
- **The player** (walked in the `browse` world, which plays an anime). On a
  computer it is `data-focus-off` throughout and reads its own keys (the
  KEYS sheet lists them). Tab walks its bar: ▶❚❚, the previous episode, VOL,
  Mark in, the playback cell, PiP, ? KEYS, the next episode, and the
  position slider and FULL SCREEN above. Enter on the playback cell opens
  PLAYBACK with focus in it; Tab walks quality, servers, subtitles, the
  Look cell, speed, dim and ALL SETTINGS; Enter on Look opens SUBTITLES ›
  LOOK on its first control, whose arrows are its own (`lookKeys`); Escape
  goes back to the Look cell, then closes the sheet onto the playback cell.
  `?` (or Enter on ? KEYS) opens KEYS with focus in it, and Escape gives
  focus back. The end card's STAY and PLAY NOW → are Tab stops; after STAY
  focus is on the page, where the player's own keys work (the picture keeps
  them, as on a TV with the bar hidden). The volume slider is the pointer's;
  ↑ ↓ and M set the volume from anywhere.
- **The text reader** (in a world of its own). Focus is on the page as it
  opens and Tab reaches nothing while the chrome is hidden; Escape brings
  it, and Tab walks ← to the series, FAV, the page slider, CONTENTS, READING,
  the next chapter and FULL SCREEN. READING and CONTENTS open by Enter with
  focus in them and give it back on Escape. The end page, reached by
  PageDown alone, is walked by ↓ (the rating, the switch, DELETE, ← SERIES)
  and by Tab.
- **Tab is held in a sheet of an opted-out screen.** Such a sheet is not a
  scope, but `handOff` holds Tab inside it while it is open, off a TV: past
  its last control Tab wraps to its first, and Shift+Tab from the first to
  the last, so it never reaches the page behind the scrim (the player's
  PLAYBACK and KEYS, a reader's READING and CONTENTS, the clip's NOTE). It
  holds for a sheet a pointer opened too, once focus is in it: a tap hands no
  focus over, but a key user who then walks into the sheet must not fall out
  of it. A sheet leaving (`inert`) holds nothing.

## Tests

- `tests/focus-geometry.spec.ts`: the pure decision, `stepInSection`, and
  `canScroll`: either end, the pixel of slack each way, and a scroller with
  nothing to scroll at both ends.
- `tests/focus-keys.spec.ts`: the remote's keys as decisions: which key is
  BACK, which is MENU, and a held OK that opens, clicks, or does neither when
  repeated or cancelled; and the arrows a slider keeps, every shape in every
  direction: a role, a range, a vertical one, the attribute on a slider and
  on a thing that is not one, `none`, and the nearest deciding (a slider
  inside an adjusting row, a button inside one, a slider's thumb). And h j k
  l: the four letters, their upper case and the arrows giving none, Ctrl,
  Alt and Meta leaving a key to the browser and Shift not, every input type
  a text entry keeps letters in and every one it does not, and
  `data-focus-keeps`' parse.
- `tests/focus-hjkl.e2e.ts` (the desktop project): each letter landing where
  its arrow lands from the same tile on the library grid, with the mark; the
  first letter on a screen putting focus on its start; Shift+H and H moving
  nothing where h does; j and k down and up a series screen from ▶ CONTINUE,
  step for step with ↓ ↑; letters typed into search staying in the box, and
  h j k l on the results; and, in a world of its own (it keeps a highlight
  and progress), h with a text reader's selection keeping it, focus
  unmoved, the root naming the letters its keydown reads, Enter on each
  reader's settings cell opening its sheet, and that sheet, opened by a key,
  taking focus on its declared start and giving it back to the cell; and
  the text reader's CONTENTS, opened by a key, landing on the chapter being
  read (the `start` it gives `focusScope`), and showing it when the list
  opens on another chapter, above it (the book's last chapter opened later)
  and below it (an early chapter opened later, the reader on the last, whose
  row starts below the list's view when a pointer opens the sheet; red with
  the sheet's clip cut to the screen), the reader's page unmoved; a sheet
  that focuses one of its own controls as it appears keeping focus there two
  frames on (the case fakes it on READING, since no
  reader's sheet focuses anything but its declared start); and each reader's READING holding
  Tab, past its last control to its first and Shift+Tab back, opened by a key
  and, in the image reader, by a pointer.
- `tests/browse-player-clip.e2e.ts` (the `browse` project) has the hand-off's
  case of a sheet that places its own focus: NOTE pressed by Enter keeps the
  note field focused, nothing is saved before a word is typed, the letters
  land in the field and none reaches the player, and Escape gives focus back
  to NOTE.
  `tests/tv-highlights-manga.e2e.ts` has the TV's half: h on the image
  reader's HIGHLIGHT cell keeps the page and leaves focus there.
- `tests/focus.e2e.ts`: keyboard only: an arrow starts focus and the mark is an
  ink frame (all devices); a sheet is a scope and gives focus back (tablet and
  phone bars); library → series → reader → back, focus restored (the reader leg
  writes progress, so tablet-portrait only; it owns Hoshi no Umi no Tabibito);
  and, on the desktop, the page scrubber at the end page steps the page with
  the mark still on it.
- `tests/text-reader-flow.e2e.ts` (tablet-portrait), in a world of its own:
  the text reader's CONTENTS rising with nothing outside it scrolled, every
  frame read, opened by a tap and opened by keys (Escape, Tab, Enter, through
  `tests/helpers/reader-keys.ts`, which focus-hjkl shares), and on the key
  path the row being read focused once it has risen (red at the frame check,
  the reader's root at 113 px, with `scrollIntoView` run in a fixed box).
- `tests/tv-series.e2e.ts`: under incognito's band, the list (its read fold
  opened) walked twelve rows down with `scrollY` 0 after every ↓ and the list
  scrolled instead; then, with the panel's ▶ CONTINUE in full view, BACK
  answering false with the pad on its row and neither the page nor the list
  moved (red at the sixth ↓ without the bands' height in the TV body's).
- `tests/tv-series-sections.e2e.ts`: the series screen's columns as sections,
  on a world of its own with a 60-chapter series: both directions at both
  ends of each column, crossing and the row left, and what ends that memory
  (a row gone, a fold closed, a reload, a new series) and what does not (a
  sheet, ← then ← again); a row gone sends the way back to the row the
  ordinary rule gives, the one in line with SHELVES, asserted by its words;
  a sheet inside the column keeping its keys; off a TV, the columns are no
  sections. A failed save's band: ↓ reaches it from a
  list's last row that ends above it, that it covers by 8 px, from a list of
  six and of seven rows, from a long list's last row wholly under it, and from
  `SHELVES` under it in the details column, never the list; ↑ from it back on
  the row left each time, the column unmoved; two bands taken upper first, and ↑
  from the lower to the upper and on to the row ↓ left, which pins the walk, not
  the way back's entry: the case runs on `world.short`'s 3-row list, where the
  ordinary rule from the upper band lands on Chapter 3 too, and no other world
  in the file reaches the upper band first (↓ from the last of 60, 7 or 6 rows,
  or from `SHELVES`, reaches the lower). PUT BACK reached again by a focus after
  the pad left the bands (↓ to it from the long list's last row, ↑ back, fifteen
  rows up, then focus on PUT BACK): ↑ lands on the row the ordinary rule gives,
  not the last row, and the list keeps its scroll.
  The band leaving under the pad: PUT BACK, a RETRY that stores (reached by →
  along the band), PUT BACK on the upper of two bands and PUT BACK reached from
  `SHELVES` each give the pad back to the row ↓ left, with the mark; a RETRY
  that fails again keeps the pad on the very cell. SELECT's BACK: taken
  (`tsundokuBack()` true) with the screen kept and the pad on its row; from
  the bulk bar, by GoBack and by Escape, the pad on the row last selected with
  the mark; OK on ✕ the same; with a dialog over SELECT, BACK closes the
  dialog and SELECT stays.
- `tests/focus-geometry.spec.ts`'s `stepInSection` cases for the band: a stop
  it covers in part or whole, one beside it with no overlap across (the
  nearer cell wins), ↑ never taking it, the section's own stops first, and a
  bar over a stop's top half or a rail the section's height never below.
- `tests/tv-keys.e2e.ts`: OK held and MENU on a cover, a chapter row and a
  history row; BACK closing a sheet, climbing the KIND band → CONTINUE, and
  `window.tsundokuBack()` answering false at the top. The scroller chain, on
  a page of scrollers built for the case on the live layer: ↓ moving the
  nearest scroller while it can, an inner one at its end handing ↓ to the
  outer, both at their end to the page, a box with `overflow: hidden` passed
  over, the page at its end moving nothing and throwing nothing, and ↑ at an
  inner scroller's top scrolling the page up. With the root locked (`html`,
  and `body`), ↓ moves nothing, while the same page still scrolls with no
  lock. And a section's end moves nothing outside it, not even the page,
  with the step still running inside it.
- `tests/tv-move.e2e.ts`: BACK from the bottom of MOVE's comparison climbing
  to the top bar's ← and the page's top, then answering false; at the top,
  with ← in full view in that bar, BACK answering false at once; and on the
  comparison left a pixel from its top (a scroll to 0.5, read back as more
  than 0 and at most 1) with the pad on the stop under ←, BACK answering false
  and nothing moved; and ↑ from the comparison's MOVE bar back to ← in its bar,
  the page still scrolled: BACK taking the page to its top with the pad kept
  on ← (true), then answering false.
- `tests/tv-browse-focus.e2e.ts`: the mark on BROWSE's tiles: POPULAR,
  LATEST, a search, back from a preview and under FILTER's scrim, each
  reading the cover's computed ring and hitting all four sides and corners
  of it. BACK from FILTER's panel after a preview's way back: FILTER
  takes the pad, and the earlier tile never does, sampled for 20 frames. A way
  back to a tile on POPULAR's second page (`?pages=2`) holds it, and is red
  without the layout's `restoreFocus`; a way back whose list answers after
  4.5 s, on a restarted server that kept nothing, still holds the tile (red
  with the old 3 s wait); an in-library tile's series ← lands back on it;
  and one restore at a time: back onto LATEST, whose list moved on so its
  restore waits for a tile that is gone, then `tsundokuBack()` (no DOM key)
  onto POPULAR, where the same `result-` tile stands: POPULAR's own
  `catalog-latest` keeps the pad, and focus never lands on that tile (180
  times without ending the old restore). A way back whose tile the list's
  fresh answer moved on to page 3: the scroll-on's `replaceState` goto to
  `?pages=3` keeps the restore, and the tile takes the pad once that page
  draws (at the base the goto ended it and nothing did). A push to another
  path ends it: during POPULAR's hold on `catalog-latest`, a script's click
  to the other source's catalog, and that catalog's own `catalog-latest`
  never takes focus.
- `tests/tv-library-top.e2e.ts` also has the forgetting: left by a key from
  SERIES TO LINK's REVIEW →, which has no id, BACK brings back no CONTINUE
  card an earlier visit left from, for 30 frames. REVIEW → is reached as a
  remote would, a key first (→ to ▶) to end the earlier way back's hold, then
  focus, and is still focused five frames on before OK. With no key, the hold
  took the band back from it within a frame, and OK sometimes opened the
  card's series instead; with the key taken out, the five-frame check is red
  5 of 5.
- `tests/tv-library-top.e2e.ts`: the pinned rows never covering the first
  row's focus ring (`reveal()`'s bar step), and one BACK from deep in the
  grid landing on the first CONTINUE card at the top and staying there, every
  frame for 2 s; BACK pressed at once after a ↓ past the last row, which
  failed eight runs in ten without the layer scrolling that key itself; SORT, and
  ↓ / ↑, kept drawn and holding the mark at every frame of a sort slow
  enough for the outline to draw LOADING beside them; ← from the first
  collection's tab reaching ALL; and a focused tile while the grid becomes an
  outline: a KIND filter chosen under it gives the mark back, and one that
  takes the tile away leaves the mark on its cell. And the climb's other half:
  on a page scrolled 40 px (past `SCROLL_SLACK`, short of the top bar's foot)
  with the pad put on a first-row tile by script, the first CONTINUE card's ▶
  whole, uncovered at its four corners and in no sticky or fixed box, and the
  KIND band's chosen cell in full view, BACK answering false with focus and
  scroll unmoved (red with the climb taking every scrolled page as below its
  top, whatever the start's box).
- `tests/tv-reader.e2e.ts`: the reader's chrome as a focus row: OK brings it
  with focus on the scrubber, ↓ reaches READING, and the mode changes by keys
  alone.
- `tests/tv-text-reader.e2e.ts`: the same for the text reader's LAYOUT; a
  sheet leaving keeps no keys; CONTENTS as a scope that starts on the row
  being read and gives the pad back to its cell; and both ends of a book:
  the end page, and, on the spec's own seeded database, END · LAST
  AVAILABLE with its cells marked inside, rated and unrated.
- `tests/tv-player.e2e.ts`, 'a focused AUDIO cell the row drops as the
  connection goes gives the pad to the panel’s start, with no key pressed':
  a downloaded file's two tracks, EN focused on the 420px panel, the
  connection gone and the AUDIO row down to JA, and the panel's start
  focused with no key pressed (red with the player's panel `focusout` effect
  taken out: a stop leaving a scope is not the layer's).

## Limits

- The grid scrolls by `scrollIntoView`'s nearest, not by snapping to whole
  rows.
- Only the series screen uses sections. `work/[id]` (a panel beside a list)
  and the two-column settings on a TV would fit them.
- A tile's rating and FAV are Tab stops, not arrow stops, on the desktop.
- h j k l are lower case only, so with Caps Lock on they are `H J K L` and
  move nothing; the layer cannot tell Caps Lock from Shift by the key's
  value, and a screen's own H must stay free.
- On a computer a letter scrolls nothing: with nothing that way, ↓ is the
  browser's scroll and j does nothing (no prose scrolls on j). On a TV a
  letter scrolls only inside a section.
- `PersonView`, `/history`, `/settings`, `/browse`, `/downloads`, `/links` and
  `/duplicates` do not draw the inside mark everywhere: their actions are
  buttons and links, and their layouts are not built for the couch.
