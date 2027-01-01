# Shared machinery audit

What each part of tsundoku built for itself that should be one shared piece, and the bugs the
differences let in. The owner asked for it on 2026-12-20: after so many features, several
systems do the same job their own way, the problem Kumiko had (Kumiko's
`doc/SHARED-MACHINERY-AUDIT.md` is the method this copies).

It was a read-only pass in three parts, done side by side on `main` at a36694b5:

- background work and delivery;
- data and access rules on the server;
- the screens and the request plumbing around them.

The coordinator checked the strongest claims against the code before filing anything. Each
finding is a card on the tsundoku board under the `Shared machinery` label, named below.

**The pattern, in one sentence:** the shared piece usually exists already, most often in the
newest feature, and the older code beside it never adopted it. Examples:

- The highlights queue says it is "the mechanism for any like it", and reading progress still
  runs its own older queue.
- `readerCopy` guarded what the device may cache, and one of the three cache writers called it
  (one module per bucket since c1507: every keep pass goes through `buckets/base.ts`, whose
  `readerCopy` is the one check before any reader page is put, and the service worker keeps
  only screens).
- `refreshInBackground` states the rule for a poll, and four polls bypass it.
- Ranobe's sender runs one pass at a time and marks a row sent only if it still wants what went;
  the AniList and MAL sender does neither.
- `ClipNoteSheet` keeps a note whose save failed; the two older note sheets throw it away.
- The series page's `target()` refuses a hidden series; two routes beside it never call it.

So most of the work is adoption, not invention.

## Bugs to fix now

These are bugs today, whatever happens to the families below. All are in To Do.

| Card  | What is wrong                                                                                                                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| c1494 | **Hidden series leak.** `/read/<entry>/download` returns a hidden series' title with reveal off, and the series page's three KEEP OFFLINE actions skip `target()`.     |
| c1495 | HIDE leaves a source listed for up to a minute (a cache HIDE never clears); `/words` marks a public book HIDDEN; TAKE THE N OUT deletes hidden series with reveal off. |
| c1496 | Reading time is counted twice with two tabs open; an event can be lost when the workstation stalls; stored events wait until the next read.                            |
| c1497 | A novel's EPUB is never freed from the device cache; book and episode caching can store a redirect or sign-in page as the offline reader.                              |
| c1498 | AniList and MAL sends can land out of order and erase a newer failure; WORDS to Kumiko can make duplicate notes and stops at one refused word.                         |
| c1499 | The episode lane, and the chapter worker on a computer, spend their tries while the engine restarts.                                                                   |
| c1500 | Four polls cancel the person's taps (bare `invalidateAll`).                                                                                                            |
| c1501 | A highlight's note is lost when its sheet is closed after a failed save.                                                                                               |
| c1502 | On the self-hosted app, an episode watched offline loses its FINISH and its watch time.                                                                                |
| c1503 | Small screen bugs: "ANSWERED 4 MIN AGO AGO", SEPT, a failed UNDO hides UNDO, COPY throws over http, an EXPORT no key closes, mixed number formats, and five more.      |
| c1504 | SETTINGS lays itself out in script, so every device's first paint is the tablet layout.                                                                                |

c1494 is first: hiding is the library's privacy promise (`doc/PRIVACY.md`).

## The owner's suspects

- **Three write queues on the device: confirmed, and the third is worse than expected.**
  Reading progress waits in `localStorage` (`cache/pending.ts`), highlights in IndexedDB
  (`cache/pending-highlights.ts`, the complete one), and rating, FAV and cover saves in memory
  only (`saves.svelte.ts`), lost on reload. c1486 would add a fourth.
- **Three device caches with their own rules: confirmed**, plus a fourth bucket,
  `tsundoku-screens`. Keeping the buckets apart is deliberate (`doc/OFFLINE.md`); the rules each
  rebuilt are not, and c1497 comes from that.
- **The hidden and reveal rule applied again screen by screen: half right.** The _definition_ is
  written once (`src/lib/server/visibility.ts`, about 142 uses in 60 files), and only one copy
  drifted (`/words`). The _enforcement_ is not shared: every route writes its own "404 unless the
  viewer may see this", about 9 places filter in JavaScript after the SQL, and two routes left
  the check out (c1494).
