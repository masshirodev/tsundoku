# Languages

A **language pack** is everything tsundoku needs to look a word up in one
language: the rules that split text into words, a dictionary to answer with,
and, for a language whose manga is read, the OCR that turns its pages into
text. The reader, the panel and the series screen never know which pack
answered.

**Packs ship in the code, dictionaries are data packs**, so a third party adds
a language with a PR and nobody installs a plugin loader or trusts code from
outside the repo. This document describes the contract (the lookup and the
OCR), the shared code every pack uses, and the two packs: Japanese (`ja`), the
worked example of the whole contract, and English (`en`), a lookup with no
OCR. What is only Japanese (mokuro, JMdict, mining into Kumiko) is in
[`JAPANESE.md`](JAPANESE.md).

## The contract

`src/lib/languages/types.ts`. Two halves, split the way Japanese already was
([`JAPANESE.md`](JAPANESE.md)): the words are found **on the reader's device**,
and the definitions come **from the workstation**.

- **`Token`** — `surface`, `lemma`, `reading`, `pos`, `lookupable`, `segments`.
  The panel draws these as tap targets. `segments` is the ruby: a language
  without furigana returns `[]` rather than the panel checking for a language.
- **`Entry`** — `headword`, `reading`, `senses`, and `source`. A sense is
  `{ pos, glosses }`, and a gloss is `{ lang, text }` with `lang` in `'en'` or
  `'pt'` (definitions in English, PT-BR or both, per device).
- **`source`** — dictionary name, licence and URL, on every entry. Wiktionary is
  CC BY-SA 4.0, so the panel draws the line it names rather than the app having
  to remember.

A pack is two functions and a path:

| Half            | Answers                | Runs                                         |
| --------------- | ---------------------- | -------------------------------------------- |
| `segment(text)` | the block as `Token[]` | on the device                                |
| `define({…})`   | a tap as `Entry[]`     | on the workstation, behind `GET /api/define` |

`GET /api/define?pack=en&surface=gave&after= up the fight` — `pack` defaults to
`ja`, so an older reader keeps the answer it has always had, and a pack the
workstation does not have answers as the default does. `available: false`
means that pack's dictionary is not built, and the panel leaves LOOK UP out.
An ask with nothing to look up (Japanese with no `lemma`) answers no entries
uncached; every other answer is `private, max-age=86400`.

### Three spellings of one language

A pack's **id** is `ja` or `en` (`PackId`, `src/lib/languages/types.ts`). The
device picks a book's pack from its **locale**, BCP 47 (`packFor('ja-JP')`).
The library names the language in words: the `language:japanese` tag and an
edition's `entries.language` (`src/lib/library/editions.ts`). The pack keeps
the last mapping once, as its OCR half's `language` (for Japanese,
`LANGUAGE` in `src/lib/languages/ja/ocr.ts`, which the workstation imports).

## The registries

Both halves list the packs, in the same order, Japanese first.

- **On the device**, `src/lib/languages/index.ts`: each `Pack` has its `id`,
  its BCP 47 `lang`, the words row's face and size, the dictionary's name,
  `segment`, `posLabel`, `inflection`, the `query` a tap sends, `ocr`
  (`'batch'` or `null`), `mining` (whether its lookups are logged) and the
  language's `name`, for the panel's footer. `packs` is keyed by id; `packFor(locale)` answers a
  book's pack or null.
