# Privacy: incognito, leaving the app, and the fingerprint gate

These three extend reveal ([`LIBRARY.md`](LIBRARY.md), "Hidden means hidden").
The last two sections say what an import reports and what leaves the box for
AniList on its own.

A library saved to a file with reveal off holds no hidden series and nothing that
exists only because of one ([`LIBRARY-FILE.md`](LIBRARY-FILE.md), "The hidden rule").

## Incognito

Reading that leaves no trace: no progress, no log row, no history, nothing in
CONTINUE. **The row is never written.** It isn't written and then hidden.

- **Turned on by typing `/incognito`** in any top search bar
  ([`BROWSE.md`](BROWSE.md), "Commands in every top search bar"), like
  `/reveal`. It's a
  separate command, not part of reveal. If it came on with reveal, hidden
  books could never be read or be in progress, and the series-of-books screen
  depends on both. Hiding already keeps a hidden book's traces out of view:
  CONTINUE and history drop hidden series while reveal is off.
- **Where it's enforced:** `POST /api/reading` is the reader's one progress
  call. While the `tsundoku_incognito` cookie is set, it answers
  `{ saved: false }` and never reaches `recordReading()`. The guarantee lives
  on the server, where the reader can't forget it. The reader shows NOT SAVED
  from that answer.
- **A reader opened incognito sends nothing at all**. The cookie alone
  is not enough: END pressed in another tab ends incognito while the reader
  that opened with it keeps running, so a page still settling, a finish or
  the close on the way out would reach the server with no cookie and be
  written as ordinary reading. The image reader, the text reader and the
  player each check what they opened with (`data.incognito`) before every
  `POST /api/reading`; the server's answer is the second line, not the only
  one. `tests/privacy-flow.e2e.ts` reads one of each in incognito, presses END
  in another tab, and checks the log and `last_opened_at` are where they were.
- **What still saves:** rating and FAV. They're deliberate edits, not traces.
  MARK READ still saves too, for the same reason.
- **How it shows:** outside the reader, a panel band reads **INCOGNITO ·
  NOTHING SAVED** with END. Dashed is Index's "not stored yet"; magenta stays
  reveal's. In the reader ([`READER.md`](READER.md)), a 2px dashed rule runs along the top
  edge, with an INCOGNITO cell and NOT SAVED on the meta line.
- A **session cookie**, so closing the browser ends it; END ends it by hand.
  A trip to the background does **not** end it (below).

## Leaving the app

`PrivacyShield` (`src/lib/components/chrome/PrivacyShield.svelte`) sits in the
root layout, and it does one thing: on `visibilitychange` to hidden it covers
the page at once with the graphite ground and the wordmark, so the
recent-apps thumbnail shows nothing. It does this every time, since it costs
nothing. On return it uncovers the page where it was.

**It does not end either mode**: ending them on every glance at another tab
or app would be too sensitive. Reveal and incognito survive
a trip to the background: HIDE AGAIN ends reveal, END ends incognito, and both
are session cookies besides, so closing the browser does too. END pressed in
another tab ends incognito while a reader opened with it is still open; the
reader's own `data.incognito` keeps it from posting (the cases in
`tests/privacy-flow.e2e.ts` and `tests/browse-player-hover.e2e.ts`).

**Best effort, and nothing claims otherwise.** Android may take its thumbnail
before the event fires, and a PWA can't block screenshots. The design says
neither, and neither does the code.

