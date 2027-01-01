# Ratings

Ratings out of 10, drawn in half-stars.

## The scale

- **An integer 0–10, and 0 is unrated.** Drawn as five blocks with halves, as
  Ranobe rates ([`RANOBE.md`](RANOBE.md)), so 7 is three and a half. Written out it is the stored number:
  `7 OF 10` (`ratingText`), never "3½ stars" except in the drag readout.
- **Migration 29 doubled an earlier 0–5 scale exactly** (`series`, `entries`,
  and `series_links.filled_rating`, so UNDO still gives back what a link
  filled): a 4 became an 8, and the odd numbers are new. The 0–5 columns stay
  as `rating5`, unread, rather than rebuilding two tables to drop them. The new columns carry `CHECK (rating BETWEEN 0 AND 10)`.
- Out-of-range input is refused, never clamped (`parseRating`): a clamped 12
  would silently become a 10 nobody chose. An import reads another app's
  scale the same way: Hentoid's stars are doubled and then parsed, so a count
  past 5 or under 0 imports as unrated, never as 10 or 0
  ([`IMPORT-HENTOID.md`](IMPORT-HENTOID.md)).
- On a tile the five bars fill whole, and a half is the left half of a bar on
  its track. Unrated draws no track at all.

## The slider

`src/lib/components/controls/RatingSlider.svelte`, one component everywhere a
rating is set: the series row, the library sheet and bulk bar, the book sheet,
the reader's end page and sheets, the text reader, and the tile.

- **Press anywhere on the row and drag.** It snaps to halves, a readout above
  the finger says `7 · 3½ OF 5`, and it commits when the finger lifts. A tap
  is a drag that didn't move. The 0 cell on the left clears, and so does
  dragging off the left end.
- **It commits the way its caller needs:** a callback (the series row, which
  saves behind the value, one save at a time with the last tap winning
  ([`SERIES.md`](SERIES.md), "FAV and the rating"), and shows NOT SAVED with
  a dashed outline if the write fails); submit buttons named `rating` (the library sheet and bulk bar,
  so it works in a plain form without script); or links (the RATED threshold).
- **It never shrinks**: its root has `flex-shrink: 0`, so a flex column that
  scrolls (the READING sheets, capped at 90dvh) keeps it at its `height`
  (64px) or `phoneHeight` (52px below 600px) instead of squeezing it to its
  content, about 37px. The sheets' rule against shrinking rows doesn't reach
  it, the rating not being a row. `tests/reader-layout.e2e.ts` measures it.
- The pure part (where a finger is, what fills, what the readout says) is in
  `src/lib/library/rating.ts` and tested in `tests/library-domain.spec.ts`.
- The tile's picker is the slider, compact: 44px tall, no label, a narrower
  0 cell.
- Sizes are per device. The phone's apply under 600px by media query, so the server's first paint is already right.

## One number with the catalogues

- **The rating is the score.** AniList and MAL both score out of 10, so there
  is nothing to convert and no reason for two numbers. Setting a rating on a
  linked series sends it as the score (`afterRating` in
  `src/lib/server/tracking.ts`, through the usual queue); 0 clears it.
- **EDIT's sheet on LISTS has no SCORE row.** It sets status only; the note
  says the rating is what both catalogues get.
- **A catalogue's score fills only an unrated series**, once, as it is: 9
  stays 9 (`scoreToRating`; other scales are read as out of 10 first). UNDO
  takes it back. A series already rated keeps its rating.

## What everyone gives it

AniList's and TMDB's public scores are shown beside the rating and are never
mixed into it: no score fills a rating, and each is in its own catalogue's
words and scale.

- **AniList's** is `ANILIST 84%`: `averageScore`, or `meanScore` while AniList
  has too few votes for an average (`anilistScoreWords`,
  `src/lib/library/catalogue.ts`). It is on the series screen's identity, under
  the count. A show of several seasons says which one it is for, `· SEASON 2`:
  the season LISTS speaks of.
- **TMDB's** is `TMDB 7.8 · 12K VOTES` (`tmdbScoreWords`,
  `src/lib/library/tmdb.ts`). A show has it in the same place. A film has it in
  ABOUT's foot, where TMDB is named; a TV draws no ABOUT, so there a film's is
  on its identity.