- **The per-edition stand-ins: mostly not a problem.** The web and Android stand-ins
  (`web/*.js`) replace Node and the platform (SQLite, fs, sharp, crypto); the server's SQL and
  rules run unchanged in every edition (`doc/WEB-EDITION.md`, "The stand-ins"), held by
  `tests/web-edition.spec.ts`. The real duplication is between two server modules serving the
  web edition: the picked folder (`import/picked.ts`) and the cloud source (`import/cloud.ts`),
  which share `UNDER_SQL` word for word and a duplicated record query.

## Background work and delivery

- **Writes that wait** (c1505). Three device queues with different storage, retry, timeout, tab
  locking and answer rules: reading keeps 401, 403, 408 and 429; highlights refuse 408 and 429
  for good. `pending-highlights.ts` is the template; one device outbox replaces all three, and
  **c1486 waits on it**, so it does not become a fourth.
- **Sending to other services** (c1508). Five tables and three send loops (Tracking, Ranobe,
  mining). Ranobe's `flush` is the template. About nine retry schedules; AniList waited out
  `Retry-After` uncapped, three times, holding every AniList call (since c1508 up to a minute,
  `RETRY_AFTER_CAP_S`, in its chain and three tries at most, and a longer one leaves AniList
  unasked for an hour at most since c1604, said once in the log; the senders share
  `src/lib/server/outbound.ts`, [`SENDING.md`](SENDING.md)); six "one at a time" chains. The
  head has one rule for them: ten lines made with `makeLine` in `src/lib/in-line.ts` (since
  c1605 and c1867; [`SENDING.md`](SENDING.md), "One at a time", names each), the relations and
  TMDB timers guarded by its `skipIfBusy`, and the clip lane drained by its `drain`.
  `serial-saves.ts` and MOVE's `inTurn` keep a rule of their own on purpose (below). Still
  their own, in the web build's plain JS: `web/phone-files.js`' `refresh`, a copy of the line's
  rule under one key, and `web/plugin-host.js`' turn per plugin, the rule with a count of asks
  beside it and a stop that fails what waited. And the anime pictures', sprites' and skip
  marks' queues (`src/lib/server/anime/`) each drain behind a `draining` flag of their own.
- **Downloads** (c1509). Four worker loops around a well-shared `engine/queue.ts`, with
  different no-try waits, recovery and start and stop guards. The OPDS keep keeps its jobs in
  memory (no limit, no retry, gone at a restart) and its own room check keeps no reserve. Android
  retries four times against the server's three. At least seven `.partial` writers and two
  start-up sweeps. The tab's download fetch has no timeout.
- **Device caches** (c1507). "May this answer be stored" four ways, "already kept" three ways,
  "which files belong to an entry" three ways, bucket names typed two or three times each, and
  the hidden and incognito refusal checked by each caller instead of by `device.ts`.
- **Requests and polls** (c1510). No fetch wrapper (134 raw `fetch(` calls, about 12 local
  helpers), timeouts chosen per call and missing in delivery paths, about 20 polling loops of
  which two pause in a hidden tab.

## Data and access on the server

- **One visibility guard** (c1506): `visibleSeries` and `visibleEntry`, one route guard lifted
  from `target()`, the JavaScript post-filters moved into SQL, the eight hand-written copies in
  migration triggers built from `HIDDEN_SQL`, and a spec that fails on an `[id]` route that does
  not call the guard. `report.ts`'s scrub is narrower than the other hidden rules and goes with
  it.
- **Taking a series out** (c1511). Ten paths delete series rows, each with its own side effects;
  only one deletes the cover file, and ids are reused. Three lists of "what the reader made of
  it". UNDO carries a claim of what it undoes only in Works.
- **Kind checks** (c1514). 33 literal checks outside `kinds.ts`; movies and shows read manga's
  cover wording because `coverLines` asks `kind === 'anime'`. A Hentoid rating is clamped where
  `doc/RATINGS.md` refuses it.
- **Words for numbers and dates** (c1512). Eleven byte formatters (decimal and binary), five
  `MONTHS` arrays, five relative-time helpers, five number formatters beside `num()`, local and
  UTC day keys, five title normalisers, and list searches that don't fold accents.
- Healthy already: LIKE escaping (`likePattern`, every user LIKE has `ESCAPE`), ratings outside
  the Hentoid plan, and the SQL and JavaScript filters (`filterClause`, `matches`), which agree.

## Screens

