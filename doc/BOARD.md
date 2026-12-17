# The board

tsundoku's work is planned on a Kanban board: one card per piece of work, in
one of five columns, with labels saying what kind of work it is, what it is
waiting on and which effort it belongs to. Most cards are planned and built by
Kantoku, the tool that runs waves of agents on this repository, each agent on a
branch of its own, and merges what passes review. This page is the board's
legend: what each column holds, what moves a card between them, what each
label means, and which labels Kantoku's loop leaves alone.

## Columns

From left to right. A card moves right as its work lands, and back to To Do
when a wave did only part of it.

- **Backlog**: everything wanted and not yet chosen. A card enters here when
  it is written, and leaves when the owner moves it to To Do. Kantoku does not
  plan from Backlog, except in a run the owner starts on chosen cards or on
  one label.
- **To Do**: chosen, and what Kantoku's loop plans from. A planned card stays
  here until its slot actually starts; a card waiting for a seat is still in
  To Do.
- **In Progress**: Kantoku moves a card here when the slot that builds it
  starts, and adds a line naming the slot and its branch. A card that was not
  done, or was done only in part, goes back to To Do with a section saying
  what landed and what is left.
- **Review**: the work has landed, but someone still has to check it, most
  often the owner on a real device or a real account (a phone's drag on a
  tablet, an app registered with a cloud service). The board gives this column
  no written meaning; this is read from how its cards use it. Kantoku does not
  plan a card in Review.
- **Done**: Kantoku moves a card here only after its work is pushed to
  `main`, with a section naming the wave and the commit. This repository's
  loop closes cards when the whole run ends, not as each slot merges, so a
  card whose last line names its slot and branch can sit in In Progress for a
  while after its push. That is expected, not a stuck card.

There is no Ideas column: an idea is a card in Backlog with the **Ideas**
label.

## Labels

The labels are independent axes, so a card carries one from each axis that
applies: a Bug in the TV effort that is waiting on the owner carries Bug, TV
and Owner decision. Some cards carry none.

### The kind of work

- **Feature**: new behaviour a person or an agent can use.
- **Bug**: something that exists and does the wrong thing.
- **Design**: the output is a design, or a decision about one, rather than
  code. Design rounds happen in the private design repository, not in a wave,
  so Kantoku skips these; the label comes off when the design is drawn and the
  card is ready to build.
- **Infra**: build, deploy, CI, hosting, storage and machine setup.
- **Docs**: the deliverable is documentation.

### State

- **Blocked**: waiting on something outside the card and unable to move. It
  comes off the moment the thing it waits on arrives.
- **Later**: wanted, but deliberately after the work at hand; nobody picks it
  up first.
- **Owner decision**: waiting on the owner's call. Agents write the options
  and a recommendation on the card, never pick one, and build nothing past
  it. It comes off once the owner has chosen and the choice is written on the
  card.
- **Action needed**: waiting on something only the owner can do: an account,
  a console, a device, a secret, a payment. Agents write the exact steps on
  the card and do every part they can themselves. It comes off when the owner
  has done it.
- **Ideas**: an idea worth keeping, not committed to and not scheduled. It is
  recorded so the reasoning survives, and is not a promise to build.
- **Cloud**: being worked in a Claude cloud session on a `cloud/` branch, not
  in a Kantoku wave, and merged into `main` between waves. The card stays in
  Backlog while it carries the label.

Design and Owner decision are different things and can sit on the same card:
Design says what the output is, Owner decision says whose call the card is
waiting on.

### Where the work is

- **Engine**: the work is in tsundoku-engine, the Java and Kotlin extension
  engine ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)), not in this
  repository. A card that needs both repositories keeps the label and says on
  the card which half is left. Engine sits beside a topic label such as
  Extensions or Web edition; it does not replace one. The engine has no board
  of its own: its cards are on this board, under this label.

### Which effort

- **Phase 1**: part of the first usable release (the library, series, the
  readers, the importers and serving). That release has shipped, so no open
  card carries it; it stays on the board for the cards it marked.
- **Extensions**: part of moving all downloading into tsundoku on other
  people's extensions (Mihon, Aniyomi, LNReader) and retiring Suwayomi
  ([`ARCHITECTURE.md`](ARCHITECTURE.md), "Finding and downloading";
  [`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)). It names the topic, whichever
  repository the work is in: a card whose work is in the engine carries
  Engine as well.
- **Friends**: part of making tsundoku installable on a friend's computer
  (Windows, macOS, Linux; native or Docker): [`DISTRIBUTION.md`](DISTRIBUTION.md).
- **Languages**: part of language packs, OCR, lookup, definitions and mining
  for any language behind one contract, Japanese being the first pack:
  [`LANGUAGES.md`](LANGUAGES.md).
- **TV**: part of making tsundoku usable on an Android TV with a remote: D-pad
  focus, the ten-foot layout, the TV app, and reaching the server from the TV:
  [`TV.md`](TV.md).
- **Works**: part of Works and merged seasons: [`WORKS.md`](WORKS.md).
- **Kinds**: part of moving what each kind can do (medium, unit, catalogue,
  sources, storage, move) into one registry: [`KINDS.md`](KINDS.md).
- **Movies & TV**: part of films and live-action shows in tsundoku: the two
  kinds, TMDB, collections, the `Movies/` and `Shows/` folders, and trackers
  for any kind: [`FILMS-SHOWS.md`](FILMS-SHOWS.md).
- **Web edition**: part of tsundoku web, a hosted reader whose server runs in
  the visitor's own browser, with a fetcher extension and cloud save:
  [`WEB-EDITION.md`](WEB-EDITION.md).
- **Android edition**: part of making the phone and tablet app a
  self-contained reader: the web edition's server in the app's WebView,
  extensions loaded natively, a library on the phone:
  [`ANDROID-EDITION.md`](ANDROID-EDITION.md).

## What Kantoku skips

Kantoku's settings for this repository, kept outside it, list the labels its
loop does not plan:

- Owner decision
- Action needed
- Blocked
- Later
- Design
- Engine

A skipped card is not dropped silently. In a run that plans as it goes, which
is how this repository's loop runs, a card in To Do with one of these labels
is held, marked with the label that holds it, and taken on a later read of the
board once the label is lifted. So lifting Owner decision or Design is what
lets the loop take a card. Kantoku's planner also leaves out a card that
plainly needs a design first, even when it carries no Design label.

**Engine is different in kind.** An Engine card does not wait for anything to
be lifted: it belongs to the loop Kantoku runs for tsundoku-engine, which
plans only Engine cards, while this repository's loop never takes one, scoped
or not, so the two never plan the same card. The label stays on the card. The
engine's loop is started on Engine cards in To Do, so an Engine card still in
Backlog waits there for the owner to move it. Engine joined the list later
than the others, when tsundoku-engine got a loop of its own.

**Cloud is not on the list.** The loop with no scope never reaches a Cloud
card, because it plans from To Do and the card stays in Backlog. But a run
scoped to a label or to chosen cards takes its candidates from any column and
removes only the labels above, so it can take a Cloud card: such a scope has
to leave Cloud cards out.

A new label gets its line on this page in the same change that adds it to the
board.