- **Both are in the reader's language** ([`I18N.md`](I18N.md), "Numbers"),
  their numbers made where every number is. AniList's is a percent as
  `percent` (`src/lib/library/labels.ts`) writes one, which reads `ANILIST 84%`
  in Portuguese too. TMDB's score is `toFixed(1)`'s digits with the language's
  separator (format.ts' `decimal`), so the tenth the order reads is the one
  drawn in either language. Its votes are a short count (format.ts'
  `countShort`: cut, never rounded, so 1,290 is 1.2K and 999,999 is 999K, and
  2,000 is 2K) in the language's unit, and a word that agrees with the votes
  themselves (`series_tmdb_votes`):
  `TMDB 7,0 · 12 MIL VOTOS`, `TMDB 9,0 · 2,5 MI VOTOS`, `TMDB 10,0 · 1 VOTO`.
  The server writes AniList's words into its answer in the request's
  language, and keeps only the numbers. Both languages are held by
  `tests/i18n-domain.spec.ts` ('the public score’s words on the series
  screen, in both languages'), and the English, byte for byte, by
  `tests/public-scores-db.spec.ts` ('the words').
- **No score says nothing.** An entry nobody voted on (TMDB answers 0 of 0) has
  none, and nothing says one is missing. With no TMDB key there is none either,
  the one kept from when there was a key included. A link to an entry of
  another kind has none: that entry is another work's.

**Where it is kept:** on the link's row, with when it was asked for
(`public_score`, `public_mean` or `public_votes`, `public_at`; migration 99),
in `series_links`, `series_season_links` and `series_tmdb_links`. It comes and
goes with the link, so another entry's link brings another score, and UNLINK's
UNDO brings back the one it had. SAVE TO A FILE leaves it out: any install asks
for its own.

**Asked again after a week** (`PUBLIC_STALE_MS`), the longest ago first, only
for what is in the library and not hidden:

- AniList's, fifty entries at a tick of the relation cache's timer and no
  import's link pass (`refreshPublicScores`; [`LINKS.md`](LINKS.md), "How the
  cache fills");
- TMDB's, in TMDB's own pass (`refreshScores`, `tmdb-links.ts`). It writes the
  score and nothing else of the link.

One that can't be had waits a day and keeps the score it has, and so does one
whose entry is gone, for the week. A score asked again is no act of the
reader's, so it never refuses the UNDO of LINK N SEASONS.

**PUBLIC SCORE, a sort and a filter**, are the two places the scales meet,
and both read one value (`publicScoreSql`, `src/lib/server/library.ts`):
AniList's as it is, out of 100, and TMDB's at the tenth it is drawn at, times
ten. A film TMDB gives 6.96 is drawn `TMDB 7.0` and read as 70; one at 6.94 is
drawn 6.9 and read as 69. The tenth is taken first and multiplied after, as
`toFixed(1)` draws it: `ROUND(6.85 * 10)` would be 69 where the screen says
6.8. So two films drawn alike tie, and go A–Z, as RATING's ties do. A value
exactly on a half (6.85) is rounded by SQLite's `ROUND`, which can differ from
`toFixed` between SQLite builds (the server's better-sqlite3 and the web
edition's), so no test rests on one. Without a TMDB key there is no TMDB score
here either. A show linked a season at a time stands at the average of its
seasons' entries, though the series screen draws one season's. In the order a
Work stands at the average of its parts shown, which is a place in an order
and is drawn nowhere; the filter takes a Work when any part shown passes.
What has no score is last in both directions of the order, and passes no step
of the filter.

- **The sort** ([`LIBRARY.md`](LIBRARY.md), "Sort and direction"): best
  first, what has none last.
- **The filter** ([`FILTERS.md`](FILTERS.md), PUBLIC SCORE): see below.

Tests: `tests/public-scores-db.spec.ts` (the order, and two films drawn alike
tie), `tests/library-db.spec.ts` ('PUBLIC SCORE: each catalogue on its own
scale…'), `tests/filters-domain.spec.ts` and `tests/i18n-domain.spec.ts` (the
row and its words), `tests/filters-flow.e2e.ts` (the row in the panel, and
CACHED narrowed on the device).

## The RATED threshold

The slider in mode `min` (filled from the threshold up, no 0 cell, written in
five steps: `minLabel`) is the rating row of the FILTER panel: `?min=8` narrows
any shelf, and a `?shelf=rated4` link redirects to it
([`FILTERS.md`](FILTERS.md)).

## The public threshold

PUBLIC SCORE's row of the FILTER panel narrows any shelf to what AniList's and
TMDB's users give at least a step: ANY, then `60% · 6`, `70% · 7`, `80% · 8`
and `90% · 9`, `?public=60` to `?public=90`, each AT LEAST. Each cell names
AniList's percent beside TMDB's tenths, and the section label names both
catalogues, `ANILIST 70%+ · TMDB 7+`: the two scales are compared at one
number and never drawn as one. The steps are fixed, so each is its own cell,
with no AT LEAST beside them. The row is offered while something the viewer
can see has a score, or while it is on ([`FILTERS.md`](FILTERS.md)).

## Accessibility

- **`role="group"` of real controls, not `role="slider"`.** Each half is a
  button or a link with its own label (`Rate 7 of 10`, `At least 3.5+`), which
  is what lets the slider work without script and in a plain form. The chosen
  half is `aria-pressed` (a link: `aria-current`). There are no arrow keys; Tab
  walks the halves.
- **The 0 cell carries no `aria-pressed`.** Unrated is said by the label,
  UNRATED.