**Limit:** closing the app outright (swiping it away) is an unload, and
the shield does not end the modes on one. They're session cookies, so a real
browser restart ends them, but an Android PWA may keep its session across a
swipe. Reveal ends on its own 12 hours after it was turned on, whatever the
browser keeps (the signed value's expiry, below); incognito has no such end.

## The fingerprint gate for `/reveal`

Once a device is enrolled, `/reveal` needs that device's fingerprint or screen
lock: a WebAuthn assertion from a **platform** authenticator, with user
verification **required**. The prompt is Android's own. tsundoku draws only
the COMMAND row behind it, which holds nothing hidden.

- **`/lock`** enrols the device you're on. It's allowed while there is no gate
  yet, or while reveal is on, that is, only by someone already past the gate.
  More than one device can be enrolled.
- **`/reveal`** asks `/api/unlock/options`. With no device enrolled, it's the
  plain command it always was. With one, the device signs a fresh challenge,
  `/api/unlock/verify` checks it (origin, relying party, user verified,
  counter), and only then sets the reveal cookie. It is typed in any top search
  bar too, but only `/search` draws the device prompt: behind a gate
  every other bar opens `/search` with the command and its intent in history
  state, and the prompt rises there. That answer from
  `src/routes/api/command/+server.ts` turns nothing on: only the device's
  signature does, and a link cannot carry the intent (a `?go=1` in the URL is
  taken off and runs nothing). A TV has no fingerprint and no screen
  lock, so it refuses `/reveal` from every bar, `/search` included, before
  anything else is asked (`NOT ON A TV · TURN REVEAL ON FROM THE COMPUTER`,
  [`TV.md`](TV.md)).
- **`/unlock`** removes the gate. That also takes the fingerprint: otherwise
  anyone holding the session could remove the gate and then reveal.
- **The server enforces it,** not the page. While the gate is on, a plain POST
  of `/reveal` (a browser without JavaScript, a crafted request) does nothing:
  `runCommand` refuses it.
- **Only the server can make the reveal cookie.** Its value is
  `v1.<expiry>.<mac>`: an HMAC-SHA256 over the purpose, the expiry and a hash
  of the session cookie beside it, with a key made on first use and kept in
  the `settings` table (`reveal_key`, never one of SETTINGS' keys; `revealValue`
  and `revealValid` in `src/lib/server/prefs.ts`). So a session holder who
  writes `tsundoku_reveal` by hand, from a browser's devtools or a paired TV,
  sees nothing hidden, and a value that isn't the server's, an old bare `1`
  included, reads as reveal off. Bound to the session, it ends when this
  browser signs in again (a rotated token, a changed password), and a value
  taken from one browser is nothing to a device signed in another way. It
  also carries an **expiry of 12 hours**, whatever the browser does with its
  session cookies. `tests/reveal-cookie-db.spec.ts` holds the rules, and
  `tests/unlock-gate.e2e.ts` writes a `1` by hand behind the gate and sees
  nothing hidden.
- **Ceremonies** are single-use, expire in two minutes, and are tied to the
  browser by an httpOnly, `SameSite=Strict` cookie. Credentials are the
  `unlock_credentials` table (migration 8).
- **A refused fingerprint and a cancelled prompt look the same** from the
  browser: both are `NotAllowedError`. So both show the failure state, NOT
  UNLOCKED with TRY AGAIN and "FINGERPRINT NOT ACCEPTED · NOTHING SHOWN /
  SCREEN LOCK ALSO WORKS", rather than guessing which it was; a cancel does
  not just empty the field.

WebAuthn needs a secure context, which the tailnet provides
([`SERVING.md`](SERVING.md)). The relying party is whatever host the app is
served on: the tailnet name in production, localhost in development and
tests. `tests/unlock-gate.e2e.ts` runs the whole flow with Chromium's virtual
authenticator, including a refused fingerprint. It runs as its own Playwright
project after all the others, because enrolling gates `/reveal` for the shared
database.

## What an import reports

An import takes everything in the file or folder whatever the reveal mode,
hidden series and a hidden root's (Hentoid) included, because a friend can't
be expected to know to turn hidden mode on first. The screen that says what it
brought keeps the rule even so: with reveal off, what belongs to hidden series
is a **count in a section closed by default** (`3 HIDDEN ITEMS`), never a
title or a Work's name, and those appear only with reveal on. Nor, with
reveal off, does it name a source or a shelf that only hidden series need or
are on: the log's entry and the result page are sent the outcome with those
names left out, not only drawn without them.
[`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "The log", has the rule and where it is enforced.

## What leaves the box for AniList

A linked series keeps its relations (OTHER FORMS, the seasons around it)
fresh by a timer inside the served app, with no import and no command
([`LINKS.md`](LINKS.md), "How the cache fills"). `init` in
`src/hooks.server.ts` starts `startRelationsFill` (`relations-fill.ts`), which
runs `fillRelations` (`catalogue.ts`), which runs `refreshRelations`
(`relations.ts`) through `anilistPublic`.

- **What is sent: AniList ids, and nothing from the library's own rows.** Each
  request is a POST to `graphql.anilist.co` whose variables are AniList ids
  only (`{ "i0": <id>, "i1": <id>, … }`), with a fixed query asking each
  entry's `id type format status episodes chapters volumes startDate title`
  and the same of the entries its relations point at (`askEntries` in
  `relations.ts`). The ids are the series' own links, and for an anime also
  the entries the walk reaches over its hops (up to `HOPS`, 12, sequel and
  prequel steps from the linked seasons): AniList ids the library never
  linked, read from AniList's own earlier answers. No title, path, file name,
  rating, reading or series id is in the request.
- **The same timer asks for the public scores** (`refreshPublicScores`,
  `catalogue.ts`; [`RATINGS.md`](RATINGS.md)): at most fifty AniList ids a
  tick, each a week after it was last asked, with the link search's own
  fixed query and no token. Only entries in the library, and **never a hidden
  series'**: unlike the relations (below), a score is asked only for what the
  library shows.
- **No sign-in.** `anilistPublic` sends no token and no cookie, so AniList
  cannot tie the request to an account. It comes from the box, though, so
  AniList sees the box's address, as it does for every other request below.
- **Hidden series are included, on purpose.** A hidden series' AniList id is
  asked like any other's, so a hidden series keeps OTHER FORMS when reveal
  shows it. An import's link pass has always asked it the same way; since the
  timer, it is also asked without an import. An entry's relations are no
  more private than its id, and the id is all that is sent.
- **When.** The first pass comes 60 s after the app starts (`FIRST_FILL_MS`),
  then one every 10 minutes (`FILL_EVERY_MS`), and a pass asks only for what
  is due: a link made since the last pass, or a graph reaching seven days. A
  pass with nothing due sends nothing.
- **The one switch.** `TSUNDOKU_ANILIST=off` in the app's environment turns
  the timer off (`fillCadence`): no timer, so no request from it. The same
  switch also stops every other AniList query, the link search's and
  tracking's included (`post` in `catalogue.ts` checks it before asking).

The timer is not the only thing that talks to AniList:

- **The link search** sends a series' title to find its entry, and a hidden
  series is never searched ([`LINKS.md`](LINKS.md), "What's never searched").
- **Tracking** is signed in, as the account the owner connected
  ([`TRACKING.md`](TRACKING.md)).
