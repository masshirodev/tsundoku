# Sending to other services

Three parts of tsundoku send what happens here to a service elsewhere:
**Tracking** (`src/lib/server/tracking.ts`) to AniList and MAL,
**Ranobe** (`flush` in `src/lib/server/ranobe.ts`), and **mining**
(`flushPending` in `src/lib/server/languages/ja/mining.ts`) to Kumiko. Each
keeps its own loop, its own SQL and its own words for a failure, and all
three follow one set of rules, kept in one small module,
`src/lib/server/outbound.ts`, whose line comes from `src/lib/in-line.ts`.
This page is those rules. What each sender
sends, and when, is its own document's: [`TRACKING.md`](TRACKING.md)
("Sending"), [`RANOBE.md`](RANOBE.md) ("Sending") and
[`JAPANESE.md`](JAPANESE.md) ("Kumiko").

## One at a time

`inLine(key, run)` runs one pass at a time under a key: a pass asked for
while another is out waits for it, whether that one ends in an answer or an
error, and then runs on its own, over what is still waiting. So two chapters
finished quickly reach the catalogue in order, and SEND and RETRY pressed
together post a word once. The key's entry goes once its last pass settles.

The rule lives in `src/lib/in-line.ts`, which imports nothing, so the server
(under Vite and under the scripts' `node --experimental-strip-types`), the
browser, the web build's plain JS in `web/` (which imports it by path, with its
extension, and which the web build's Vite bundles) and the fetcher extension
(its own Vite build, typed by `tsc -p fetcher/tsconfig.json`) can all take it:
`makeLine()` makes a line, each with a map of its own, and each adopter makes
its own line. A line's `size()`
counts the keys with something in line, for specs and for the fetcher's
`pending`, and its `settled()` waits for every key's tail in line when it is
called (a snapshot: a run put in line after the call is not waited for), never
rejects, and answers at once on an empty line, for OPDS progress'
`progressSettled` in the specs. `inLine` and `isInLine` are the senders' line, in `outbound.ts`;
the device's outbox and AniList's chain make theirs (below). One line each,
not one map for all: the Node server's bundle holds the senders and the
outbox together, and a key is one line's business.

| Sender   | Key             | Why that wide                                                                        |
| -------- | --------------- | ------------------------------------------------------------------------------------ |
| Tracking | `tracking:<id>` | One series at a time; a rating waits behind a chapter's send of the same series too. |
| Ranobe   | `ranobe`        | One flush at a time: a flush sends every unit and work that differs.                 |
| Mining   | `kumiko`        | One pass at a time: a pass sends every approved word.                                |

A pass asked for during another is a pass of its own, not the first one's
answer: the words SEND has just approved go in it.

**Never wait on your own key.** A pass that waits on another `inLine` under
its own key waits forever: that one starts only once this one ends. Nothing
refuses it (no async context works in all three editions), so each caller is
written not to: `sendSeries` never calls `sendPending`, and nothing inside a
flush or a pass calls `flush` or `flushPending`. `tests/in-line.spec.ts`
pins it.

The device has the same rule for its own queue: the outbox's `serial`
(`src/lib/cache/outbox.ts`, [`OFFLINE.md`](OFFLINE.md)) is a line of the
same module, keyed by the item, so a take-back and the write replacing it in
one tick never race.

AniList is the one exception, and on purpose: every AniList call, a send or
the links pass, goes through one chain of its own in `catalogue.ts`, a line
of the same module under one key for every call, 2.1 s apart, for its rate
limit ([`LINKS.md`](LINKS.md)). A tracking pass waits in its series' line
and then in AniList's chain: two lines. The one key is also what makes the
calls queued behind a long 429 reach AniList one at a time, so one request
asks again after the quiet hour ("A 429", below).

**Lines that are not sends.** The module serves one-at-a-time rules that
send nothing too, and this section names every line it makes, so a new one
is added here. Each is its own module's line, made with `makeLine()` and
never shared, and each keeps the name its callers and the other docs use:

| Line         | Module                            | Key                    | Why                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inLane`     | `src/lib/server/engine/client.ts` | the extension's handle | One call at a time into each extension: the engine serialises one extension's calls anyway (a source keeps its cursors on the instance), so more would only wait in its threads, not here in our order.                                                                                              |
| `inTurn`     | `src/lib/server/archive/cache.ts` | one key, `comics`      | One unpack, page draw or encrypted PDF's measure at a time ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A PDF"): a scan's covers never unpack beside the comic being opened, and pdf.js, which holds one document at a time, never drops one mid-load for another.                                    |
| `inTurn`     | `src/lib/server/media/turn.ts`    | one key, `media`       | One media job at a time in a tab, an episode kept, a sheet of its frames drawn or a picture taken: each holds a decoder or megabytes of slices ([`PARITY.md`](PARITY.md) measured a sheet alone at 1.5 to 1.7 GB). Its own line, not the comics': an unpack never waits behind an episode.           |
| `line`       | `src/lib/server/dupes.ts`         | one key, `carry-out`   | One carrying-out of the duplicates review's decisions at a time ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md)): two at once would move one book's files twice. What waits is read and marked as being carried out before the line, so two calls never carry the same pair.                             |
| `KeyedQueue` | `src/lib/fetcher/schedule.ts`     | method and URL         | One request at a time to the same URL with the same method, in the fetcher extension: two in flight would each match the other's session rule ([`WEB-EDITION.md`](WEB-EDITION.md), "Session rules"). The line is each queue's own, one per service, not the module's, and `pending` is its `size()`. |
| `sending`    | `src/lib/server/opds/progress.ts` | the book's entry       | One progress send per book at a time to Komga or Kavita ([`OPDS.md`](OPDS.md), "Progress sent back"): each goes once the one before has settled, so a page on its way never lands after the finish. A failed send is a warning inside the run; the specs wait through `settled()`.                   |
| `pageTurn`   | `src/lib/server/novels/solver.ts` | the page's host        | One page per host at a time in the solver's browser ([`NOVELS.md`](NOVELS.md), "A check bound to the browser"): a plugin firing ten requests must not start ten browsers. A failure is an error answer inside the run. The join `pageAsked` beside it is no line: it answers the same request once.  |
| `refresh`    | `web/phone-files.js`              | one key, `files`       | One list of THIS PHONE's own downloads from the app at a time ([`OFFLINE.md`](OFFLINE.md), "Downloaded on this phone"), in order, so an older list never lands over a newer, and a refused one frees the next. Its asking again after a removal is the run's own loop. Each mount's own line.        |
| `turn`       | `web/plugin-host.js`              | the plugin's file      | One call at a time per plugin in the browser's host ([`NOVELS.md`](NOVELS.md), "The browser host"): a request can't say which call it serves. The count of asks and the idle stop stay the host's own, and an ask that waited behind a `stop()` fails in its turn. Each host's own line.             |

**A tick during a pass does nothing.** The two timers, the relation cache's
(`fillLoop`, `relations-fill.ts`) and TMDB's (`tmdbFillLoop`, `tmdb-fill.ts`),
guard their pass with `skipIfBusy(run)`, beside `makeLine` in
`src/lib/in-line.ts`: a call made while its run is out settles at once with
nothing, and is never queued, since the next tick comes anyway. The run
starts in the caller's own turn, a throw frees the next call and reaches the
call that started it, and each guarded function keeps its own state, so one
loop's pass never makes another skip.

**A KEEP during a cut waits in the clip lane's queue.** The lane (`pump` in
`src/lib/server/highlights/clips.ts`, [`HIGHLIGHTS.md`](HIGHLIGHTS.md),
"Clips") is a drain: KEEP pushes a job and calls `pump()`, and one drain at a
time empties the queue, looking at it again after each job, so a call made
while one drains starts nothing and the drain takes the job. It takes
`drain(run, more)` from the same module, `skipIfBusy` with a look again,
because `skipIfBusy` alone would strand a job: its mark is cleared a
microtask after the run settles, not in the run's last step, so a job pushed
in between, after the drain's last look, is skipped by its own call and
waits until the next KEEP. So once a run that ran has settled and the mark is
clear, `more()` (here: is anything queued?) is asked, and the drain goes
again if so. A skipped call never asks, or it would spin while a cut takes
seconds. A run that throws hands its error to the call that ran it, frees
the mark and does not look again: the lane's jobs catch their own failures,
so a throw out of the drain is a bug, and the next KEEP drains what is left.
The timers want no look again: their next tick comes anyway.

**Two are kept apart, on purpose: their rule is not this one.**
`src/lib/serial-saves.ts` runs one save at a time per field, but the last tap
wins: a save whose turn comes after a newer tap is queued is not sent at all
([`SERIES.md`](SERIES.md), "FAV and the rating"). MOVE's `inTurn`
(`src/routes/series/[id]/move/access.server.ts`) runs one compare at a time
per source, but an ask that waited answers `DROPPED` when a newer pick of the
same series from the same source is queued behind it ([`MOVE.md`](MOVE.md),
"Picks take turns"). A line runs every run it is handed; each of these skips
some, so each keeps its own chain.

## Two kinds of key

- **The row a send is for:** tracking's series, season, part and catalogue;
  Ranobe's unit or work; mining's word. The write on the way back finds the
  row by it.
- **The `idempotency-key` header:** only a POST that makes something needs
  one, so asking again after a timeout that did land makes nothing twice.
  Kumiko's note goes with `wordKey` (a hash of the deck and the word: ASCII,
  as a header must be, and the same on every pass, never the time of the
  send). AniList's `SaveMediaListEntry`, MAL's `PATCH my_list_status`, and
  Ranobe's reads (`POST /me/reads`, a set by unit), unreads and
  `PUT /me/library/{work}` (with its `rev`) are safe to repeat as they are,
  and go with none: neither service's code is here to say how it would read
  one.

## The write on the way back

**A success writes what the service now holds; any other write is made only
on a row that still holds what went.** `stillHolds(row, columns)` builds that
condition: each column `IS` what went (`IS`, since a value can be NULL), the
values and not only a time, because two wants can share a millisecond. A want
made while a send was out then stays, for its own send, and an older send's
failure never marks a newer want failed.

| Sender        | What the service holds, written on success          | Guarded by `stillHolds`                                                   |
| ------------- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| Tracking      | `tracker_state` / `season_tracker_state`: what went | the want's `DELETE` and its failure: `wanted_at`, progress, status, score |
| Ranobe, reads | `sent_at` (a read there, or none after an unread)   | the failure: `read_at`                                                    |
| Ranobe, works | —                                                   | `sent_at` and the failure: rating, favourite                              |
| Mining        | `status = 'sent'` and the note's id                 | the refusal (`failed_at`, `error`): `status`, `decided_at`                |

A Ranobe unit's `sent_at` says what Ranobe holds, not what was wanted, so its
success is not guarded: a MARK UNREAD made while the read was out is taken
back in the same flush, and a MARK READ made while the unread was out goes
with the next. A word Kumiko made a note of is `sent` even if a NO was given
while it went: Kumiko holds the note. A word Kumiko refused is marked so only
while its row still says the `pending` decision that went: a ✓ given again or
a ✕ while the POST was out rewrites `decided_at`, and the old refusal does not
land on the reader's newer word.

## A failure: set aside, or stop

`stopsThePass(status)` tells a failure that is the service's from one that is
the row's, for mining. **The pass stops** when the service did not answer (a
thrown fetch, a timeout), answered with a server error (5xx), refused the
token (401, 403) or asked to be asked less (429): every row after it would
fail the same way, and they wait for the next pass. **Any other answer is
about the row:** it is set aside, with why, and the pass goes on.

**Ranobe's flush keeps a rule of its own** (`endsTheFlush`, in
`src/lib/server/ranobe.ts`): it stops on no answer (a thrown fetch, a timeout,
the switch, a 429 past the cap or a second one), on the token (a 401 or a 403)
and on the rate (429), and **a 5xx is the row's**. So is a throw of tsundoku's
own, such as binding what Ranobe sent for one work. A row Ranobe keeps
answering 500 for is set aside with RANOBE DID NOT ANSWER, and the unreads and
works after it still go. The difference is what the next pass does with a
set-aside row (below): Ranobe asks it again with the next flush, so a row's
5xx costs one more ask and holds nothing behind it, while mining remembers
what it sets aside, and a Kumiko outage answered with 5xx would set every
approved word aside for good. During a real Ranobe outage that answers 5xx,
every waiting row is asked once a flush (a work once too: its GET fails before
the PUT), where before only the first was; what waits is few unreads and
works, and reads go 500 to a request.

Ranobe takes reads 500 at a time, all or nothing, so a refused batch is set
aside whole, or only the reads it names (`invalid_field`), and the batch is
never split into single posts. A batch answered with a 5xx names no read, so
it is set aside whole and the next batch goes.

What the next pass does with a row set aside differs. Tracking and Ranobe try
it again with their next pass (Tracking's comes with the next read or TRY
AGAIN, Ranobe's with the next flush); mining remembers a word Kumiko refused and asks
it no more until the reader's next ✓ or ✕ on it
([`JAPANESE.md`](JAPANESE.md), "Kumiko"), since a refusal of the same note
would only come back.

Tracking keeps its own rule: each of a series' targets is a different
catalogue, so one failing says nothing of the next. Each sender says a
failure in its own words (Tracking's DID NOT ANSWER, SIGN-IN EXPIRED,
REFUSED IT; Ranobe's `why()`, where a 5xx is RANOBE DID NOT ANSWER and any
other refusal RANOBE REFUSED IT); those are each screen's, not the module's.

## A 429

`retryAfter(header, fallback)` reads `Retry-After` in both of RFC 9110's
forms, seconds (`120`) and an HTTP-date; a date already past is no wait, and a
missing or unreadable header is the caller's default (AniList 60 s, Ranobe
10 s). A date that does not exist (31 Feb, 24:00:00, second 60, a leap second
among them) is unreadable too, and takes the default: `Date.parse` would roll
it to another day rather than refuse it. The weekday is not checked. **It is
waited out up to a minute** (`RETRY_AFTER_CAP_S`), AniList's degraded limit
being 30 requests a minute. Longer is not waited at all: the service did not
answer. A wait clipped to the cap would only ask again too early, and the
screen says DID NOT ANSWER either way.

| Sender  | A 429                                                                                                                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AniList | Waited out in its chain, up to three tries; longer than the cap is unreachable at once, and so is every call until then, for an hour at most, said in one log line. Then one request asks again for every call waiting. |
| Ranobe  | Waited out once; longer, or a second 429, is RANOBE DID NOT ANSWER.                                                                                                                                                     |
| MAL     | Not waited: MAL DID NOT ANSWER, sent again with the next chapter or TRY AGAIN.                                                                                                                                          |
| Kumiko  | Not waited: the pass stops, and RETRY sends the rest.                                                                                                                                                                   |

MAL and Kumiko don't call `retryAfter`: they don't wait. A wait inside a
tracking send would hold the series' line, and the TRACKING sheet's request
with it; tracker sends retry only on the next read or TRY AGAIN, on purpose
([`SHARED-MACHINERY-AUDIT.md`](SHARED-MACHINERY-AUDIT.md), "Separate on
purpose").

## Tests

`tests/in-line.spec.ts` (the line alone: order, a throw, two keys, a key
forgotten, re-entry, the count of keys, `settled` over every key's tail, a
throw included, and only over what was in line when it was called, two lines
apart, `skipIfBusy`, and
`drain`: a job pushed at each of eleven microtask turns after the run before
it settles is drained, a call during a drain starts nothing and asks nothing,
and a throw frees it),
`tests/outbound.spec.ts` (the senders' own line, `stillHolds`,
`stopsThePass`, `retryAfter`'s forms, impossible dates and cap), and each
sender's own:
`tests/tracking-db.spec.ts`, `tests/season-tracking-db.spec.ts`,
`tests/ranobe-db.spec.ts`, `tests/mining-db.spec.ts`, and
`tests/catalogue-db.spec.ts` for AniList's 429.

Each line that is not a send has a case that turns red when its line runs
the job at once: `inLane` in `tests/engine-client.spec.ts` ('runs one call
at a time per extension, and extensions side by side', with 'keeps the lane
moving after a call fails' for a failed call); the comics' `inTurn` in
`tests/archive.spec.ts` ('in a tab, measures one encrypted PDF at a time,
and two scans at once each read every page' and '… only once a page being
drawn is done, and both read', with 'leaves nothing of an unpack that
failed, and says why as it was said' for a failed job); the media jobs'
`inTurn` in `tests/web-media.spec.ts` ('the media jobs’ turn': three jobs,
the first held, the second failing); the duplicates' `line` in
`tests/dupes-many-db.spec.ts` ('one carrying-out at a time': three
carry-outs, the first held, the second's delete failing); `KeyedQueue` in
`tests/fetcher-schedule.spec.ts` ('runs tasks with one key in turn, and
others at once', with 'keeps two queues apart: the same key on two queues
runs at once' for the line being each queue's own); OPDS progress' `sending`
in `tests/opds-progress-db.spec.ts` ('a page still on its way is let land
before the finish is sent'); the solver's `pageTurn` in
`tests/novel-solver.spec.ts` ('fetches one page per host at a time, answers
the same request once, and lets two hosts run together', with 'asks again for
the same request made as its answer lands: a request is joined only while
under way' for the join `pageAsked` forgotten before its askers resume);
THIS PHONE's `refresh` in `tests/web/phone-files.spec.ts` ('a list asked for
while an older one is out is asked after it lands, so the older never lands
last', with 'a list the app refuses frees the one waiting behind it, which
lands' for a refused list, red with a tail that does not catch); the plugin
host's `turn` in `tests/web/plugin-host.spec.ts` ('starts a call’s clock when
it is sent, not while it waits behind another', red with the turn made a
pass-through, as are 'ends one that loops in a call; its own next call runs in
a new worker' and 'stop() fails what one plugin was asked, running and
waiting, and leaves the rest'). The clip lane's drain
is held in `tests/highlights-clips-db.spec.ts` ('a KEEP of another range
waits while the one before it is cut, and goes once it is done'), red with
no guard; its look again is held by `in-line.spec`'s sweep, red with
`skipIfBusy` alone.