- **Kit parts drawn again** (c1513, a small design pass first). About 14 overlays beside `Sheet`
  (two open overlays both close on one Escape), 25 bands beside `Band`, 25 bars beside
  `ProgressBar`, 83 section labels beside `SectionLabel`, and more; 37 colour literals beside
  their tokens.
- **Saving a note** (c1501): three copies, one right.
- **Device layout in script** (c1504): SETTINGS, the touch query typed three times, grid columns
  computed in script.
- Healthy already: confirms (no browser `confirm()` or `prompt()`; everything is on
  `ConfirmSheet` or `Sheet`), drag to reorder (none: reordering is by tapping, so touch works),
  leave guards (one real one), and the server-unreachable wording (`web/words.ts`, held by
  `tests/web/words.spec.ts`).

## Separate on purpose: don't propose merging these

- **Background work:**
  - The browser cache and the phone's kept files (`doc/OFFLINE.md`, "Kept on the phone").
  - `tsundoku-episodes` with its own 3 GB budget, so anime never pushes chapters out.
  - `/api/cache/gone` (hidden or deleted) beside `/api/keep/hidden` (hidden only).
  - `download_queue` beside the phone's `keep.json`: two records, an owner per fact.
  - The tab's download line runs behind everything the reader asks for.
  - Novels download a batch per series into one book.
  - One AniList chain for everything, for AniList's rate limit.
  - `serial-saves.ts` (the last tap wins) and MOVE's `inTurn` (a newer pick of the same series
    drops a waiting ask) beside the lines of `src/lib/in-line.ts`: each skips some runs, which a
    line never does (`doc/SENDING.md`, "One at a time").
  - Systemd timers for OCR, sync and backups (`doc/SYNC.md`).
  - The sweep drops the whole `tsundoku-screens` bucket.
  - A timer and an `AbortController` instead of `AbortSignal.timeout`, for old TV WebViews: a
    reason to share that helper, not to keep copies of it.
  - Tracker sends retry only on the next read or TRY AGAIN (`doc/TRACKING.md`).
- **Data:**
  - `highlights.hidden` is a stored flag that outlives the series (`doc/HIGHLIGHTS.md`).
  - `keep.ts` always uses `VISIBLE_SQL`: a phone never keeps a hidden series.
  - The library file's own uncached source count, so it is never stale.
  - REMOVE takes the whole folder, hidden series included (`picked.ts`).
  - Hidden series' AniList ids are sent (`doc/PRIVACY.md`, "What leaves the box").
  - `surroundings.ts` reads TMDB dates in UTC.
  - The web stand-ins sit at the platform level.
  - Kind peculiarities listed in `doc/KINDS.md`.
- **Screens:**
  - The readers draw their own chrome, bands and dark sheets (`doc/READER.md`).
  - `ReaderPageMenu` is a copy of `PageMenu` with a HIGHLIGHT row.
  - `ClipNoteSheet` is copied rather than shared (`doc/HIGHLIGHTS.md`); the copies drifting apart
    is not on purpose.
  - `Banner` beside `Band`.
  - Only rating, FAV and a chosen cover keep a failed save (`doc/WAITING.md`).
  - `offline.online` and `offline.serverOut` are two questions (`doc/OFFLINE.md`).
  - Components keep their own `:active` press styles, for the time before hydration.
  - `FilterPanel`, `ExtFilter` and `NewShelfSheet` work without script.
  - English dates on untranslated screens (`doc/I18N.md`, Limits); SEPT is not covered by that.

## Order

1. **The bugs**, the privacy ones first: c1494, then c1495. Then the ones that lose what the
   person did: c1501, c1496, c1502, c1497. Then c1498, c1499, c1500, c1503, c1504.
2. **The device outbox** (c1505), before c1486 adds any write that waits.
3. **The visibility guard** (c1506), so the next route cannot repeat c1494.
4. **The worker shell** (c1509), the outbound helper (c1508) and the device cache modules
   (c1507), each after its bug card.
5. **Taking a series out** (c1511), kinds (c1514), formatting (c1512), requests and polls
   (c1510), and the kit (c1513), as each screen is next touched.

## When adding something new

Before building any of these, look for the shared one first:

- a write that waits for the workstation, a retry, a timeout or a poll;
- a "may the viewer see this series" check;
- a device cache rule, a download loop or a send to another service;
- a sheet, a band, a note draft, a size, a date or a "time ago".

The card for its family says where the shared piece is, or that it does not exist yet. A new
copy beside a shared piece is what this audit found everywhere.
