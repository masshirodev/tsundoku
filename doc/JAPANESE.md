# Reading Japanese

Looking words up while reading raw Japanese, and turning what was looked up
into flashcards in Kumiko. Three parts, each its own section: **OCR** reads
manga pages into text on the workstation; **lookup** splits text into words
and finds them in JMdict; **mining** turns looked-up words into cards, only
when approved.

Japanese is the `ja` **language pack**, and the worked example of the whole
contract: the lookup and the OCR. The contract, the code every pack shares
(the text blocks, the tap rule, the panel, NOT TEXT, the OCR queue, the batch
and its lock, the series screen's OCR row) and the English pack are in
[`LANGUAGES.md`](LANGUAGES.md). This document keeps what is Japanese: kotoba,
mokuro, JMdict, mining, and the numbers they were measured at. The pack's own
files are `src/lib/languages/ja/` and `src/lib/server/languages/ja/`.

## kotoba: the lookup library

The tokenizer, JMdict, furigana, romaji and the mining rules live in
**kotoba** (`masshirodev/kotoba`), a library of its own so that more than one
app can share them. tsundoku depends on it by path
(`"kotoba": "link:../kotoba"`, a checkout beside tsundoku's); its README says
how an app sets up.

- `kotoba` (browser): `tokenize` with kuromoji, `furigana`, `toRomaji`,
  `isMineable`, `rankCandidates`.
- `kotoba/server`: `lookup` in JMdict (SQLite).

tsundoku serves kuromoji's dictionary itself from `static/dict` (~18MB,
copied by `yarn prepare`, gitignored). The service worker never precaches it.
JMdict is a database every kotoba app can share: `KOTOBA_JMDICT`, by default
`~/.local/share/kotoba/jmdict.db` (74MB; `node ../kotoba/scripts/build-dict.js
--out ~/.local/share/kotoba/jmdict.db` makes it in about 8 seconds).

`GET /api/define?lemma=&surface=&reading=` answers a tapped word's entries:
up to three, common ones first, tried by dictionary form, then as written,
then as read (`src/lib/server/languages/ja/dict.ts`). There's no deinflection of
its own: kuromoji's base form already turns 見開かれて into 見開く.

## OCR

[mokuro](https://github.com/kha-white/mokuro) reads manga pages into **text
blocks**, one per speech bubble or caption: its box, whether it's vertical,
and its lines. It runs on the workstation's GPU, from a virtualenv in the data
folder (`TSUNDOKU_HOME/mokuro/venv`; torch with CUDA, 5.9GB; `MOKURO_BIN`
points elsewhere).

Neither a browser tab nor THIS PHONE runs it; what could read a page there was
measured ([`PARITY.md`](PARITY.md), "Reading a page's text, without a workstation").

Measured on an RTX 3050, on a manga's first chapter: 54 pages in 88 seconds,
455 blocks, text on 51 pages (the others are covers and splashes). The
dialogue reads clean; stylised title lettering doesn't.

### Which series

`series_ocr`, the row for pack `ja` (migration 83): **1** always, **0**
never, **no row** decides by language: a series tagged `language:japanese`
(Hentoid's untranslated books), or downloaded from a Mihon source whose folder
says "(JA)" (the pack's rule, `matches` in
`src/lib/server/languages/ja/ocr.ts`; the override around it is shared,
[`LANGUAGES.md`](LANGUAGES.md), "OCR"). Only a series in pages: a novel is
text already, and an episode has no pages, so a row of 1 on either reads
nothing.
Until migration 83 this was the column `series.ocr`, and every value it held
is the `ja` row now.

### How a batch runs

The shared batch (`runOcrBatch`, `src/lib/server/ocr/queue.ts`) takes the waiting chapters, the series read most recently first
and each series' chapters in order:

1. each chapter's pages are written as `0000.jpg`, `0001.jpg`… into a
   scratch folder in the data folder (`OCR_SCRATCH`, default
   `TSUNDOKU_HOME/ocr-scratch/batch-<time>/<entry>/`). Never inside the
   synced folders, which are receive-only ([`SYNC.md`](SYNC.md));
2. the pack's runner, mokuro, reads the whole batch in one run
   (`--parent_dir`, `src/lib/server/languages/ja/ocr.ts`), so its models load
   once (~20s), with the Hugging Face hub offline: the models are cached after
   the first run;
3. each `<entry>.mokuro` is stored: `page_text` (migration 19) keeps a page's
   blocks with their boxes in **fractions of the page**, so they fit the page
   however large it's drawn (`blocksOf`, `src/lib/server/languages/ja/mokuro.ts`;
   stored by `storeChapter`, `src/lib/server/ocr/text.ts`), and
   `entries.ocr_at` marks the chapter read;
4. the scratch folder and mokuro's `_ocr` cache are removed.

A chapter mokuro doesn't produce, or a batch that fails, is marked
`ocr_failed_at` and tried again after a week (a failed batch then one chapter
at a time). mokuro 0.2.5 takes no `--disable_html`, whatever its README says
(the run exits 2); the HTML it writes goes with the scratch.

### The timer

`ops/systemd/tsundoku-ocr.{service,timer}`, a user unit: every half hour (10
minutes after boot), `scripts/ocr.ts` (`yarn run ocr`; `-- --batch N` sets the
chapters per mokuro run) reads batches of 10 until nothing waits or 50 minutes
pass. A lock in the scratch folder (`ocr.lock`) keeps a second run off the GPU.
It logs counts, never page text. It names no language: it asks the registry
for every pack whose OCR runs in batches, and Japanese is the only one
([`LANGUAGES.md`](LANGUAGES.md), "OCR"). The service runs from a checkout at
the installed release's tag, with the data folder's `.env`, and never migrates
the database (the comments in the unit file say which paths it assumes). So a
release with a migration makes the timer wait for the app's first start: until
the app has moved the database, the timer refuses it ([`SERVING.md`](SERVING.md),
"Who migrates"), as it does for every migration. A release with migration 83,
the one that moved `series.ocr` to `series_ocr`, is one of them.

```sh
ln -s <checkout>/ops/systemd/tsundoku-ocr.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now tsundoku-ocr.timer
journalctl --user -u tsundoku-ocr.service -n 20
```

`GET /api/entries/<id>/text` answers a chapter's blocks by page (null for a
page not read), and `lookedUp`, the end page's count. Hidden means hidden: a
404 while reveal is off. A chapter kept on a device keeps its text too
(`src/lib/cache/device.ts`, refreshed on every visit, since OCR often reads a
chapter after it's kept), so lookups work offline.

### On the series screen

Under DIRECTION, on the panel ground, for every series that isn't a novel
(`ocrLines`, `src/lib/ocr/place.ts`). The row shows on every manga, manhwa
and doujin, not only the ones detected as Japanese, so a series the
workstation missed can be switched on.

| State        | First line                     | Second line                                     |
| ------------ | ------------------------------ | ----------------------------------------------- |
| Running      | `41 OF 58 CHAPTERS`, and a bar | `RUNNING ON THE WORKSTATION · CH. 42 NEXT`      |
| First, idle  | `41 OF 58 CHAPTERS`            | `NEXT ON THE WORKSTATION · EVERY HALF HOUR`     |
| Queued       | `0 OF 58 CHAPTERS · QUEUED`    | `WAITING FOR 2 SERIES ON THE WORKSTATION`       |
| Done         | `58 OF 58 CHAPTERS`            | none                                            |
| Some failed  | `55 OF 58 CHAPTERS`            | `3 DIDN'T READ · TRIED AGAIN IN A WEEK`         |
| Not Japanese | `NOT DETECTED AS JAPANESE`     | `OCR MAKES THE PAGES LOOKUP-READY`, and **OCR** |

"Running" means a run holds `ocr.lock` and this series is first in line
(`ocrPlace`); without the lock it's only next, and says so. **OCR** writes
the `ja` row as 1 (`setSeriesOcr`) and the timer takes it from there. The
words are the shared row's (`src/lib/ocr/place.ts`), and the first line names
the pack's language: "JAPANESE" is the `ja` pack's.

## Lookup

### The tap rule (image reader)

A tap on a text block opens the lookup, even where a block crosses an edge
strip: blocks win. Every other tap does what it always does
([`READER.md`](READER.md), "Touch"), and a swipe turns anywhere. With the
lookup open, a tap on another block moves it and a tap anywhere else closes it
(the controls stay down). Right and middle clicks keep their meaning; a left
click is a tap.

Blocks are **outlined only while the controls are up**, so their places are
learned without paying for it on every page. **BLOCKS** in READING (a Japanese
series only; this device's, like FIT) makes that ALWAYS or NEVER; a tap on a
block looks it up either way. The outline is 1px ink with a dark edge each
side, so it reads on white paper and black art; the block being looked up is
ringed in the accent (`src/lib/ocr/blocks.ts`, drawn by `PageImage`).

Rings are drawn, and taps hit-tested, in the **drawn image**, not the page's
box (`PageImage`'s text frame, `data-text-frame`). The two differ whenever
`object-fit: contain` letterboxes the page: a phone in FIT SCREEN caps the
width, so the box takes the screen's shape, and rings placed in the box's
fractions would sit off their text by up to half the letterbox.

**No blocks on a split or turned wide page**: the half or the turn isn't where
OCR saw the text. They come back with WIDE PAGES on WHOLE.

A page OCR hasn't read yet says **NO TEXT YET · OCR · 12 OF 58** in a dashed
cell in the top bar, only with the controls up.

### The panel

`src/lib/components/lookup/LookupPanel.svelte`, shared by both readers. It
takes the half of the screen away from the block (`placement`,
`src/lib/languages/panel.ts`): rising from the bottom for a block in the top
half of a portrait screen, hanging from the top otherwise; a 420px column on
the far side in landscape. On a phone (under 600px) it rises from the bottom
and the page slides up until the block clears it, and back on close. In
vertical scroll the strip holds still while it's open.

The block's text is set **horizontally, with furigana**, whatever it was on the
page: the words become wide tap targets in reading order. Tokenizing and
readings run **on the device** (kotoba, kuromoji), so they work offline; the
meanings come from JMdict on the workstation (`/api/define`), up to three
entries with three senses each, COMMON only where JMdict says so. Offline the
panel says **○ NO MEANINGS OFFLINE**. In the web edition and on THIS PHONE there is no
JMdict to ask, with a network or without, and the panel says **○ NO DICTIONARY IN THIS
EDITION** in the same place (`noDictionary`, `src/lib/web/words.ts`;
[`PARITY.md`](PARITY.md), "Looking words up"). An inflected word shows its base form
(`描いた ← 描く`) but not the conjugation's name: kuromoji gives the base form,
not what the inflection is called.

The footer says what was logged: `LOGGED · 3RD LOOKUP` / `7 THIS SESSION`
(today, the workstation's day); incognito, `NOT LOGGED · NO CANDIDATES` under
a dashed rule; offline, `LOGGED ON THIS DEVICE`, queued in `localStorage`
(`tsundoku.lookups`, up to 500, `src/lib/languages/lookups.ts`) and sent with
their own times when the workstation answers again. In a pack with no mining
(English, [`LANGUAGES.md`](LANGUAGES.md), "The Japanese pack") nothing is
logged or queued, and the footer says `NOT LOGGED` / `NO MINING IN ENGLISH`,
the language's name taken from the pack; incognito keeps its own line.

**A word is logged once per selection**, whatever the server does while the
panel is open. The panel runs two effects: one logs the word selected (it
follows the word, incognito and the pack, and reads the server's state only
when it sends, untracked), the other asks for its meanings (it follows the
server too). So the server going out and coming back with the panel open
asks for the meanings again, and the panel shows them again without a tap,
but never logs the word a second time; before the two were split, that round
logged it three times (once queued, that queue flushed, and once more on the
way back). Selecting the word again is a new lookup and logs again.

### NOT TEXT

OCR sometimes reads a drawing as text. **NOT TEXT** in the panel's header takes
that block out of its page (`POST /api/entries/<id>/text` `{drop}`); a band at
the foot says `BLOCK 2 · NOT TEXT · NO LONGER TAPPABLE` with **UNDO**
(`{restore}`) until the next tap. The page drops it at once; if the workstation
doesn't take it, it comes back.

The block isn't deleted: migration 21 keeps it in `not_text` with where it
was, since a stray tap would otherwise lose a block for good, short of reading
the chapter again. Once the band is gone, the series screen's OCR row says
**2 MARKED NOT TEXT** with **RESTORE**, which puts every such block of the
series back (`restoreNotText`). A chapter OCR reads again keeps them out.

### In a book (text reader)

A Japanese EPUB (`dc:language` `ja…`) looks words up from the reader's own
selection bar. A **long press** (450ms) selects the word and raises HIGHLIGHT,
NOTE, COPY and LOOK UP; LOOK UP sends the paragraph to the same panel, opened on
the word selected, as a 420px column on the side away from the finger (from the
bottom on a phone). Furigana already in the book (`rt`) isn't read as text. The
panel is headed `LOOKUP · CH. 212 · ¶ 1` and has no NOT TEXT.

**In a book, a long press and then LOOK UP, not a tap.** A book's page is all
text; if a tap looked up, pages could never turn or show the controls by
tapping, and the press is the reader's own selection. **The gesture is the
language's, not the reader's**: press, then LOOK UP, in every language with a
pack. A manga keeps the tap, because a page has no text to select.

**The panel's foot**, in the text reader only, has HIGHLIGHT, NOTE and SELECT
MORE over its LOGGED line: HIGHLIGHT keeps the word the panel has selected,
NOTE keeps it and opens its sheet on the note, and SELECT MORE closes the panel
with that word as a selection with handles and the reader's bar (with LOOK UP
on it). In incognito and a browsing record, HIGHLIGHT and NOTE aren't offered.

## Mining

Every Japanese lookup is logged, because Japanese is a pack with mining (a
lookup in English, which has none, is not; [`LANGUAGES.md`](LANGUAGES.md))
(`lookups`, migration 20: series, chapter, where, the
word's dictionary form, as met, its reading and part of speech, and the block
or paragraph as its sentence). Looked-up words become **candidates**; a
candidate becomes a card in Kumiko **only when approved**, in a batch.
Auto-mining floods a deck, so it never happens. kotoba's `isMineable` drops
particles, auxiliaries, interjections and single-kana stutters, and
`rankCandidates` merges each word's lookups, counting separate days as
sessions.

### The words screen

`/words`, reached from the end page's **WORDS** row ("7 LOOKED UP IN CH. 41 ·
REVIEW →", absent in incognito and when nothing was looked up), the series
screen's **WORDS** row ("14 TO REVIEW · 31 SENT"), and **`/words`** typed in
search.

Candidates are listed newest first, not in kotoba's score order; the score
still decides what's mineable. Each row: the word with its reading, its first
meaning, the sentence it was last met in with the word marked, and where
(`SERIES · CH. 41 · P. 14 · ×3`). **✓** marks it approved (accent), **✕**
rejected (inverted, the row dimmed); unmarked words stay for next time. Tabs
filter by series; REJECT ALL and APPROVE ALL mark what the tab shows. A word
Kumiko refused comes unmarked, with **KUMIKO REFUSED IT · 400** (the answer's
status) on its `SERIES · …` line, inverted, beside HIDDEN; on a phone (599 px
and below) it says **REFUSED 400**, since the long words run into ✕ there. The
chip takes the line before the series does, and where even the short words do
not fit (360 px with HIDDEN beside it) they give way to an ellipsis and the
status stays whole, so the row never grows or runs into ✕. Its ✓ sends it
again ("Kumiko", below). **SEND N
TO KUMIKO** records the rejected (`mined.status = 'rejected'`, never shown
again) and sends the approved. Hidden series' words, their tab and their
counts exist only with reveal on. A word's HIDDEN mark is the hidden rule
itself (`HIDDEN_SQL`): a series made public out of a hidden root is shown
with reveal off and is not marked, so the mark never tells that its root is
hidden.

### Kumiko

Kumiko is a separate self-hosted app with a flashcards module; tsundoku sends
it notes over its HTTP API. Approved words go to the deck `KUMIKO_DECK`, made
as kotoba makes a card (`composeCard`: the word with furigana, its glosses,
the sentence), tagged `tsundoku,<series-slug>`:
`POST {KUMIKO_URL}/api/flashcards/notes`, one per word, with a token and a
deck: `KUMIKO_TOKEN` and `KUMIKO_DECK` from the environment, or the pair
typed on SETTINGS › CATALOGUES › KUMIKO (`#kumiko`), kept in this install's
own database (`src/lib/server/service-tokens.ts`; [`SECRETS.md`](SECRETS.md),
"Typed in SETTINGS"). The environment's pair wins as soon as it names a
token, its deck then `KUMIKO_DECK` alone, never half of each. The row takes
both or nothing; SAVE is unchecked, since nothing in tsundoku reads a
token's account or decks, so the first SEND is the check. `KUMIKO_URL`
stays the environment's and defaults to `https://kumiko.ink`. A word counts
as sent only once Kumiko answers with the note's id. Each word goes with an
`idempotency-key` of its own (`wordKey`: a hash of the deck and the word, the
same on every pass), so a RETRY after a timeout whose note did land makes no
second note; one pass runs at a time, so SEND and RETRY pressed together post
a word once. A word Kumiko takes with no note id stays `pending` and the rest
go on. A word Kumiko answers but won't take (a 4xx other than 401, 403 or 429)
is set aside and **remembered** (`mined.failed_at`, with the answer's status
in `error`, migration 104), and the rest go on; the pass stops for the rest
only when Kumiko does not answer (a network error, the 15 s timeout) or
answers for every word (a 5xx, 401 or 403 for the token, 429), and nothing of
that is remembered. No later pass asks a refused word again (not another
word's SEND, not RETRY, not a pass after a reload) until the reader decides on
it again: a ✓ given again clears the refusal and sends it in that SEND's
pass, and a ✕ rejects it like any word. The refusal is written only on a row
that still holds the decision that went, so a ✓ or ✕ given while its POST was
out stands ([`SENDING.md`](SENDING.md) has the rules every send follows). A
wrong deck or a wrong `KUMIKO_URL` answers a 4xx for every word, 404
included, and a 404 does not stop the pass, so every word is remembered as
refused; once SETTINGS is right, APPROVE ALL then SEND is the way back. A word
refused before migration 104 is asked once more after it, then remembered.
The answer counts a refused word in `failed` and in `refused`, and both count
one pass's words: a word refused in an earlier pass is in neither. A 429 is
not waited out: RETRY is the next try. A word whose note Kumiko made is
`sent`, with the note's id, even if a NO was given on it while the note was
going: Kumiko holds the note, and a row that said `rejected` would hide it. A word not sent yet is
`pending`: the screen says **KUMIKO DID NOT ANSWER · N APPROVED ARE KEPT**,
or **KUMIKO ISN'T SET UP · N APPROVED ARE KEPT · SET IT UP →** with no token
anywhere, the link opening the KUMIKO row (a push; Back returns to WORDS,
`tests/japanese-flow.e2e.ts`), keeps them marked, and **RETRY SEND** sends
them again. When Kumiko answered and refused some of a
pass's words, the screen says **KUMIKO REFUSED N · N APPROVED ARE KEPT · THE
REST WENT** instead, so a refusal never reads as Kumiko being down: THE REST
WENT only when every word not refused went (some were sent, and none came back
with no note id or was left by a pass that stopped), and the kept count only
when words are kept. A pass that refused one word and then stopped is still
KUMIKO REFUSED; its kept words are named, and RETRY SEND is the button. A
refused word is not kept for RETRY and not counted as kept: its row comes
unmarked and says **KUMIKO REFUSED IT · 400** (the answer's status), so a pass
that refused its only word says KUMIKO REFUSED 1 alone, and the screen says
nothing above the list on the next visit.

In the web edition and on THIS PHONE there is no dictionary (no JMdict), so a
card carries what there is: the word, its reading and the sentence, with no
meaning ([`PARITY.md`](PARITY.md), "Looking words up"). Kumiko is reached
from there through the fetcher, or not at all where it refuses cross-site
reads, and a send that can't get through is KUMIKO DID NOT ANSWER, as
offline.

## Tests

- `tests/ocr-domain.spec.ts`: blocks in fractions, page names, the block under
  a tap.
- `tests/ocr-db.spec.ts`: which series queue, a batch end to end with a
  stand-in mokuro (one run, every page stored, scratch cleaned), a failed run
  waiting a week, the series' place in the queue, hidden text hidden.
- `tests/japanese-dict.spec.ts`: lookups through kotoba against the real
  JMdict (skipped without it).
- `tests/panel-domain.spec.ts`: where the panel goes, parts of speech,
  inflection, ordinals, blocks under a crop.
- `tests/blocks-domain.spec.ts`: outlines, blocks under a crop, the block under
  a tap, the OCR row's lines, `/words`.
- `tests/mining-db.spec.ts`: logging (and hidden series refused), candidates
  (the HIDDEN mark of a series made public out of a hidden root),
  SEND against a stand-in Kumiko (sent only with a note id, the rest kept; the
  key per word and a RETRY after a timeout that landed; a refused word set
  aside and remembered, asked by no later pass, named in the candidates, and
  cleared by a ✓ or ✕ given again, but not by one given while its POST was
  out; what stops a pass, a note with no id and an unset Kumiko remembering
  nothing; two passes at once),
  counts.
- `tests/words-screen.spec.ts`: the words screen drawn as the server draws it
  (`svelte/server`'s `render`), with the answer each action returns: which band
  a SEND's answer gives (refused, with and without THE REST WENT; did not
  answer; not set up; sent; none), and the refused band in Portuguese; a
  refused word's row (its KUMIKO REFUSED IT chip with both wordings, the
  phone's and the wider screens', unmarked, no RETRY offered for it alone), in
  both languages. Which wording shows, and that it fits, is CSS a server
  render cannot see.
- `tests/language-packs.spec.ts`: the registries, `/api/define`'s default,
  which pack reads a series, the reader's pack, and the timer with no, one and
  two batch packs.
- `tests/migrations-db.spec.ts` ("migration 83"): every `series.ocr` kept as
  the `ja` row, and a show merged before it ungrouping after it; ("migration
  104") a mined word's `failed_at` and `error` added empty to every word,
  whatever its status, run twice or once.
- `tests/japanese-flow.e2e.ts`: the seed's Drawing carries three bubbles on
  its read chapters (`src/lib/server/fixtures.ts`). Outlines with the controls,
  a tap on a block, moving and closing the panel, incognito's footer, NOT TEXT
  and UNDO, BLOCKS, a word through `/words` to an unset Kumiko and the
  series screen's rows, and a lookup kept open while the server goes out and
  comes back, logged once (the POSTs to `/api/lookups` plus the bodies queued
  in `localStorage` stay at one).