- **On the workstation**, `src/lib/server/languages/index.ts`: each
  `ServerPack` has its `id`, `available()`, `define(query)` (the query the
  device's `query()` built; null for an ask with nothing to look up), its
  OCR half or `null`, and `mining`, which says the same as the device's.
  `packById(id)` answers the pack a request names, and the default (`ja`) for
  none or an unknown one; `minesFor(id)` answers whether a lookup sent with
  that id is logged, `ja`'s answer for none and false for an unknown one. `GET /api/define` asks it and
  names no language. `batchPacks()` answers every pack whose OCR runs in
  batches.

## OCR

A manga page has no text to tap until OCR reads it. The workstation does that
per pack, with code every pack shares; a pack brings only what is its own.

### What a pack brings

The OCR half (`OcrHalf`, `src/lib/server/ocr/queue.ts`), or `null` for a pack
with no OCR:

| Field      | Answers                                                                   | `ja`                                                      |
| ---------- | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| `mode`     | how its pages are read: `'batch'`, on the timer                           | `'batch'`                                                 |
| `language` | the library's name for the language (tag value, `entries.language`)       | `'japanese'`                                              |
| `matches`  | the SQL a series matches when it is in the language (the applies-to rule) | tagged `language:japanese`, or a folder with `(JA)` in it |
| `runner`   | the runner's name, for the timer's log                                    | `'mokuro'`                                                |
| `read`     | reads a batch folder (`<entry>/0000.jpg`…) into each entry's pages        | one mokuro run over the batch; its `.mokuro` files        |

`read` answers, per entry id, the pages it read as `{ page, blocks }`, a
block in the shared shape (`TextBlock`: its box in fractions of the page,
whether it is vertical, its lines). A chapter it leaves out is marked failed;
a run that throws fails the whole batch.

### What every pack shares

| Piece                                                       | Where                                             |
| ----------------------------------------------------------- | ------------------------------------------------- |
| `TextBlock`, the block under a tap, crop, outlines          | `src/lib/ocr/blocks.ts`                           |
| the series screen's OCR row (`OcrPlace`, `ocrLines`)        | `src/lib/ocr/place.ts`                            |
| which series, the queue, the batch, the place in line       | `src/lib/server/ocr/queue.ts`                     |
| `page_text`, NOT TEXT, UNDO and RESTORE                     | `src/lib/server/ocr/text.ts`                      |
| which pack reads a series                                   | `src/lib/server/ocr/packs.ts`                     |
| the timer and its lock (`ocr.lock`)                         | `scripts/ocr.ts`, `src/lib/server/ocr/timer.ts`   |
| the panel's placement, word cells, the offline lookup queue | `src/lib/languages/panel.ts`, `lookups.ts`        |
| a chapter's text kept on a device                           | `src/lib/cache/device.ts` (by entry, no language) |

**Which series a pack reads.** `series_ocr` (migration 83) holds one row per
series and pack: `1` always, `0` never, and no row means "by the pack's rule".
The shared rule is that override around the pack's `matches`, and only for a
kind read in pages, the override included: a novel is text already, and an
anime, film or show has no pages, so a video series tagged with the language
is never queued, and a row of `1` left on a series whose kind changed reads
nothing (the kinds are asked of the registry's `medium`). Before migration 83 the setting
was one column, `series.ocr`, which only ever meant Japanese: the migration
moved each value to pack `ja`, and took it out of every merge journal too, so
a show merged before it still ungroups.

**Which edition.** In a book folded from several languages
([`EDITIONS.md`](EDITIONS.md)) the pack reads only the edition in its
`language`.

**When two packs would read one series**, the first in the registry's order
reads it (`ocrPackOf`), whichever pack asks, and the later pack's queue
leaves it out (`batchPacks` gives each pack `yieldsTo`, the packs before it),
so only one pack ever queues its chapters (`entries.ocr_at` is one per
chapter, not per pack). With one batch pack nobody can see this rule yet; `tests/language-packs.spec.ts` holds it with a second, fake one.

**The timer** (`scripts/ocr.ts`, [`JAPANESE.md`](JAPANESE.md), "The timer")
names no pack: it takes the lock, asks the registry for every batch pack, and
runs each one's batches in turn, until none waits or the time is up.

**The image reader** gets `ocr: { pack, done, total }` with its page, where
`pack` is the id of the pack that reads the series (null: none), and asks the
device's registry for that pack: its blocks, its NO TEXT YET cell, and the
panel it opens. A series no pack reads shows none of them.

**The series screen's OCR row** is drawn for every series read in pages, from
the place in line of the pack that reads it, or, with none, of the pack that
would (the registry's first): `NOT DETECTED AS JAPANESE` names that pack's
language, and **OCR** switches that pack on for the series.

**A copy kept before migration 83 said `japanese`.** A device keeps a
chapter's reader page and data ([`OFFLINE.md`](OFFLINE.md), "How an entry is
cached"), and a copy made before the migration carried the reader's
`ocr: { japanese, done, total }` with no `pack`. Nothing reads that shape any
more: `readerPackId` (`src/lib/ocr/place.ts`) reads `pack` only. That is safe
because the sweep brings every kept copy to today's shape once per build, or
lets go of one the workstation won't give again (`refreshOldReaders`;
OFFLINE.md, "A copy kept before a release is brought up to date once per
build"). A chapter opened offline therefore has a copy of today's shape or
none.

The series screen never had a copy to read. The service worker keeps no
`__data.json` (SvelteKit sends each `no-store`), and a kept series document
runs its own build's scripts. So `ocrLines` takes today's place only. The
Japanese pack's own `japanese` (`src/lib/languages/ja/ocr.ts`, below) is its
API's word for `reads`, not a fallback. Tested in
`tests/language-packs.spec.ts`, `tests/device-cache.spec.ts`,
`tests/cache-sweep.spec.ts` and `tests/offline-flow.e2e.ts`.

## The Japanese pack

The whole contract, with OCR. Its parts, and where each lives:

| Half        | File                                    | What                                                       |
| ----------- | --------------------------------------- | ---------------------------------------------------------- |
| device      | `src/lib/languages/index.ts` (`ja`)     | kuromoji through kotoba's `tokenize`; the JMdict query     |
| device      | `src/lib/languages/ja/panel.ts`         | JMdict's parts of speech, "描いた ← 描く"                  |
| device      | `src/lib/languages/ja/ocr.ts`           | `LANGUAGE`, and the OCR row in Japanese terms (`japanese`) |
| workstation | `src/lib/server/languages/ja/dict.ts`   | JMdict through kotoba, folded into `Entry`                 |
| workstation | `src/lib/server/languages/ja/ocr.ts`    | the rule, mokuro's run, and the shared calls bound to `ja` |
| workstation | `src/lib/server/languages/ja/mokuro.ts` | mokuro's `.mokuro` format into `{ page, blocks }`          |
| workstation | `src/lib/server/languages/ja/mining.ts` | lookups logged, candidates, SEND to Kumiko                 |

`src/lib/server/languages/ja/ocr.ts` answers the shared calls with the pack
already chosen (`ocrQueue(limit)`, `ocrStatus(id)`, `ocrPlace(id)`,
`setSeriesOcr(id, on)`, `runOcrBatch()`, `storeChapter(id, mokuroPages)`), and
says `japanese` where the shared place says `reads`: that is the pack's own
API, the one the Japanese specs call.

Mining stays Japanese: a card is built from JMdict's own entries
(`lookupJmdict`), and `/words` ranks what was logged with kotoba's Japanese
rules. So **a lookup is logged only from a pack with mining**: `mining` on both
registries, today `ja` alone. The panel sends its pack's id with each tap to
`POST /api/lookups`, and for a pack without mining it posts nothing and queues
nothing offline, and its footer says `NOT LOGGED · NO MINING IN ENGLISH`. The
workstation refuses one sent anyway (`logLookup` asks `minesFor`), answering
200 with `logged: false` as incognito does, so a device's offline queue drops
it rather than resending it. A body with no `pack` is `ja`'s: what devices
queued offline, and older bundles sent, before the panel named one. An
English word looked up before this rule is still on `/words`, with no
meaning.

## The English pack

### Words, without a model

`src/lib/languages/en.ts`. A word is letters with apostrophes and hyphens inside
it (`don't`, `well-known`, `1990s`); everything between two words is punctuation,
drawn muted and never looked up. There is no tokenizer dependency, which is the
whole point: English does not need kuromoji's twelve dictionaries, and a pack
should not carry a model it does not use.

### Inflections, without a lemmatiser

`gave` is `give`, `mice` is `mouse`. Two mechanisms, in this order:

1. **The pack's `forms` table.** Wiktionary lists every form of a word, regular
   and irregular, and `scripts/pack-en.ts` keeps them. No suffix stripper is
   maintained by hand, and no language model guesses.
2. **Wiktionary's own pointer entries.** It writes one entry per inflected form
   whose entire content is "simple past of give" (`form_of`). The lookup follows
   that pointer to the lemma's real senses instead of printing it — otherwise
   the answer to "gave" would be a sentence about grammar.

An entry that is a word in its own right always wins: `saw` is the tool, not the
past of `see` (the forms table only answers when nothing else does).

### Phrases

`define` tries the longest span first, so `give up` beats `give`. The client
passes the text after the tap (`after`), and the server reads up to two words
into it — `lookahead` — because the client should not hold a phrase list. When a
phrase answers, the single word inside it is returned after it, since a reader
may have tapped only part of it.

### Sense order

Wiktionary's order, with `archaic`, `obsolete`, `rare` and `dated` senses pushed
under the rest, and identical glosses collapsed. That is **not** a frequency
ranking, and it shows: `look after` answers with "to follow with the eyes"
before "to take care of", because Wiktionary lists it that way. Nothing in the
data says which sense a reader means, and guessing would be worse than listing.

## The data pack

Built from [kaikki.org](https://kaikki.org/dictionary/English/)'s English
Wiktionary extract — the same Wiktionary text already parsed into JSON, under the
same licence, with the forms and phrase entries this pack needs already in it.

```sh
yarn run pack:en --in <English.jsonl.gz> --out <en-wiktionary.db>
yarn run pack:en:check                          # what it answers, and in what language
```

Measured on one extract:

|            |                                                            |
| ---------- | ---------------------------------------------------------- |
| source     | `kaikki.org-dictionary-English.jsonl.gz`, 534 MB           |
| build      | 75–95 s, 264–297 MB out                                    |
| contents   | 1,497,827 entries · 1,793,712 senses · 970,275 forms       |
| lookup     | 818/818 words · 48/48 inflections · 24/24 phrases answered |
| PT glosses | 39% of a word's senses, 32% of a form's, 27% of a phrase's |

The last row is the honest one: PT-BR definitions exist for a minority of senses,
which is why a sense without one shows the English line rather than nothing.

The build writes beside the target and renames at the end, so a reader sees
either the old pack or the new one, never half of either.

### Where it lives

`TSUNDOKU_HOME/packs/en-wiktionary.db` (`PACK_DIR` overrides the folder,
`TSUNDOKU_EN_PACK` the file). The path is read lazily and the database opened
read-only, as JMdict is: a missing pack means "no definitions", never a reader
that will not open. The app doesn't download packs: one is placed there by
hand.

## Adding a language

1. A `segment` for the device (`src/lib/languages/<id>.ts`, or a folder
   `src/lib/languages/<id>/` as Japanese has) and a `define` for the
   workstation (`src/lib/server/languages/<id>.ts`), both answering the
   contract's shapes, and the pack's id in `PackId`.
2. An entry in both registries, in the same place in their order.
3. A pack builder under `scripts/`, with the licence it is under written in the
   entry's `source`.
4. A test with a fixture pack, and a `pack:<id>:check` with the numbers it was
   measured at.

For OCR as well:

5. An OCR half on the workstation's entry: the library's name for the
   language, the SQL a series in it matches, and a runner that reads a batch
   folder into `{ page, blocks }` per entry (a stand-in runner in its test, as
   `tests/ocr-db.spec.ts` has for mokuro), and `ocr: 'batch'` on the device's
   entry. The timer, the queue, the store, NOT TEXT, the reader and the series
   screen need nothing more.
6. A pack placed after Japanese in the registry reads only the series
   Japanese's rule does not take; say in the pack's doc which series those
   are.

## In the reader

`LookupPanel.svelte` takes a **pack**, not a language: it asks the pack to split
the block, sets the words in the pack's face and size (Plex Sans JP 30px for
Japanese, Plex Sans 24px for English), draws whatever ruby that language has, and
renders one normalised entry with its source and licence line under it. `packFor(locale)` picks the pack from the
book's language, and a language with none shows no LOOK UP rather than a panel
that answers nothing.

**The gesture is one, not one per language.** In a book, a long press selects
the word and raises the reader's bar, and LOOK UP on that bar opens the panel —
English and Japanese alike. A manga keeps the tap: a page has no text to select.

## Limits

- **A pack is placed by hand.** The app doesn't download one, and Browse has
  no dictionary tab.
- **No OCR** for a language other than Japanese (English's OCR half is
  `null`), so a manga in English has no LOOK UP; and **no mining** for a
  language other than Japanese (English's `mining` is false), so an English
  lookup is not logged and never reaches `/words`.
- **OCR runs only in batches on the workstation.** The contract has no other
  `mode`; a pack whose OCR would run on the device is not something it says.
