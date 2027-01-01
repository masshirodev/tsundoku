# Anime

Anime from Aniyomi's extensions, found, streamed, downloaded and watched
inside tsundoku, as manga runs on Mihon's and novels on LNReader's
([`DOWNLOADS.md`](DOWNLOADS.md), [`NOVELS.md`](NOVELS.md)). An Aniyomi
backup opened on OPEN A FILE brings its library's anime in as these series,
every episode NOT DOWNLOADED ([`IMPORT-ANIYOMI.md`](IMPORT-ANIYOMI.md)). An
anime is a series of its own kind, its episodes are entries, and an episode
plays in tsundoku's own player, from a file on the workstation when there is
one and streamed through tsundoku otherwise. Films and live-action shows
share the player and the folders; they are described in
[`FILMS-SHOWS.md`](FILMS-SHOWS.md).

## Anime as a kind

A series of kind `anime` is **episodes** (migration 47). An episode is an
entry, so everything that counts chapters counts episodes (READ is WATCHED on
its screens), with what a chapter doesn't have:

| Column           | What                                                                                |
| ---------------- | ----------------------------------------------------------------------------------- |
| `duration_s`     | its length, seconds; NULL until a source or a file says                             |
| `season`         | the source's season; NULL for a flat list (most of Aniyomi's)                       |
| `episode_number` | its number as the source gives it, which starts again each season                   |
| `episode_note`   | `filler` or `recap`, where the source says so                                       |
| `thumb_url`      | its 16:9 picture at the source, where the extension gives one                       |
| `thumb_at`       | when its picture was made on the workstation; NULL while it has none (migration 56) |
| `ending_at`      | where its ending starts, seconds (see "Openings and endings")                       |
| `last_position`  | for an episode, **seconds** into it, not a page (and the reading log's `page` too)  |

`position` stays the order across the whole series, unique as a chapter's,
so nothing that reads positions (the duplicate collapse, the reader's next)
ever meets two "EP. 1"s; `episode_number` is what the screens show.

**Migration 47 edits the schema's text.** `anime` had to join `series.kind`'s
CHECK, which SQLite can't change in place, and the usual way round (a new
table, the rows copied, the old one dropped) would, with foreign keys on,
cascade the drop through every table that references a series: the whole
library. A CHECK that allows more changes nothing stored, which is the case
SQLite's documentation gives for editing the schema instead (`lang_altertable`,
"Making Other Kinds Of Table Schema Changes"): `writable_schema`, the schema
version moved on, an integrity check before the migration commits.
better-sqlite3 opens connections defensive, which forbids that, so unsafe mode
is on for those few statements only. The migration refuses to run on a
`series` table whose CHECK isn't the one it expects. It is written as code
(`MIGRATIONS` takes a function where SQL can't say it). Run on a copy of a
real library of 81,922 entries: integrity ok, no foreign-key violation, every
entry kept. `tests/migrate-anime-db.spec.ts`.

## The words (`src/lib/library/anime.ts`)

Pure, and what every screen reads (`tests/anime.spec.ts`):

- **Status**: WATCHED; "14:32 LEFT" for the one part-watched; its size when
  it's on the workstation; NOT DOWNLOADED otherwise, which is a fact, not a
  warning: those episodes stream.
- **Watched**: at the ending's start where any finder gave one (the source,
  AniSkip or a fingerprint; "Openings and endings"), otherwise in the last
  3 % (`isWatchedAt`; the player marks it).
- **Seasons** are groups, headed "SEASON 2 · EP. 1 – 12", "6 WATCHED"; a
  season watched through folds into one row, "↑ SEASON 1 · EP. 1 – 12",
  "12 WATCHED · SHOW", unless the episode being watched is in it. A list
  without seasons stays flat. The head says only how many are watched, never
  "12 OF 24 OUT": a source doesn't say how many episodes a season will have.
  A one-season series draws a head too where the source named the season in
  the entry ("SEASON 3 · EP. 1 – 10"), since otherwise nothing on a season-3
  entry's screen would say season 3.
- **CONTINUE**: "▶ CONTINUE · S2 · EP. 7 · 14:32 LEFT"; START "EP. 1 ·
  STREAMS" on a series not begun whose first episode has no file; WATCH
  AGAIN once everything is watched.
- **The library's CONTINUE**: "ANIME · S2 EP. 7 · 14:32 LEFT", and the bar is
  the episode's (39 % of EP. 7), not the series' share watched.
- **History**: episodes count as chapters, "ANIME · EP. 3 → 5 · 9:28", the time
  where an episode was left part-way. It names no season ("EP. 7 · 9:28", not
  "S2 EP. 7 · 9:28"): the reading log keeps an entry's label, and a season is
  the episode's own field.
- **Sizes** are ABOUT, from a stream's bitrate times the length
  (`aboutBytes`): Aniyomi's video list gives no bitrate, so it is read from
  the HLS master playlist's BANDWIDTH ("Streams").

## The screens

- **The library**: an ANIME cell on the KIND band while the shelf has anime
  beside another kind (or ANIME is chosen), as every kind (`kindCounts`,
  `server/library.ts`). A shelf of one kind draws ALL alone.
- **The series screen**: the meta line "ANIME · ANIMEPAHE · ONGOING", the
  count "24 EPISODES · 2 SEASONS · 18 WATCHED" under the titles, RATING, FAV,
  CONTINUE, DOWNLOAD, SHELVES, LINK, FILE. No DIRECTION row, and no OCR or
  words rows: a video has neither a reading direction nor pages. ▶ is never
  dimmed for a missing file: an episode streams.
- **The list** (`src/routes/series/[id]/EpisodeList.svelte`): 72px rows, the
  number in a 64px column, a 96×54 picture (the episode's own, "Episode
  pictures", over the cover's stripes until it has one), the title over its
  length and FILLER or RECAP, a 2px bar on the one part-watched, the status,
  ↓ for an episode cached on the device. On a phone (below 600px) the
  picture goes, since at 360px the title would be all that's left. # finds
  an episode by its number in the season being watched first. **A tap plays
  any episode**, whatever its file: the reader's rule that a tap on a
  chapter with no file queues it would put streaming, the default, two taps
  away; downloading is the DOWNLOAD row's and SELECT's. A long press marks it
  and everything before it watched, as for chapters. Linked to AniList, it
  also draws the seasons before it, NEXT SEASON and the extras as dim heads,
  from the relation cache ([`SERIES.md`](SERIES.md), "The seasons around
  it").
- **Merged seasons** (a show grouped from several anime series,
  [`WORKS.md`](WORKS.md), "Grouping seasons into one show"): the screen
  below, "A merged show's screen". More seasons join an existing show from
  the library's GROUP sheet, ADD TO A SHOW · N: they go last, and their UNDO
  takes out only those ([`WORKS.md`](WORKS.md), "Adding a season to a show").

`tests/browse-anime.e2e.ts`, on the browse server's seeded "Tsukiakari no
Ryokōsha" (`tests/browse-setup.ts`), pins the shelf, CONTINUE, the count, the
season fold and heads, each status, and the list's measurements.

### A merged show's screen

A show merged from several source entries is one series whose seasons each
came from somewhere of their own, so its screen says which, where an
ordinary anime has nothing to say. **Every change here is the merged show's
alone**: the series screen asks `showSeasonLines`
(`src/routes/series/[id]/show-seasons.server.ts`), which answers nothing for
any series without a merge journal, and an anime of one season, or an
ordinary anime whose source numbers its own seasons, draws exactly what it
drew before.

- **The count line** inks the show's size: `52 EPISODES · 3 SEASONS` in ink,
  `· 34 WATCHED` as before (`seriesCountParts`, `src/lib/library/anime.ts`).
  Nothing else in the header changes.
- **The list** (`episodeRows(…, { show: true })`): a season watched through
  folds into one row, `↑ SEASON 1 · EP. 1 – 28` / `28 WATCHED · SHOW`, its
  season in ink. The season being watched opens with its own watched run
  folded (`↑ EP. 1 – 4` / `WATCHED · SHOW`) when that run is two episodes or
  more, and the seasons after it are open below. Each head is two lines, 56px
  and 13px: the season's span over the source's own title for it, dim, at
  12px; where the catalogue counts more episodes than the source lists, the
  title is followed by `· 2 OF 12 OUT`. Its right side says
  `6 WATCHED · 3 HERE`, or, for a season with no file here, `STREAMS ·
NOTHING DOWNLOADED` once on the head (with `N WATCHED ·` before it when
  some are watched), so the rows under it need not each say so. SHOW opens
  every fold at once, as on any list.
- **DOWNLOAD speaks per season** (`showDownloadLines`): the season being
  watched as `S2 · 3 of 12 here`, and the seasons still to watch with nothing
  here as `S3 STREAMS · NOTHING DOWNLOADED` (`S3, S4 STREAM · …` for more). A
  season watched through needs nothing here and is not named. Only while the
  downloader answers and the screen is online: offline, or with the engine
  down, the row keeps its own second line, which says why its cells are dim.
- **SOURCE is a line a season**, in LISTS' line idiom (a 64px `S1` tag,
  inverted on the season being watched; the source's name over
  `28 EP. LISTED`, or `2 OF 12 OUT`; `FOLLOWED` in ink on the last season,
  the one FOLLOW follows, "FOLLOW and REFRESH" below). **MOVE → is on every
  line** and moves that season alone: it opens `/series/<id>/move?season=N`,
  which searches by that season's own title, names the season in its bar
  (`<SHOW> · SEASON 3 · NOW FROM <SOURCE>`), and moves with
  `applyMove(…, { season })` ([`MOVE.md`](MOVE.md), "A season with a source
  of its own"). Its note says a season has no MOVE BACK, since none is kept.
  A season the show does not have is the move page's 404. The series' own
  trouble line and MOVE BACK stay under the lines.
- **SEASONS · EDIT** in the list head opens the seasons in place: ↑ ↓ swap a
  season with its neighbour, ✕ takes one out (from three seasons), UNGROUP
  splits them all, each landing with a band and an UNDO
  ([`WORKS.md`](WORKS.md), "SEASONS · EDIT").

`tests/seasons-group-frame.e2e.ts` pins all of it on the four device projects,
each at its own size, on a made-up show of three seasons it merges in a
database of its own; its last case checks that an anime of one season keeps
the screen it had.

## Finding and adding

**An episode plays straight from the preview**, without ADD: the series
becomes a browsing record, on no shelf until ADD
([`READING-ONLINE.md`](READING-ONLINE.md)).

An Aniyomi source is a source like any other in BROWSE and SEARCH THE SOURCES
([`BROWSE.md`](BROWSE.md)): under ANIME, with POPULAR, LATEST, its filters,
its SETTINGS, search inside it.

- **The same questions, under their anime names.** The engine's anime calls
  are the manga ones with Anime and Episode in them
  ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)), so `callSource`
  (`engine/backend.ts`) names them for an anime source (getPopularAnime,
  getSearchAnime, filterSchemaAnime, preferencesAnime…), sends `animeData`
  for `mangaData`, and reads a page's `animes` as `mangas`. Everything that
  browses, searches and sets a source's settings works unchanged.
- **Covers**: the engine's `/image/` proxy as for manga. The engine wraps
  anime posters too, through the extension's own client: AnimePahe's poster
  host answers anything else with a Cloudflare 403, and its first posters
  after an engine restart wait out the solve (the cover route and the cover
  pass each allow a minute; [`COVERS.md`](COVERS.md), "Why an anime's cover
  can fail"). A stored address whose token the engine forgot in a restart
  answers 404, and the cover pass asks the anime's source for a new one, once a
  pass (same section). An address is the engine's only when it is the loopback
  one the engine handed out (`engineImageToken`): KickAssAnime's posters live at
  `https://kaa.lt/image/poster/…`, which would otherwise read as the engine's
  token "poster". A site's picture an older engine still hands back comes
  through the server (`/api/browse/novel-cover/<token>`, internet only),
  never to the browser.
- **The preview** says EPISODES ("4 EPISODES · EVERY ONE STREAMS · NOTHING
  DOWNLOADS UNTIL ASKED"), newest first, "S2 · Ep. 2 · Thaw".
- **ADD TO LIBRARY** (`engine/anime-source.ts`, `src/lib/import/anime-plan.ts`)
  writes an anime series through the one writer, which knows the episode
  columns: keyed `aniyomi:<source>:<url>`, its own prefix, so nothing that
  downloads chapters takes it for a manga; into the **Anime** root,
  `$LIBRARY_ROOT/Anime`; `series.source` the source's name, so the meta line
  reads "ANIME · ANIMEPAHE · ONGOING"; every episode NOT DOWNLOADED, known by
  its URL.
- **ADD and ▶ act on the list the preview showed**, for ten minutes
  (`SHOWN_MS`, `anime-source.ts`), not on a second ask of the source. A site
  that lets the preview's round of pages through can turn away the same round
  seconds later, and the extension then refuses with something untrue: Movies
  Mod finds its season pages but no episode links on them, and says "Only Zip
  Pack Available" for a show whose episodes the preview had just listed.
  FOLLOW and REFRESH still ask afresh, as does a preview older than that: its
  ▶ and ADD then say the words as the source's claim, with its own text
  ([`BROWSE.md`](BROWSE.md), "A pack of seasons, and an episode only in a
  season's zip").
- **Seasons.** A season comes from the episode's own name where the engine
  flattens a source's seasons into one entry ("Season 2 - Episode 3", or with
  no dash when the episode follows the season straight away, "Season 4 Ep 8",
  as Movies Mod's packs name them); where the source makes each season its
  own entry, as KickAssAnime and AnimePahe do, the entry's title or its slug
  says it ("… 3rd Season", `-season-3`), and that season is stamped on every
  episode that names none (`seasonOfTitle`, `anime-plan.ts`; migration 55).
  **A pack of seasons is no one season**: an entry titled "Lupin (Season
  1-4)" (or "Seasons 1 to 3", "S1-S4", a `-season-1-4` slug) stamps none,
  since read as its first it would put all four seasons' episodes in season 1
  and the list would come out interleaved by number. Its episodes' own names
  give their seasons, and a pack whose episodes name none stays flat. A
  source that says it neither way stays flat. Episodes are oldest first
  within a season, seasons in order; a number the source didn't give is read
  from the name, else placed by where the source listed it. The title is
  what's left after "Episode 3". The stamp is what the season heads, the
  fold, CONTINUE ("S3 · EP. 7"), the Jellyfin folder (`Season 03`) and the
  NFOs all read, so a season-3 entry is never mistaken for a season 1. A
  season whose only row is an orphaned part 2 ([`LINKS.md`](LINKS.md)) asks
  nothing either: nothing places its episodes.
- **IN LIBRARY and SAME TITLE** match anime by their own key, and SAME TITLE
  only against other anime, never the manga it was adapted from; the queue
  tells an anime's rows apart by it too (`QueueRow.kind`), so the engine's
  chapter worker never takes an episode.

`tests/anime-plan.spec.ts`, `tests/anime-source-db.spec.ts` (BROWSE's ANIME
rows and the anime calls, covers, the preview, ADD by season, IN LIBRARY,
search) and the browsing test in `tests/browse-anime.e2e.ts` (a source on the
fake engine, browsed, previewed, added).

## Streams

An episode streams **through tsundoku** (`src/lib/server/anime/streams.ts`,
pure parts in `src/lib/library/streams.ts`): the browser has no route to the
engine, mustn't hold its token, and never asks a site ([`PRIVACY.md`](PRIVACY.md)).

**Whether an episode streams, without asking**: `streamsOnline`
(`src/lib/server/pages/online.ts`) answers what `episodeStreams` checks before
it calls the source: no file, an Aniyomi key, the episode's own address at the
source, and an installed extension serving its source (its `origin_source`
when it was kept from a source the series left). The end page asks it for a
Work's next part, so `▶ WATCH ONLINE · EP. 1` and `STREAMS FROM <SOURCE>` say
what the player would do ([`WORKS.md`](WORKS.md)). It is not `readsOnline`,
which is the image reader's question for a chapter's pages.

**NO SERVER is remembered.** A source that lists servers and sends no video,
or fails as a source, is recorded against that episode (`episode_failures`,
migration 57; never incognito). The series screen's NO VIDEO band and the
player's "not just this episode" line are counted from it, and
`ANOTHER SOURCE →` opens MOVE ([`MOVE.md`](MOVE.md)). The engine being down is
not the source's failure and isn't recorded.

**A moved season.** MOVE ([`MOVE.md`](MOVE.md)) takes a season-3 series to
another source by season and episode; a candidate that numbers every season as
one flat list takes an offset guessed from episode titles, editable on the
comparison. `PLAYS` is checked there for the one episode CONTINUE would play,
once a candidate is picked, and MOVE never waits on it.

- **`GET /api/anime/episode/<entry>/videos`** asks the engine's `getVideoList`
  (two minutes: hosters have 30 s each, and a first call through a challenge
  takes 20–45 s) and answers the player's **servers**: a video's quality reads
  "Hoster - 1080p" where the source has hosters, so each hoster is a server,
  numbered in the source's own order of preference (SERVER 1 OF 3), its
  videos its qualities, best first. Each quality carries its audio and
  subtitle tracks. The opening and ending come from the source's timestamps
  when it gives them; AniSkip or a fingerprint fills what it leaves empty
  ("Openings and endings"). The best ending's start is kept on the entry
  (`ending_at`), where an episode counts as watched. An answer is kept ten
  minutes; `?fresh=1` asks again (TRY AGAIN, and a stream that stopped: its
  address may simply have gone stale). **An empty answer never replaces a
  full one kept within those ten minutes**: a source asked again too soon
  answers with fewer videos or none (AnimePahe, measured: 6, then 2, then 0,
  then 6 after 20 s), which isn't the episode losing its videos. An empty
  answer isn't kept. The answer is kept by the entry's id **and** the address
  it was asked at (the source and the episode's `source_url`): SQLite gives a
  deleted row's id to the next row written, so an episode added within ten
  minutes of another's deletion could otherwise be served the deleted one's
  servers; a kept answer for another address is not used. A hidden series' episode is a 404 with reveal off. The
  engine not answering is a 503 saying `down`, so the player can say so
  without naming it.
- **Every address is a token**, `/api/anime/media/<token>`: an address and
  the headers the source asked for (OkHttp's `namesAndValues$okhttp`, read
  as a map), kept in memory, so a restart forgets them and the player
  resolves again. Only addresses the episode's videos handed over, and those
  inside playlists fetched from them, ever get one.
- **Playlists are rewritten** as they pass: every segment, variant, key,
  alternate audio and init map becomes a token, resolved against the
  playlist's own address (after redirects). An address that can't be
  written goes with the tag that introduced it.
- **Two ways to fetch.** The engine's own `/video/` proxy (AnimePahe's streams
  only work through it: the clearance cookies are the engine's) through
  ENGINE_URL with its token, unbuffered; anything else from the site with the
  source's headers, **internet only, every redirect too** (`net-guard.ts`), so
  a playlist can't aim the server at the workstation. An address is the
  engine's only when the engine named it: a site's playlist naming
  `http://127.0.0.1/video/…` is fetched as a site address, and refused.
  Segments stream through with their Range and content type (KickAssAnime's
  are MPEG-TS dressed as `.jpg`).
- **A host that turns the video away is told by how** (`hostFailure` in
  `src/lib/library/streams.ts`; `StreamError.host`). **refused**: it answered
  4xx. **limit**: it is over its own limit, a 429, or an answer reached through
  a redirect that ends on a quota or error page (`/404?msg=Quota exceeded`: the
  final address, or the page's first words, say so). **not-video**: a 2xx that
  is a web page where media was expected, by its content type **and** its first
  bytes, since some hosts dress segments as `text/html` and they play; the
  bytes read to tell are put back, never the file buffered. A `.m3u8`
  address that answers a web page is one of these too, where a playlist was
  expected; any other text that isn't a playlist is passed on as it came. A 5xx, a timeout and the engine being down
  are none of these. The media route answers a host's failure 502 with
  `{ message, host }`, which a `<video>` and hls.js never show the player, so
  the last one is kept in memory beside the token, and beside every playlist it
  was found in: `GET /api/anime/media/<token>/why?within=<ms>` answers
  `{ host }`, or null, for what failed while the player was on the stream. It
  asks the host nothing, which may be over its limit already. An answer takes
  the record back, unless it was asked for before the refusal came. A failure
  that isn't the host's (a 5xx, a fetch that threw or timed out) is recorded
  too, as no reason, on the address and every playlist above it, so what a
  playlist says is its newest failure: a refusal of one variant that hls.js
  got past by switching is not the reason a later 5xx on the other one gets.
  It too leaves a refusal newer than its own asking standing. Where the engine follows a host's redirect inside its own
  proxy, the address it ended at isn't known here: such a page is not-video,
  and a 404 refused.
- **Subtitles**, `/api/anime/subtitle/<token>`, are always WebVTT: SubRip's
  commas become dots, SubStation's Dialogue lines become plain cues (the
  player draws its own style). Languages are read as codes (English, eng →
  EN; the whole rule is "The settings sheet's languages", below).
- **One audio track per language the source names** (`onePerLanguage`):
  KickAssAnime lists every language twice, two playlists apiece (16 tracks
  for 8 languages), which would double the player's menu and the download
  (700 MB for a 360P episode against 310 MB). The first listed is kept;
  differently named ones ("Spanish", "Spanish (Latin America)") are different
  tracks, ES and ES-419. Subtitles aren't folded: they're small, and two
  Spanish ones are usually two dialects; two names that still come to one
  code are ES and ES-2 (`trackCodes`).
- **A stream's weight** (`probe`): a master playlist's best BANDWIDTH and its
  media playlist's length, for ALL N's ABOUT sizes; getVideoList gives no
  bitrate. tsundoku's own master (separate audio) is probed through the video
  it names, so KickAssAnime's episodes have a length and their download a
  share.
- **Separate audio** (KickAssAnime's) is named as alternate audio in a master
  playlist tsundoku writes (`serveMaster`), so the player switches it as any
  HLS stream's.

`tests/streams.spec.ts` and `tests/anime-streams-db.spec.ts` (a fake engine
proxy and a fake site: servers and tokens with nothing of the engine or the
site in them, hidden, the engine's token and Range through it, the site's
headers, an inside address refused, a site's loopback address never the
engine's, WebVTT, the probe).

## Openings and endings

The player's SKIP INTRO, SKIP ENDING, the NEXT card and the watched mark need
times the source almost never sends. Three finders supply them, **best
first**:

1. **The source's own timestamps**, as `getVideoList` gives them. They are
   kept as a `source` row as soon as the streams resolve.
2. **AniSkip**, the community database of openings and endings.
3. **A fingerprint of the episodes themselves**, the Jellyfin Intro Skipper
   method: two episodes of a season share their opening and their ending, so
   the audio both have is one of them, wherever each episode's cold open puts
   it.

**Precedence is per part**, not per episode: a source that gave an opening
and no ending still takes AniSkip's or the fingerprint's ending. The best
ending is written to `entries.ending_at`, which stays the one place the
player, the series screen and the server's watched mark read, so all three
finders feed "watched at the ending's start" the same way. **SKIP ENDING**
also marks the episode watched the moment it is pressed, rather than waiting
for the seek's next timeupdate. Without an ending, the last 3 % still counts
(`isWatchedAt`).

**Marked watched sends.** An episode's watched mark (the ending's start,
SKIP ENDING, the last 3 % without an ending, or the end of the video) is a
chapter finished as far as tracking is concerned: the player sends `finish`,
and the server queues that **season's** highest watched episode, counted
within its part, for AniList and MAL, and the work's unit for Ranobe, the
reading catalogue at `ranobe.ink` that tsundoku keeps up to date
([`TRACKING.md`](TRACKING.md), "Sending"; [`RANOBE.md`](RANOBE.md), "Anime").
A recap and a half number are never sent. Incognito records nothing, so
nothing is sent.

**Storage.** Migration 60, `episode_marks`: one row per episode and finder
(`source`, `aniskip`, `fingerprint`), with the opening and ending it found and
when it was tried. **A negative answer is a row too**, so an episode is not
asked again. The source endings migration 47 stored on entries are copied in
as `source` rows, so a library that had them keeps them.

### AniSkip

`GET https://api.aniskip.com/v2/skip-times/<malId>/<episode>?types[]=op&types[]=ed&episodeLength=<seconds>`
answers `{found, results:[{interval:{startTime,endTime}, skipType:'op'|'ed'}]}`;
a 404 is "this episode has none". Only the MyAnimeList id, the episode number
and the length leave the app: no title, no account, no reading. `malId` is
the episode's own season's link (`series_season_links.mal_id`, `episodeEntry`
in `season-links.ts`; "Seasons", below; [`TRACKING.md`](TRACKING.md)); **no
anime link, no lookup**. AniSkip's ids are MyAnimeList **anime** ids, and MAL
numbers anime and manga apart, so a manga's id names an unrelated show:
asked under it, AniSkip would answer with that show's opening and ending,
and since AniSkip outranks a fingerprint, the episode would get a wrong SKIP
INTRO, a wrong SKIP ENDING and a wrong watched mark. So AniSkip is asked only
when the link's `format` is an anime's, by the kind registry
(`ownEntry` in `src/lib/server/anime/marks.ts`:
`sameKind(series.kind, candidateKind({ format }))`, the question LINKED TO
THE WRONG KIND asks the other way round). A format the link doesn't know
(`NULL` until the resolve pass reads a Mihon tracker's MAL id, or `''` when it
found nothing) is not an anime's: `wrongKind` lets an unknown format pass
because it only flags a contradiction, and this has to be sure. A link that
isn't asked under writes no negative row, so the next play after a relink
asks at once. `tvshow.nfo` follows the same rule ("Downloading"): a manga's
AniList and MAL ids are not handed to Jellyfin as the show's. **Migration 64**
deletes the answers stored without that check: every `aniskip` row of an
anime whose link is not an anime format (a manga's, an unknown one, or no
link at all), with `entries.ending_at` recomputed. `episodeLength` is
required by the API, so an episode whose length no source, file or playlist
has yet is probed once (the streams' `probe`) and the length is kept.

- **A hidden series is never looked up**, even while reveal is on: the one
  rule is in the SQL (`HIDDEN_SQL`). Incognito doesn't ask either.
- **Seasons.** AniSkip numbers episodes per MAL entry, and a MAL entry is one
  season. An anime is linked a season at a time (`series_season_links`), and
  an episode is asked about under **its own season's** entry
  (`episodeEntry`): season 2's EP. 3 under season 2's MAL id, season 1's
  EP. 3 under season 1's. The episode number is the source's own within the
  season (`episode_number`; a flat list's position when it has none), and
  within the part for a season the catalogues split in two: the season's
  EP. 13 is part 2's EP. 1 under part 2's id. A season with no link of its
  own is not looked up, whatever another season has. Only a series with no
  season rows at all is asked under its `series_links` link, for season 0 or
  1 alone, and after migration 68 no anime is such a series: a link made
  before season links existed (migration 62) is its season's row. **Migration
  67** deletes answers that were asked under the mirror, the lowest season
  linked, found or not: wrong for a season-1 episode of a show whose season 0
  is linked too, for a season-0 episode while only season 1 is, and for part
  2 of a split season (asked under part 1's id with the season's number).
  Each is asked again on its next play; a relink clears them too.
- **Remembered.** A found answer is never asked again; a 404 is remembered
  for `ANISKIP_RETRY_MS` (7 days), since a running show's new episode may
  arrive late. A server that didn't answer is not remembered: the next
  resolve tries again.
- **A link set, changed or removed clears the series' AniSkip answers**,
  negatives included: every function that writes a link (`link`,
  `linkFromTracker`, `linkFromList`, `unlink`, `undoLink`) deletes that
  series' `method = 'aniskip'` rows, so the next play asks with the new MAL
  id, and a 404 taken while the series was linked to the wrong entry doesn't
  keep AniSkip from being asked for a week. A series with no link is never
  asked at all, and writes no negative: `lookupAniSkip` returns before
  `saveAttempt` when `mal_id` is null. The episodes' watched-at ending
  follows the marks that remain: clearing AniSkip's rows recomputes each
  affected episode's `entries.ending_at` and writes `NULL` when no mark is
  left, so an old entry's ending is never left behind to mark an episode
  watched early (or never).
- **Cost:** one small HTTP request per episode, once, on the resolve that
  plays it. It is awaited so the buttons are there on the first play; every
  later resolve is a database read.

`tests/anime-aniskip-db.spec.ts` (the request, the marks, hidden, no link,
seasons, no length, the 7-day retry, a failing server not remembered, a link
to the manga made through LINK, and every AniList format plus an unknown one,
against a fake that answers any id with an opening),
`tests/anime-rungs-db.spec.ts` (migration 64),
`tests/aniskip-rung67-db.spec.ts` (migration 67),
`tests/anime-download-db.spec.ts` (the NFO's ids) and
`tests/anime-streams-db.spec.ts` (the player's resolve asks it once, and the
episode's `ending_at` follows).

### Fingerprints of downloaded episodes

`src/lib/library/fingerprint.ts` is the pure matcher; the server side is
`src/lib/server/anime/fingerprint.ts` and the season job in
`skip-marks.ts`.

- **What is read.** ffmpeg reads the first **25 % of the episode, capped at
  10 minutes**, and its **last 4 minutes**, and chromaprint turns each into
  32-bit points (about eight a second). Only a normal download's own file is
  read here: the source isn't asked.
- **How they are compared.** Both windows are resampled to 8 points a second
  and shifted against each other: an opening **across its whole window**,
  since each episode's cold open moves it, and an ending by up to 180 s,
  since episodes differ in length. A point matches when it is within
  **6 bits**. A run is made of **streaks of at least 4 matching points in a
  row** (half a second), joined across **gaps of up to 3.5 s**, which count
  in its length, and is kept only when **at least 70 % of its points** are in
  those streaks. The longest such run within **15–120 s** (an opening) or
  **15–180 s** (an ending) is the pair's span for both episodes. Openings and
  endings follow the same rule: the noise is the encode's, not the song's. A
  season needs **at least two episodes** with prints; one alone decides
  nothing and isn't remembered.
- **Why the rule is that.** Two encodes of the same song, a 360p stream's
  audio especially, differ at scattered points, so a run that ended at the
  first point past 6 bits returns a 90 s opening in pieces, and the longest
  piece wins: on one streamed season that found every opening as a third to
  a half of the song (31–48 s of about 90) and one episode's not at all. A
  short shift misses openings too: that season put its opening at 30.75 s in
  one episode and 83.1 s in another. Bridging gaps is Jellyfin's Intro
  Skipper's method (its `MaximumTimeSkip`, 3.5 s). Bridging alone chains
  chance, though: two unrelated stretches of the db spec's pink noise match
  at 8–11 % of points, nearly once every 3.5 s, and in streaks of up to 3 s;
  the chains that made were 12–20 s at a density of 0.30–0.43, while a shared
  opening comes out at 0.97–1.00 and one with a bad point every 3 s at 0.96.
  Hence the streaks and the 70 %. With this rule, the same season's openings
  of episodes 5 to 12 come out at **89.5 to 94.6 s** each, starting between
  11.6 s and 73.4 s as each cold open puts them, and every ending from
  **1294 to 1298 s** to the end of the episode. Shifting across the whole
  window costs about 80 ms a pair (10-minute windows, 190 ms), so the season
  job yields to the app's requests between pairs.
- **Which span an episode keeps.** Each pair gives both of its episodes a
  span. Of an episode's spans the one **most of the others overlap** wins,
  and the longest of those (`agreedSpan`), so one pair's chance run doesn't
  decide an episode the rest disagree on.
- **What is kept.** The run's own times in each episode, as a `fingerprint`
  row. An episode whose pair found nothing gets a negative row, tried again
  after 14 days.
- **Cost:** seconds of ffmpeg a region, one episode at a time, in the
  background. A season's downloaded episodes are read when one of them is
  played; a hidden series is left alone, and incognito starts nothing.

**Migration 63 forgets fingerprints found under the earlier, stricter
matcher.** An episode with a `fingerprint` row, found or negative, is not
read again (a negative only after 14 days), so a new matcher alone changes
nothing for an episode already marked. The migration deletes every
`fingerprint` row, negatives included, and recomputes `entries.ending_at`
from what remains (`NULL` where a fingerprint was the episode's only ending),
so the next play finds them under the rule above: a fragment is worse than no
mark, since SKIP INTRO lands in the middle of the song and no mark shows no
button at all. The migration's spec is `tests/anime-rungs-db.spec.ts`, which
also checks its frozen copy of `syncEndingAt` against the app's own rule on
every entry.

**ffmpeg's chromaprint muxer is the way** (`-f chromaprint -fp_format raw`),
and every release bundle's pinned ffmpeg has it: BtbN's 8.1 LGPL build is
`--enable-chromaprint`, prints `E chromaprint Chromaprint` from `-muxers`, and
makes 27 points of a six-second tone, as the earlier pin did, exactly as
`fpcalc` does ([`RELEASE.md`](RELEASE.md), "Pinned"). Arch's ffmpeg (n9.0.1) is built
without the muxer, so on such a build the extractor falls back to
**`fpcalc`**, chromaprint's own program from the `chromaprint` package, fed
the same audio through the same ffmpeg; the points are the same. Either way
`ffmpeg`/`ffprobe` are needed, and `fpcalc` only on a build without the
muxer; [`DISTRIBUTION.md`](DISTRIBUTION.md) lists them.

A missing `fpcalc` on a build without the muxer is said once in the log,
naming the chromaprint package and `FPCALC` ([`LOGS.md`](LOGS.md)).

`tests/fingerprint.spec.ts` (runs, bit errors, bounds, the two windows, a
90 s opening with a bad point every 3 s, openings 55 s apart, the gap's
bound, chance too sparse to chain, a lone chance point, an ending's bad
points, and the agreed span) and `tests/anime-fingerprint-db.spec.ts` (two
synthesised episodes sharing an opening and ending, the real ffmpeg and
chromaprint, source precedence, a hidden series, one episode, a negative
remembered, the background queue, and a 90 s opening behind 25 s and 80 s
cold opens with the second episode encoded at 12 kbps, of which a run that
ends at the first bad point finds nothing).

### Fingerprints of streams

The same method, and the same matcher and rule, for an episode with no file,
**only while it is being watched**: when the player resolves an episode, the
background job takes the playing episode, **the next two after it** and one
more after those, so both next episodes have a pair. It never runs for a
season outside the one being watched.

- **What is read.** The stream's **lowest quality**, preferring one at or
  below 480p, through the same loopback proxy downloads and pictures use
  (`loopback.ts`), so ffmpeg fetches nothing itself and the net guard still
  applies. A source that names nothing that low, or no height at all, gives
  its lowest instead: reading audio costs the same at any video height. A
  **separate audio rendition** is preferred where the source offers one
  (KickAssAnime's); it is the smallest thing carrying the opening and
  ending.
- **What KickAssAnime answers** (measured through the engine): one server,
  `VidStreaming`, with qualities `1080p (1920x1080) - 3.52 Mbps`,
  `720p (1280x720) - 1.31 Mbps` and `360p (640x360) - 506 kbps`, each naming
  a separate audio rendition per language. Its heights are read from those
  labels, so 360p is what is fingerprinted.
  `tests/anime-stream-fingerprint-db.spec.ts` pins that shape, and the two
  fallbacks (no height anyone, nothing ≤480p).
- **Only the minutes it needs.** `-ss` before the input seeks, then `-t`
  bounds the read; ffmpeg fetches the segments it lands in, not the episode.
- **One at a time, and never beside a download.** The job reads one episode
  at a time. If a download of the **same source** is running, it stops and
  leaves no negative row, so a later play can try again. A server that fails
  says so in the log, naming the step and the server, and the next one **in
  the ranked order** is tried; the source's own server order only breaks a
  tie between servers of the same rank.
- **A server that fails isn't remembered.** Only a successful read that found
  no shared run is a negative, for the same 14 days.
- **It says what it did**: one INFO line per season job (series, episode, how
  many in the season, how many to read) and per episode outcome (its file or
  stream, opening and ending found or not, and a negative kept), and a WARN
  for a step that failed — the resolve, the length probe, or the
  fingerprint — naming the episode and the server. The catches stay, so the
  player never waits; the log answers "why no skip on this episode"
  ([`LOGS.md`](LOGS.md)).

`tests/anime-stream-fingerprint-db.spec.ts` (the lowest 360p audio rather than
1080p, a separate audio track, a failing server passed over, no read during a
same-source download, the next-two window).

## The player

`/read/<entry>` for an episode, as for a chapter
(`src/routes/read/[entry]/VideoPlayer.svelte`; its decisions pure in
`src/lib/library/player.ts`). **The picture is the interface**: nothing on
screen but the video, and the subtitles, until a tap.

- **Playing.** HLS through [hls.js](https://github.com/video-dev/hls.js)
  (1.7.3, pinned) wherever the browser has Media Source, the browser's own
  HLS elsewhere; a file a hoster links to (an MP4, a WebM) plays as it is.
  Each episode is a player of its own (the page keys it), so NEXT starts
  afresh.
- **The chrome**, on a tap, gone after 4 s of playing (2 s after the mouse
  stops on a desktop): the reader's 64px top bar (← the series, the series
  and episode, "ANIME · S2 · EP. 7 OF 12 · 1:42 OF 24:00"), a 56px scrubber
  with buffered (the range the playhead is in, drawn in text-2 so it shows
  over a picture) and watched over 64px cells (← EP. 6, what's playing, EP. 8
  →), and in the middle −1m / −10 / pause / +10 / +1m, pause two drawn bars,
  which steps aside while BUFFERING or a server's notice holds the middle, so
  the two never overlap. A movie is not clicked through 10 s at a time: a
  minute moves either way, from these cells, from the bar's own pair on the
  devices that draw one (a TV's bar, the phone's portrait row), and from a
  remote's ⏩ ⏪ (a keyboard's own media keys, KEYS' `<< >>`). A desktop's
  bar has no minute pair: the cluster's −1m / +1m are its one place to
  press, so while the cluster steps aside a desktop moves a minute only by
  those media keys, where its keyboard has them, or by the scrubber. The scrubber ticks the opening and ending. A
  desktop adds play, VOL, PIP where the browser has picture-in-picture,
  ? KEYS and FULL SCREEN · F, and a time on hover, with the frame there above
  it (the seek preview, below).
- **The picture never tints.** The tap zone over it is a `<button>`
  (`.tapzone`) that draws nothing, so it says `data-press="off"`: otherwise a
  mouse over the picture would lay motion.css's 9% hover gradient over the
  frame. The visible controls (the cluster, the scrubber, the bar's cells)
  keep their hover. `tests/browse-player-hover.e2e.ts` holds both.
- **Taps**: on a touch screen one shows or hides the controls; a double-tap
  on the left or right third seeks 10 s, and each further tap in the burst 10
  more, said in the middle of that side. **On a mouse a click on the picture
  plays or pauses it**, as every video player's does: on a desktop the
  picture is the biggest thing on screen, and the controls are reached by
  moving the pointer. The click in the middle acts at once, and one on a side
  third waits out the double that seeks; a press that wanders more than 10px
  is a drag, and neither. A touch screen keeps show-or-hide, since there is
  no pointer to move. No swipes: on a touch screen volume and brightness are
  the device's (a pointer has VOL, below).
- **The controls come back on a move, not a jitter.** A resting mouse sends
  a pixel or two of movement all the time, which would flash the chrome in on
  every one of them; it takes 12px of travel — quickly from where the
  pointer was, or slowly from where the controls last left it. The middle
  cluster (`−1m`, `−10`, pause, `+10`, `+1m`) does not fade with the bars: it
  is all there from its first frame, since a box fading over the picture
  reads as a patch coming and going. Its ground is translucent, 70% of the
  page's, so the frame shows through while the controls are up, and its
  glyphs keep AA over a white frame and a black one.
- **The cursor goes with the controls.** The player's own CURSOR
  (`tsundoku:anime:cursor`, SETTINGS 03) is on by default (a device that
  never set it reads the readers' `tsundoku.reader.cursor`, which stood for
  it in older builds), and the player has no timer of its own: the cursor disappears exactly when the controls go
  during playback (`HIDE_MOUSE_MS` after the last move) and comes back with
  them — a move, a key, a pause. A sheet keeps both up, and so does an open
  KEYS dialog (`?`), so the cursor never hides over it or its ✕.
- **Volume.** VOL is a cell with a slider above it: its label mutes, and
  hovering it (or clicking it) opens a slider above the cell, a column of the
  bar's surface with the scrubber's track upright, which a press or a drag
  sets; the wheel over the cell or the slider steps 5 %, ↑ ↓ 10 %. Every one
  of them goes through one function (`setVolume`), and the level is
  **remembered for this device** (`tsundoku:anime:volume`, a device setting
  like DIM and quality, mirrored on the workstation and listed in SETTINGS as
  VOLUME), read once as the player mounts and given to the picture before the
  stream starts, so the next episode and the next show start where it was
  left, from their first frame. **Mute is never kept**: a muted episode does
  not leave the next one silent. A level set above 0 while muted unmutes,
  since a slider moved under MUTED would otherwise change nothing anyone
  hears. The slider is a pointer's: on a phone the VOL cell stays hidden, and
  on a TV the remote's volume is the TV's.
- **The seek preview.** Over the scrubber, while the pointer is on it (and on
  a touch screen while the thumb is dragged), the tip with the time shows the
  frame at that time above it: 160 x 90, the hairline round it, the time in
  the label face under it, and kept inside the track at either end
  (`--tip-half`). Where it comes from:
  - **A downloaded episode**: a sprite sheet the workstation cuts from the
    file with ffmpeg, one frame every 10 s at 160 x 90, ten to a row, from the
    key frames only (seconds, not a full decode), once, in the background
    after the episode's first play (the videos route asks, never a page load,
    and incognito never does; a hidden series' episode gets one too, the file
    being local). It sits beside the episode's picture
    (`covers/episodes/<id>.sprite.jpg`, served by
    `/api/anime/sprite/<id>?v=<made at>`), with a sidecar naming the file it
    was cut from: its path, size and modification time. **A sprite is only
    the file's it was made from**: every reader asks `currentSprite`
    (`src/lib/server/anime/sprites.ts`), which deletes a sheet whose file
    changed (a re-download, MOVE), went (a deleted download, a scan) or is
    another entry's (an id SQLite reused), so nothing that changes a file has
    to remember it, and no migration is needed. The tile shown is the frame
    nearest the time, at most 5 s off. Until the sheet exists the tip shows
    the time alone. **In a tab** the same sheet, each tile the key frame at or
    before its time, is drawn in the server's worker with WebCodecs and an OffscreenCanvas
    (`media/frames.ts`, "Episode pictures"), as soon as the episode is kept
    rather than at its first play, and never beside the keep of another:
    the media jobs take turns (`media/turn.ts`).
  - **A stream**: no sprite, which would mean reading the whole episode.
    The player keeps a second, hidden picture on the server's **lowest**
    quality, through the same loopback addresses, seeks it to the time under
    the pointer after it rests there 150 ms, and draws the frame to a canvas
    (`src/routes/read/[entry]/seek-preview.ts`). **It fetches only while the
    pointer is on the bar**: nothing until the first stop
    (`autoStartLoad: false`), then the one segment the time falls in (a
    buffer goal of 1 s, no back buffer), and `stopLoad()` once the frame is
    drawn and when the pointer leaves. Only the latest stop stops the load:
    a stop still waiting on a slow engine when the next begins gives up
    without stopping the next one's segment. **A playlist later than the
    stop's second**: the stop gives up at its second, and when the playlist
    comes it starts nothing, since a stop has happened since (a `stopped`
    counter that `stop()` bumps) or a later stop began; the pointer gone
    meanwhile, nothing is fetched off the bar. Before the playlist is in,
    `stop()` leaves hls.js alone: nothing loads then but the playlist, and
    hls.js's `stopLoad()` destroys that request in flight, after which
    MANIFEST_PARSED never comes and the preview would show the time alone for
    the rest of the episode. A playlist that fails past hls.js's own retry
    (a fatal error) gives that stop up, and the next stop opens a fresh
    player and asks again; its rejection is answered (the stop's race
    observes it), so it never reaches the page as an unhandled one, and the
    case asserts no `pageerror`. **The first stop on a fresh page** may wait
    on hls.js's chunk: it counts itself before that wait, and when the chunk
    comes it opens nothing if the pointer left, a later stop began, or the
    page is being left (`beforeNavigate` ends the stop as the way out starts;
    `onDestroy` too). The player stays mounted until the next page's data has
    loaded — SvelteKit swaps the page only after its load, so a chunk
    arriving in that window would open a preview behind the way out;
    `out:leave` is on the player's sheets, not on the player. hls.js is
    loaded only for a playlist: a plain file's preview is the browser's own
    picture and never waits on it. **A plain file as the lowest quality** (a
    hoster's MP4 or WebM): the hidden picture reads its header
    (`preload = 'metadata'`; `none` holds back even the seek's own read, so
    such a stream would never have a frame) and then the bytes at the time
    asked, a few Range requests a stop. A file has no `stopLoad()`, and after
    a seek the browser reads on past the frame, so when the pointer leaves
    the file is let go (`leave()`) and the next stop opens it again from its
    header: no Range off the bar. `tests/browse-player-preview.e2e.ts` counts
    both, against a fake hoster that caps each Range answer and can be slow.
    A server whose lowest quality is above 480p, or of unknown height, and a
    stop that takes over 1 s show the time alone. A frame is shown only near
    the time it was drawn for (half a percent of the episode, at least a
    second; `nearFrame`): moved on, the tip shows the new time alone until
    that time's frame comes, never the last stop's picture over it.
  - **A TV**: no pointer, so ← → (and ⏩ ⏪) with the bar up show, for as
    long as the move's flash is up (900 ms after the last press), the tip
    over the bar at the time they landed on, with a downloaded episode's
    sprite tile above it, kept inside the track at either end as the
    pointer's is (the same `tip` snippet, at `seekFlash.to`). A run of
    presses moves the tile with each. A stream's bar keeps the time alone
    and no tip: its hidden second picture fetches a segment a stop, which
    suits a pointer resting on the bar, not a remote's run of presses, and
    nothing was measured to say a TV should pay for it. A downloaded
    episode with no sprite yet has no tip either. `tests/tv-player.e2e.ts`,
    "the seek preview on a TV".
- **Keys**: space, ← →, ↑ ↓ (volume), F, M, C (subtitles), S (skip), N (next),
  Esc (full screen, then the player), ? (the KEYS sheet). A remote's media
  keys work on every device: ▶❚❚ plays or pauses, ⏩ ⏪ seek a minute, ⏭ the
  next episode and ⏮ the previous one — harmless where nothing sends them,
  and the only player keys a remote has ([`TV.md`](TV.md)). A press of ⏩ or
  ⏪ is a minute; a held one steps again every 500 ms, about two minutes a
  second, because a remote's repeats arrive as fresh keydowns with no repeat
  flag on them (the Android app's `Keys.dispatchScript`) and the player paces
  them itself. Releasing the key ends the pace, so the next press moves a
  minute however soon it comes. ← → stay 10 s on every device, and on a TV,
  SKIP INTRO, SKIP ENDING and the next-episode card's PLAY NOW → take focus
  when they are offered, so OK presses them. I, O and ENTER are MARK IN,
  MARK OUT and KEEP for a clip ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "Clips"),
  ENTER only while no other control has focus; a TV makes no clip, so they
  are not its keys and its KEYS list leaves them out.
  KEYS' rows scroll under its head, each a stop, so a TV's pad walks to the
  last. Unlike READING ([`READER.md`](READER.md)) it has no
  `scroll-padding-top`: the head sits outside the scroller (`.krows`), and a
  row's mark is drawn inside the row (`data-focus-mark="in"`), so nothing
  covers or clips a focused row; a padding would only leave a sliver of the
  row above. BACK closes it, and focus goes back to the control that had it.
- **The settings sheet**, the middle cell ("JA · EN SUBS · 1080P · 1×"): a
  520px side sheet with the picture playing beside it. QUALITY (this
  server's), SERVER (the hosters by name, the one playing and the ones that
  stopped), AUDIO where there's a choice (a stream's separate audio, or a
  downloaded file's tracks; while the workstation is out of reach, a
  downloaded file's row stays and offers the file's own track alone: "A
  downloaded copy always wins"), SUBTITLES (OFF, each language, and the LOOK
  cell, below; "IN THE PICTURE" where there are no tracks, with a second line
  saying the look is set where a track plays, or in SETTINGS), SPEED, DIM.
  Qualities are named by height (`2160P`, `qualityName`), never a source's
  "2160p (3840x2160) - 7.42 Mbps", and a server says "UP TO 2160P". Audio and
  subtitle tracks carry to every episode of the series and to every other
  anime; how the subtitles look is the library's, one value for every series
  (below). The workstation keeps the tracks (`series_player`, migration 53;
  `server/anime/choices.ts`), so SETTINGS can set a default and list the
  series that differ ([`SETTINGS.md`](SETTINGS.md), "03 — Watching"). An
  episode starts on this series' choice, else SETTINGS' default, else the
  last choice on any anime, then the source's first audio track (its
  original) and subtitles in the device's language (`startTracks`), worked
  out again for each server until a choice is made. Incognito keeps no
  choice. Speed is this episode's; DIM and volume are this device's,
  mirrored on the workstation like every device setting. QUALITY is the
  device's from SETTINGS alone (`tsundoku:anime:quality`): the sheet's
  QUALITY row, and the no-server panel's CHOOSE that opens it, choose for this
  episode only, and NEVER LOWER keeps that height until the episode ends. The
  next episode starts on the device's QUALITY again (the page keys the player
  on the episode, so nothing carries over). The sheet ends with ALL SETTINGS →.
  Opened by a key (Enter on the cell, a TV's OK, CHOOSE), it puts focus on
  the quality in use, so a second Enter keeps it; with none in use (a height
  NEVER LOWER refused), on the first quality, never the sheet's ✕
  (`tests/browse-player-stall.e2e.ts`, `tests/tv-player.e2e.ts`).
- **The settings sheet's languages.** A language is its short code
  everywhere in a row -- `JA`, `EN`, `PT-BR`, `ES-419`, `ZH-HANT`, `NB` -- and
  its name in full is the cell's `title` and accessible name ("Portuguese
  (Brazil)", "Norwegian Bokmål"). `langCode` (`src/lib/library/streams.ts`)
  reads whatever the source wrote ("Hungarian", "hun", "hu", "Magyar",
  "Chinese (Traditional)", "zh-TW", "Norwegian (nob)") against one table of
  about 75 languages, their ISO 639-2 letters and their own names; the
  variants a viewer actually picks between are kept (Brazilian Portuguese,
  Latin American Spanish, Traditional and Simplified Chinese, Canadian
  French), every other region is the language (`en-US` is EN). A name nobody
  knows is cut to a code of its own, with the name itself as the title, so
  no cell ever holds a whole word: its first word when that is two or three
  letters, else its first three letters (Klingon is KLI), in ASCII with the
  accents dropped. A cut that is itself an alias in the table is that
  alias's language when the name plausibly is it, its first word and the
  English name a prefix of each other or a short list of countries
  (Indonesia cuts to IND, which is ID; China is ZH, Vietnam VI); otherwise
  it is the first letter and the first two later ones no language holds
  (Chichewa cuts to Chinese's CHI and is CHC, Greenlandic GRN), so an
  unknown track never takes a known one's code. A label with no Latin
  letters left, blank or in another script ("Тагальский"), is UND, named
  Unknown when it is blank. So every code the sheet shows is one `langCode`
  gives back unchanged and one the workstation keeps as a choice (two or
  three capitals, then up to two parts: PT-BR, ES-419, UND-2). Two tracks of
  one list that still come to one code are told apart as ES and ES-2
  (`trackCodes`). The server sends each track's code and name (`langName`);
  a downloaded file's tracks have codes alone, and the player names them
  from the code. **AUDIO and SUBTITLES are a grid of equal cells** (at least
  60px wide, 44px high, the house tap size), as many to a line as fit -- six
  in the 520px sheet, four on a TV's 420px panel, three on a phone --
  wrapping onto further lines, which a D-pad crosses as any grid. **Past
  twelve languages** a row shows only OFF, the one on, the series' or
  SETTINGS' choice, the device's language and English (for audio the
  original too), in the source's order, then **MORE · N**, which opens every
  language as a list in the same sheet, one a line, named in full with its
  code at the right. Picking from it closes it and puts focus on the pick's
  cell, which the row now shows; BACK closes the list before the sheet, and
  focus goes back to MORE, or, once MORE is gone (offline, a downloaded
  file's AUDIO row down to its own track), to the row's lit cell.
  Twelve is two lines of the sheet's six: past it the row grows taller than
  the rest of the sheet together (on a TV, three lines already), and a
  VidStreaming episode can carry 11 audio languages and a few dozen
  subtitles, so its audio wraps and its subtitles collapse. A remembered
  choice is the track that carries its code, as it is: ES-2 is the second
  Spanish, on the next episode and as the row's cell that is on, never the
  first. Only a choice no track carries is read again, as the track it meant
  (`matchLang`), so a choice stored under another spelling still finds its
  track: `PT` finds PT-BR, `HUN` finds HU, `IND` finds ID, and ES-2 finds ES
  where only one Spanish is offered. Downloads keep and tag tracks by the
  language alone, since AUDIO KEPT names languages and Matroska's tag has no
  variant.
- **Subtitles** are drawn by tsundoku from the WebVTT, in IBM Plex Sans,
  in **the library's look**. The one place the browser
  may draw them instead is its own picture-in-picture (below), from a native
  `<track>` of the same WebVTT, which the page keeps showing but draws
  invisibly, so the page never shows a line twice.
- **The look** (the handoff's `Sub-Look`, `Sub-Frame` and `Sub-Settings`, in
  the design repository's `handoffs/subtitle-look/`) is one value for the
  whole library, the TV included, kept on the workstation as JSON under
  `anime_sub_look` (`look()` and `setLook()` in `server/anime/choices.ts`):
  SIZE 70 % to 140 % in seven steps (80, 100 and 125 were S, M and L),
  COLOUR white, soft, yellow or cyan (the line's own values, `SUB_COLORS` in
  `player.ts`, never app tokens and never the accent), BACKGROUND a black box
  at none, 60 %, 80 % or solid, OUTLINE none, shadow, thin or thick, and
  POSITION bottom, raised or top. Left alone it is today's look, `100% ·
WHITE · BOX 60%`, the default, and stored as nothing. Every write, from the
  player or SETTINGS, goes through one pure check, `validLook`: known values
  only, and **the readability guard**: with no box the outline is THIN or
  THICK, so pressing NONE while the outline is NONE or SHADOW moves it to
  THIN (`pressLook`), and the page says so in a band with UNDO, which puts
  the box back. A stored value that is not a look reads as today's
  (`readLook`), never a crash. The look arrives with the page's data beside
  the tracks, so the first line is already drawn in it.
- **SUBTITLES › LOOK.** The SUBTITLES row's LOOK cell names the look,
  leaving out what is today's ("110% · YELLOW · BOX 60%"), and opens the
  look's page in the same sheet, as MORE does: ← and BACK go back to the
  LOOK cell, and a second BACK closes the sheet. SIZE is − and + with the
  step and this device's pixels between ("33 PX ON THIS SCREEN", "14 PX
  UPRIGHT · 20 TURNED"); COLOUR, BACKGROUND, OUTLINE and POSITION are rows of
  cells; RESET · TODAY'S LOOK goes back to the default. While the page is
  open the line never leaves: the cue on screen, else the last one shown,
  else the next in the track, else a sample line, held through a pause, at
  its position with the controls hidden; the scrim is clear, so the picture
  beside the sheet is seen as it will be watched, and held upright the sheet
  starts under the picture's band. Each press posts the whole look to
  `POST /api/anime/look` (`keepalive`, as a track's choice does). Offline the
  page shows the last look it had with its cells dimmed and `○ NEEDS THE
WORKSTATION`. **In incognito** the look applies and a change lasts until
  incognito ends: it is kept in the tab's session storage, read only while
  the page is incognito and dropped by the first player page that is not, so
  it can never outlive incognito; the page says so with incognito's dashed
  edge and offers **KEEP IT**, which posts the look on purpose (the route
  keeps nothing from incognito without it). **On a TV** − and + are two
  stops: OK on + steps and keeps focus, and at 140 % + dims and focus goes to
  −; ↑ ↓ move a row, landing on the cell that is on; ← → walk a row, passing
  over a dimmed cell. The page is `data-focus-off`, so these are its own
  keys; BACK stays the focus layer's.
- **The line's size** is the look's step of each device's base, the
  handoff's 05: a share of the picture's height as seen from that device's
  distance. A tablet's 720px picture draws 30px at 100 % (4.2 %), a turned
  phone's 390px 20px (5.1 %), a TV's 540px 26px (4.8 %), and a desktop
  follows its window, 3.15 % of the 16:9 picture the viewport holds (26px in
  a 1440 × 900 window, 34px full screen at 1080). Held upright the picture is
  a band and 100 % is 4.2 % of it, never under 14 (14 on a phone, 19 on a
  tablet). No step is ever under 12px. The bases are CSS (`--sub-base` per
  device in the player's media blocks), so the first paint is right; whole
  pixels where the browser has `round()`. Before this the line carried an
  inline 30px that beat every device's own base, so with nothing changed a
  turned phone's line is now 20 and a desktop window's 26, as the handoff
  says: the colour, box, outline and position are exactly as they were.
- **The line's place** is `lineClear(position, sides)` in `player.ts`: the
  edge is the larger of the position's share of the picture (BOTTOM and TOP
  7 %, RAISED 18 %) and 20px clear of what is up on that side (the bar; 16px
  above SKIP INTRO, the next-episode card or RESUMED AT; for TOP, the top
  bar). It is measured each time one of them comes or goes, the sheet opens
  or the picture's size changes, and moves in 0.15 s. More lines grow away
  from the edge that clears. With the sheet open the line centres in the
  picture beside it. Held upright, BOTTOM and RAISED both sit 8px over the
  band's bottom and TOP 8px under its top: nothing is over the band.
- **Picture-in-picture.** A video's own picture-in-picture moves only the
  `<video>`, which would leave tsundoku's drawn subtitles on the page. So, by
  browser (`src/routes/read/[entry]/pip.ts`):
  - **Chrome and Edge on a desktop** (Document Picture-in-Picture, since
    116), **and Firefox 155** (which has it too, in a secure context, beside
    the video Picture-in-Picture API; Playwright's Firefox 155 runs this
    whole path in `tests/browse-player-pip-firefox.e2e.ts`): a **PIP** cell on
    the desktop's bar moves the picture layer -- the `<video>`, the drawn
    subtitles, the dim -- into a floating window of its own, with the page's
    stylesheets copied in (Svelte's scoped styles live there, and a node
    moved into another document no longer sees them), and the page says IN
    PICTURE-IN-PICTURE where the picture was. The line follows the look
    there: its 100 % is 4.2 % of the window's picture (never under 14), and
    with no controls in the window it sits at its position's share of the
    window's picture, never moving (`.stage.pip`). A subtitle change on the page (the sheet, C) shows in the
    window at once: it is the same element. The window answers on its own: a
    mouse's click on the picture plays or pauses it, as on the page, and the
    player's keys (Space, ← →, ↑ ↓, M, C, N) work with the window focused,
    except Escape, which brings the picture back rather than leaving the page
    behind it. It needs listeners of its own, added when it opens and removed
    when the picture comes back: the picture's pointer handlers are Svelte's
    delegated ones, heard on the page's root, and the keys are the page's
    window, so neither hears the floating window's document. There are no
    controls in it. Every way out puts the picture back in the page, the same
    `<video>` still playing: PIP · ON, the window's own close (its
    `pagehide`), and NEXT or leaving the page, which close the window too
    rather than leave it empty (a new window needs a press, so NEXT does not
    carry it over to the next episode). The browser's own PiP button keeps
    doing what it does, as below.
  - **A video's own picture-in-picture** (the browser's own PiP button or
    toggle anywhere, and the PIP cell where Document PiP is missing, as in
    Safari): the `<video>` alone goes. The subtitles chosen are on it as a
    native `<track kind="subtitles">` of the same WebVTT, `showing` all the
    time, so a PiP window has cues to read whether or not the browser tells
    the page it opened; the page draws those cues invisibly
    (`video.cueless::cue`, transparent), so tsundoku's line is the only one
    on the page, and plainly while the browser says its PiP has the picture
    (`enterpictureinpicture` to `leavepictureinpicture`). Subtitles off is
    no track at all; a language changed in PiP is the new track, shown at
    once. What is tested is the page's side, in Chromium and Firefox: the
    track showing with its cue active, no native cue box on the page, and
    the plain drawing between enter and leave. Whether a browser's own PiP
    window draws the track is under "Limits". The look promises nothing
    there: the page's notice where the picture was says "SUBTITLES THERE ARE
    THE BROWSER'S, IF IT SHOWS THEM", and the LOOK page says nothing of it.
  - **A system caption style** (Windows, macOS or Android's accessibility
    captions): Chromium writes it as inline style on the native cue box, and
    inline style beats a normal author rule, so the three declarations of
    `video.cueless::cue` are `!important`, which beats inline normal style.
  - **A phone**: the PIP cell is a desktop's; on a phone, the system's own
    PiP is the video's own path above.
  - **A TV** has no PIP cell.
- **SKIP INTRO / SKIP ENDING** wherever an opening or an ending is known --
  the source's, AniSkip's or a fingerprint's ("Openings and endings") --
  alone for 8 s, then with the controls. SKIP ENDING marks the episode
  watched as it is pressed.
- **On a TV** ([`TV.md`](TV.md)) the controls are a D-pad row: the picture
  until a key, then, when no offer is up, focus on ▶❚❚ and all eight cells on
  one line — ▶❚❚, −1m, −10, +10, +1m, ← EP. n, the cell naming the stream
  (which opens the settings), EP. n+1 → — under a 60px scrubber, inside the
  28px safe margin. The two minute cells are stops in that order, so the pad
  reaches them the same way it reaches the rest. With no offer up, OK on the
  picture brings the bar and that focus; BACK hides it, then leaves for the
  series. SKIP INTRO (or SKIP ENDING), where offered, shows alone and takes
  focus itself, as the next-episode card's PLAY NOW → does: OK presses the
  focused button, ↑ is a no-op while the bar is down, and ↓ brings the bar
  with focus on the seek bar. The settings sheet is the 420px panel from the
  right that every sheet is there, with the picture playing at the left, and
  it keeps its focus when a server fails over and the rows redraw under it,
  or the connection goes and the AUDIO row drops the focused cell: focus goes
  to the panel's start, with no key (`tests/tv-player.e2e.ts`).
  Nothing changes off a TV: the cluster in the middle is the thumb's, and the
  player's own arrows stay the reader's when the bar is hidden.
- **Resume**: RESUMED AT 9:28, with FROM 0:00, for 5 s; an episode past its
  ending's start (or its last 3 %) opens from 0:00.
- **Servers fail all the time.** A stall of 15 s, or a server that stops,
  moves to the next at the same second by itself; BUFFERING says what it
  waits on and offers SERVER 2 NOW →, and a switch says which stopped where.
  **Where its host said why, so does the player** ("Streams" has the three
  kinds; the words are `hostLine`, `hostShort` and `hostReasons` in
  `src/lib/library/player.ts`): HOST REFUSED, HOST OVER LIMIT or NOT A VIDEO
  under STOPPED AT on the server's row of that notice, after its STOPPED on the
  sheet's SERVER row, where it stays, and counted in NO SERVER's prose ("none
  of them sent video: 2 were refused by their hosts …"), with NEVER LOWER on
  too ("None of its servers sent video: …" in NOTHING KEEPS THE QUALITY's).
  A fresh list starts the count over, so a fresh list NEVER LOWER refuses
  ends on that panel with no reasons: nothing has failed since it came. The move never waits
  for the reason: it fills the row in when it comes. **The notice is up for 4 s,
  and for as long as its CHOOSE has focus**, when it says PLAYING once the next
  server does; BACK or moving on puts it away. On a TV with
  the bar hidden, ↑ goes straight to CHOOSE while the notice is up; with it
  shown, ↑ past the seek bar does. Off a TV, Tab does.
  Held upright it is taller than the picture, so it is drawn under the seek
  bar, over the controls there; BUFFERING is shorter, and held upright sits
  over the waiting picture, above the controls, so its SERVER n NOW → can be
  pressed. **A server chosen by hand** (BUFFERING's SERVER n NOW →, the
  sheet's SERVER row) plays at the height playing now if it has it, else at
  the quality this device starts it on (`capIndex`): a phone at 720 pressing
  a server of 1080 and 480 plays 480, never its 1080. Only the setting-off
  move by itself takes a server's first quality when the height is missing.
  After the last, the list is asked for afresh once (a stream that
  stopped may have gone stale), then NO SERVER ANSWERED with TRY AGAIN. **With no
  server left to move to, a stall first drops one quality on the same
  server** (`stallStep`), at the same second, for this episode only, saying
  "1080P COULDN'T KEEP UP"; BUFFERING names the drop and offers 720P NOW →.
  KickAssAnime has one server, and its 1080p runs at 20–34 Mbps through a
  heavy scene (measured on one episode: segments of 13–25 MB for 6 s against
  a label of 4.58 Mbps): a link that can't carry it stalls there on every
  try. A fatal error still moves servers, never quality: that's a server
  broken, not a link too thin.
- **NEVER LOWER** (`keepServer`, `keepPick` and their one rule `keptIndex` in
  `src/lib/library/player.ts`): the
  device setting beside QUALITY, also a row in the player's sheet, makes a
  stall keep the quality. It keeps buffering, the panel keeps counting and
  naming what it waits on and no lower step, and it tries once a window for a
  server that keeps the chosen height under the episode's cap (a quality
  chosen in its sheet, else the device's QUALITY): the quality this
  device would start on there (`capIndex`, the rule of every start) must be at
  least that height, and the move plays that quality. So a server is judged by
  what this device would play on it, not by its best: a phone (720) or a
  QUALITY of 720P is never moved onto a server's 1080, and a server of 1080
  and 480 plays 480 under that cap, so it keeps no 720 and is no move. With
  none, it stays and the
  panel's SERVER n NOW → and the sheet's SERVER and QUALITY rows are the way
  by hand. The servers this outage has already moved to are left for its
  length — two slow ones used to take turns, each move throwing away what the
  other had buffered — and the list is forgotten once the picture really plays
  again, or a server or quality is chosen by hand. The device's QUALITY is a
  cap, so what is really playing is the height kept: a 1080 choice on a source
  that tops out at 720 keeps 720, and an equal 720 server is a move where a 480
  one is not. With HIGHEST chosen the chosen height is the one playing; a
  server with no known quality is not a move, since moving to it could be the
  drop the setting refuses. A fatal error is filtered the same way, and asks
  the source's list afresh once: it re-attaches on the first server where the
  quality the episode's cap chooses (`capIndex`, the rule every start uses, so
  a device on 720, a phone or an episode where 720 was chosen comes back at
  720, not at a server's 1080) is at least the kept height (`keepPick`). With nowhere it ends on the no-server
  panel — "NOTHING KEEPS THE QUALITY", the height it waits at, CHOOSE and TRY
  AGAIN — rather than a dead picture or a lower quality. The refused list
  leaves nothing current, so the height being waited at outlives the refusal:
  TRY AGAIN asks for that height again (and stays on the panel while the list
  still lacks it), as does the engine's TRY AGAIN when the sources stop
  answering mid-wait. CHOOSE opens the player's sheet over the panel, and a
  server or a quality picked there is the way out: it attaches, at the second
  it stopped at, and the panel goes. A quality picked there is this
  episode's, never the device's: NEVER LOWER keeps it for the rest of the
  episode (a later stall or fatal error waits at it, and moves or re-attaches
  under it as its cap), and the next episode starts on the device's QUALITY,
  so getting past one outage at 720 does not cap every later episode. With the setting off, `stallStep` is
  exactly as above.
- **What counts as a stall** (`stallClock` in `src/lib/library/player.ts`).
  The 15 s clock runs only while the player is trying to play from a settled
  position. A seek isn't a stall, however it is made (a held ← or →, the
  media keys, the ±10 cells, the scrubber, a double-tap run, SKIP): the
  element's own `seeking` restarts the clock, so a key held for a minute
  still leaves a full 15 s after it is let go, and the BUFFERING panel (from
  2 s) can't paint while it is held. The seek's landing asks the element what
  it has (`readyState`): something to play stops the clock; nothing starts it
  afresh from the landing, because `waiting` may already have fired and won't
  again. A seek that never lands (a dead server fires no `seeked`) has been
  running from the last input, and steps a full 15 s after it. A paused
  player runs no clock; PLAY with nothing to play fires `waiting`, which
  starts one. `seconds` are whole: 15 is a full 15 s. A track's copy the
  workstation is still writing (its 503, and hls.js's ask after each)
  restarts the count that decides, not the panel's: BUFFERING stays up
  through the whole wait and counts from its start (`waitFrom` in
  `VideoPlayer.svelte`), and its line names no move at 15 S while the wait
  is a write, since none comes. Everything else that ends a count (a
  landing, a pause, a seek, a switch) ends the panel's too.
- **ANOTHER SOURCE →** comes before TRY AGAIN on every NO SERVER (never on
  SOURCES NOT ANSWERING, where the engine is down and every source would
  fail). When the same series has failed the same way on more than one
  episode, one line above the cells says so — `EPISODES 1, 2, 7 AND 8 FAILED
THE SAME WAY SINCE 1 NOV` — and the cell opens MOVE ([`MOVE.md`](MOVE.md)).
- **A reload never reports 0.** Switching server or quality, or asking the
  list afresh, destroys hls.js, and the emptied video reads 0 until the new
  stream is in. Until the video is back within 10 s of where it was heading
  (`reloadingTo`), that second is what the scrubber shows, what `page` and
  `close` send, and where a second failure picks up. Otherwise a stream that
  stopped and never came back would send 0 and wipe the episode's place: it
  would open from 0:00 again and stall at the same scene, which reads as
  "can't get past 3 minutes". A seek by hand ends the wait.
- **Waiting**: FINDING THE VIDEO with the ink line and a count of seconds; a
  site's check named at once (`/api/browse/check/<source>`) with its known
  20–45 s range drawn as a scale, never a fill. The source service not
  answering is SOURCES NOT ANSWERING, without naming the engine.
- **The next episode** offers itself from the ending's start (or 5 s before
  the end without timestamps, `OFFER_NEXT_LEAD_S`; it was 30 s, nearly half
  of a portrait drama's episode): a card, STAY or PLAY NOW →. **One episode
  flows into the next**: at the end it plays at once, with no countdown (there
  was a 5 s one until 2026.11.21). STAY on the card is the way to stop it, and
  the end then waits on the NEXT page with PLAY NOW →. Nothing plays an
  episode that cannot play, and nothing plays while the player is being left.
  **The next episode starts with the controls as the last one left them**:
  hidden if they were, through its loading and its first 3 s of picture
  (a server failing over pauses it too, and that is not the viewer), until
  the viewer touches it; reaching the end pauses the element, and that does
  not bring the controls up either. **The last episode ends on END · LAST
  AVAILABLE**, not the reader's end-of-series page with RATING: the series
  screen has the rating, and the player has no rating anywhere else. In a
  Work the next part's card takes the next-episode card's place: from the
  same moment, NEXT IN THE WORK with the next part, ▶ and WORK, never a
  countdown and never an autoplay into another series; the END · LAST
  AVAILABLE page gains the same card, still with no rating
  ([`WORKS.md`](WORKS.md), "The end of a series").
- **Portrait** (any device held upright, a phone or a tablet) puts the
  picture on top, the controls always shown beneath it, and UP NEXT below;
  **FULL is the picture alone**: the controls beneath it and UP NEXT step
  aside, the picture fills the screen, and the player draws as it does turned,
  its bar over the picture on a tap, with **EXIT FULL** in the top bar (on a
  touch screen too, where the landscape FULL SCREEN cell is otherwise not
  drawn). In a browser that is the player as the fullscreen element, the
  browser's bars gone with it; in tsundoku's own Android app it is the page's
  own (`appFull` in the player), the WebView never asked, BACK and Escape take
  it down before they leave the player, and one episode flowing into the next
  stays full ([`ANDROID.md`](ANDROID.md), "A fullscreen picture"). FULL
  **never turns the phone**: the picture follows the way the phone is held,
  so turned, a film is landscape. No `screen.orientation.lock`. **The scrubber under
  the picture seeks**: a tap goes there, a drag follows the finger with the
  time under it shown over the picture, and the whole 44px row is the
  target, not the 4px line. It is a slider like the bar's (`role="slider"`,
  its aria values, ← → when focused), it takes the pointer itself
  (`touch-action: none`), and it sits fixed under the picture with UP NEXT
  scrolling below it, so a drag never scrolls the page and its tip is never
  clipped. Both tracks measure the one the pointer is on (the hidden one is 0
  wide), and the scrubber goes by the video's own length from its
  `durationchange`, not the episode's stored length, so a seek before ▶ lands
  against the file's real end. Under the scrubber, also fixed, is the
  clip's marking row: MARK IN, MARK OUT and KEEP, three cells
  ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "Clips"); what scrolls starts below it.
- **Watching is reading.** The player sends the reader's events
  (`/api/reading`): `page` is seconds into the episode, and `length` its
  length as the player measured it, which is how an episode learns its length
  (`duration_s`). Each event also carries `durationMs`, what actually played
  (paused, buffering, a seek and a hidden page don't count;
  [`READING-LOG.md`](READING-LOG.md), "The caps"); migration 65 estimated it
  for episodes watched before the field existed. Finished at the ending's
  start or the last 3 %. Incognito sends nothing. A hidden series plays
  inside the 4px reveal frame.

`tests/player.spec.ts`, `tests/anime-reading-db.spec.ts`, the separate-audio
and file tests in `tests/anime-streams-db.spec.ts`, and the player tests in
`tests/browse-anime.e2e.ts` (the fake engine's broken server passed over,
subtitles, SKIP INTRO, the frame's literals, the sheet, the NEXT page and
STAY, WATCHED on the series; portrait), with the portrait scrubber's tap,
drag, hit area and tip at a 390×844 touch phone in
`tests/browse-player-portrait.e2e.ts`, and the sheet's languages (11 audio
and 30 subtitles, MORE, a pick remembered on the next episode, and MORE's
open list offline offering a downloaded file's own track alone) in
`tests/browse-player-languages.e2e.ts` (and, on a preview of its own, a
downloaded episode's two tracks: listed, switched at the same second and
heard, the pick kept and the next episode started on its copy, a copy that
fails, a converted copy the workstation is still writing waited for through
its 503s with the download kept, on a seek while playing, a far open
(`?t=22`, then PLAY) and a switch back to the converted track, BUFFERING
sampled every 100 ms through that wait (up, and counting on, until the
landing), a page booted offline whose file plays on, unmoved, when the
connection comes back and the outbox's send reads its data again, a choice
made elsewhere moving what plays at the same second when that data comes,
and offline
the row offering the file's own track alone, unlit while a copy plays on and
attaching nothing when pressed), at the TV's 420px panel
by D-pad in `tests/tv-player.e2e.ts`, and their codes in
`tests/streams.spec.ts`. A host's reason, and CHOOSE by the keyboard, are in
`tests/browse-player-host-refused.e2e.ts`, and by a remote in
`tests/tv-player-host-refused.e2e.ts`. The
subtitle look: its domain in `tests/player.spec.ts`, its storage in
`tests/settings-db.spec.ts` and `tests/migrations-db.spec.ts` (migration 89),
the page, each control on the line, RESET, the guard, incognito and the
sizes per device in `tests/browse-player-look.e2e.ts`, by pad in
`tests/tv-player.e2e.ts`, and our picture-in-picture window in
`tests/browse-player-pip.e2e.ts`. The clip
is `tests/fixtures/video/clip.webm`, VP9 and Opus: Playwright's Chromium has
no H.264.

### Where it departs from the handoff

- **A phone's portrait row is six cells, not four.** `Index Player.dc.html`
  (the design repository's `design/handoff/`, :284-289) draws four cells
  under the picture, the stream's reading `EN · 720P`. The row is −1m, −10,
  ▶❚❚, +10, +1m and the stream, so that both minute steps are a tap away, and
  six cells at 360 px leave the stream 60 px, where `EN · 720P` wraps. So the
  stream cell shows the subtitle code alone with subtitles on (`EN`) and the
  quality alone without them (`720P`): the owner kept that short label
  (2026-11-30), and the quality is read in the sheet. A code too wide for
  60 px, the second track of a variant language (`ZH-HANT-2`, `ES-419-2`,
  from `trackCodes`), is cut with an ellipsis on one line rather than broken
  at its hyphens. It is cut only below about 430 px wide, so only on a phone,
  where no tooltip shows, and the cell has no title. The sheet's subtitle
  cells cut it the same way at a phone's width (`ZH-HANT…` beside `ZH-HANT`),
  so on a phone the code is read whole nowhere: the two tracks are told apart
  there by the cut and their order, and both carry the track's name. The
  codes themselves are not shortened, since `-2` is what the sheet keys a
  track by and a remembered choice is matched against. The cell's accessible
  name carries both values and what it opens, "Playback settings, English
  subtitles, 720P" (the track's name in full, as the language cells name
  themselves; "subtitles off" with none, "subtitles in the picture" for a
  burned-in stream; `streamCellName` in `src/lib/library/player.ts`). The
  handoff is a verbatim mirror and is not edited for this; the design
  repository's notes carry the departure. The tablet's and desktop's bar and
  a TV's row are the one `.cell.grow`, which reads the whole of `playing`
  ("JA · EN SUBS · 1080P · 1×") as its text and its name.
- **A clip played here promises nothing of the look.** The handoff (Q2)
  asks the look of a clip played in the app and of one burned in. A clip on
  `/highlights` plays in a plain `<video controls>`, which draws no line of
  ours, so nothing is built for playback: the handoff's own "if only the
  latter, the clip promises nothing". A clip burned into an MP4 is cut in the
  look ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "The MP4").
- **The burned line's face is Plex for Latin text only.** The release ships
  IBM Plex Sans as TTF beside its ffmpeg and the export points fontconfig at
  it ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "The MP4"), so a workstation without
  Plex burns Latin text in Plex; another script (Japanese, Cyrillic) falls
  back to the machine's own fonts, and an ffmpeg that isn't the bundle's
  finds only the machine's. The size, colour, box, outline and place are the
  look's.
- **Each series' subtitle size is gone.** The handoff makes the look the
  library's, so migration 89 took the size once (SETTINGS' default if set,
  else the last choice, else M), wrote it into the look as 80, 100 or 125 %,
  and dropped it from every series' choice: the owner's decision.

### What it does not do yet

- A clip played on `/highlights` draws the browser's own controls and no
  line of ours, so it does not follow the look.
- The burned-in line is drawn in IBM Plex for Latin text only: the bundle
  ships Plex's `latin` subset, and other scripts take the machine's fonts.
- The browser's own picture-in-picture draws the track its own way: the
  look cannot reach it.

## Downloading

Streaming is the default; DOWNLOAD and SELECT keep episodes, for keeping a
series and for watching away from home (`src/lib/server/anime/download.ts`,
pure parts in `src/lib/library/anime-files.ts`).

- **Jellyfin's TV layout**, so a Jellyfin library can be pointed at the
  folder for watching on the TV:

  ```
  $LIBRARY_ROOT/Anime/<Series>/tvshow.nfo, poster.jpg
  $LIBRARY_ROOT/Anime/<Series>/Season 01/<Series> S01E07 <Title>.mkv, and its .nfo
  ```

  A show's and a film's go under `Shows/` and `Movies/` the same way
  ([`FILMS-SHOWS.md`](FILMS-SHOWS.md); [`DOWNLOADS.md`](DOWNLOADS.md), "Where
  files go").

  `Season NN` zero-padded; a source without seasons is season 1 with its own
  (absolute) numbers. The year Jellyfin likes after the name
  (`<Series> (<year>)`) is left out: Aniyomi gives none, and a guess would be
  worse. A **hidden series goes under `Anime (hidden)/`**, never under the
  folder a Jellyfin library reads (Jellyfin has no reveal). The folder is
  fixed at the first download (`anime_series`, migration 48): files aren't
  renamed when a title is edited here, and a series hidden later keeps its
  folder.

  **A season may have a folder of its own** ([`WORKS.md`](WORKS.md),
  "Per-season sources"): `series_season_facts.folder`, fixed the same way,
  `episodePlace` in `anime/download.ts`. A season with a row whose folder is
  set keeps it. **A season with files stays where they are**, in the series'
  folder or in the folder of a season it shared a source with, whatever its
  row now names: a MOVE re-keys a season and moves no file
  ([`MOVE.md`](MOVE.md), "A season with a source of its own"). One with no
  files, a source of its own and no folder yet gets one at its first
  download, named by what the source calls it, walked past any name a series
  or another season holds (`freeFolder`). Two seasons sharing one source
  share the folder one row holds. Everything else, **a season with no row
  included**, is the series' folder, as above. A season's own folder has its
  own `tvshow.nfo` naming **that season's key** and that season's link, which
  is what the importer folds it back onto the series by; its files are named
  from the series' folder (`../Other/Season 02/…`), so each folder answers
  only for its own on a rescan. **The order the folders are found in changes
  no file's name or place.** A series with no folder yet is named from the
  first one to arrive, even a season's; when its own arrives, every file it
  knows is named again from there, one marked gone included, in the same
  transaction, which is not an arrival (`nameFilesFrom`, `import/write.ts`).
  The order does decide the status and the synopsis: a folder fills them only
  while they are empty, so the first folder to arrive gives them.

- **One MKV an episode**: ffmpeg copies the video, each separate audio track
  and each subtitle track (as SubRip, which every player reads) into one
  Matroska file. **Which tracks** is SETTINGS' DOWNLOADING: every track by
  default, or the original (the source's first audio) and the languages
  chosen under AUDIO KEPT; subtitles all, or AS AUDIO for those in a kept
  audio's language (`keptTracks`), by language alone: an ES-419 track is kept
  by ES and tagged `spa`. New downloads only. Each track is tagged with its
  language's ISO 639-2 code, from the player's one table (`iso3`: `hun`,
  `nob`; `und` only for a language it lacks). The file is written beside its
  place and renamed. The NFOs are Jellyfin's (`tvshow`, `episodedetails`) and
  carry tsundoku's keys as `<uniqueid type="tsundoku">`, with AniList and MAL
  ids where the series is linked to an anime's entry (a manga's ids would
  have Jellyfin's plugins fetch another work). They are the show's ids
  (`showEntry` in `season-links.ts`): season 1's link, else the earliest
  season linked, part 1 first, read from the season rows, so a show with only
  season 2 linked names season 2's entry rather than none. A season linked to
  a manga is passed over for the next one that is an anime's. `series_links`
  answers only for a show with no season rows, which after migration 68 no
  linked anime is. An `.nfo` already written is rewritten at the series' next
  download. `poster.jpg` is the library's own cover.
- **ffmpeg fetches nothing itself.** Its inputs are a loopback proxy inside
  the app that serves only the tokens `streams.ts` handed out, and only with a
  per-process secret header, so every request a download makes passes the
  same guard the player's do: internet only, the engine only where the engine
  named it. A playlist can't aim ffmpeg at the workstation.
- **Its own lane** of the one queue (`QueueRow.kind`, `'anime'`): one episode
  at a time beside the chapters' and novels' workers, so a 400 MB episode
  never holds up a 3 MB chapter. Streams are resolved right before (they go
  stale), and a source that answers with no videos is asked again after 10 s
  and 30 s (`REASK_MS`) before the queue counts a try; each server's stream
  at the chosen height is tried in the source's order, and ffmpeg's progress
  is the queue's share (DOWNLOADING · 38%). The DOWNLOADS screen draws
  EPISODES and CHAPTERS apart, each lane its own band. The episode lane's
  band says a percentage, not bytes and a speed: ffmpeg reports time, not
  bytes, and the size is an estimate.
- **A host that turned the file away is the try's reason**, in the player's
  words with the server's name (`ROSEBAY · THE HOST REFUSED THIS VIDEO`,
  in `download_queue.error`): ffmpeg says only that its input failed, so
  what the host answered during the try is read from the streams' own record
  ("Streams"), the length probe's request included. It is the try's newest
  failure under that stream: a refusal followed by a 5xx or a timeout is no
  host's reason. With several servers it is the last one's. `/downloads` says it on an episode's FAILED row, without the
  server: `FAILED · THE HOST REFUSED THIS VIDEO · 3 TRIES`. The queue's
  `failure` stays `source`, so it is tried again as any source's failure is.
- **An engine that isn't answering is no try**, as for a chapter
  ([`DOWNLOADS.md`](DOWNLOADS.md), "The queue and the worker"): the episode stays QUEUED
  with `failure = 'down'`, its tries untouched, and is asked again in 30 s
  (`DOWN_WAIT_MS`). That holds for the list refused, and for an engine that
  stops after giving it (a container restarting mid-episode), which reaches
  the lane only as ffmpeg's failed input: such a failure waits only when the
  client's mark that the engine isn't answering was set during this try
  (`engineDownSince`, `runAnimeOnce`). An older mark doesn't count: a list
  that times out, or a source with no extension installed, clears nothing,
  and those spend their try. An
  engine that stops in the middle of a stream it was sending is not caught
  this way: ffmpeg takes the cut for the stream's end.
- **No room is no try either**, on a computer as in a tab
  ([`DOWNLOADS.md`](DOWNLOADS.md), "A full device waits"): the episode stays
  QUEUED with `failure = 'full'` and the whole lane waits. On a computer the
  room is the disk's, asked before each episode for what its series' episodes
  here weigh on average, else 1 GB (`UNKNOWN_EPISODE`), since ffmpeg can't say
  before it writes. A disk that fills under ffmpeg anyway is the line
  `No space left on device` among what it printed (its last line names
  nothing), read as no room, not as the source's failure: its part is
  removed, no other server is tried, and the lane holds until the disk has
  more than the try took: the bytes ffmpeg had written and all that was free
  at the refusal, each with 64 MB more (`provenNeed`, `engine/lane.ts`). A
  file removed asks the room again, and does not let the episode go below
  that.
- **Quality**: SETTINGS · EPISODES (1080P by default, 720P, 360P); ALL's
  confirmation asks again for its episodes, with each height's ABOUT size
  from the source's bitrate (`/api/anime/series/<id>/sizes`: one episode's
  playlists, BANDWIDTH times the length) and the room left on the disk. A
  height is kept per episode (`anime_episodes.quality`).
- **The importer** (`src/lib/server/import/anime.ts`, the scan's last step)
  reads every series folder with a tvshow.nfo tsundoku wrote and every
  episode with its .nfo, onto the `aniyomi:` series and episodes they name,
  through the one writer. A folder someone else put there is left alone. An
  episode file deleted from the folder is NOT DOWNLOADED again, and streams.
  A finished episode attaches the moment it's written
  ([`DOWNLOADS.md`](DOWNLOADS.md), "Attaching"); IMPORTING is only what's
  waiting on a scan.
- **A downloaded copy always wins**: the player plays the file
  (`/api/anime/file/<entry>`, Range and all; in a tab and on THIS PHONE an
  open range is answered a slice at a time, "How a video travels") and its
  subtitles out of it
  (`…/subtitle/<n>`, through ffmpeg, and the reader's own files beside it;
  in a tab, its sidecars), without asking the source at all, so it
  plays while the engine is down. If the file fails, TRY AGAIN streams.
- **A reader's subtitle files** (`readerSubtitles` in `anime-files.ts`;
  `fileTracks` in `streams.ts`; the `subtitle/[n]` route): subtitle files
  someone put beside a downloaded episode, as Jellyfin and most players
  find them, are listed after the file's own tracks.
  - **Which files**: `<stem>.<ext>`, `<stem>.<lang>.<ext>` and
    `<stem>.<lang>.<flag>.<ext>`, where `<stem>` is the episode's file name
    without its extension, `<ext>` is `srt`, `ass`, `ssa` or `vtt` in any
    case, and `<flag>` is any one part after the language (`forced`,
    `sdh`, a release's name), read and not shown. A known flag alone
    (`forced`, `sdh`, `cc`, `hi`, `default`, `full` or `signs`, as in
    `Ep 01.forced.srt`) gives no language. Each part is letters, digits,
    `-` or `_`, so `Ep 010.en.srt` is not `Ep 01`'s, and neither is
    `Ep 01.en.srt.bak`. Nor is another episode's whose name starts with
    the stem: a titleless 7 and 7.5 are `Show S01E07.mkv` and
    `Show S01E07.5.mkv`, so a first part that is all digits (a number is
    never a language) or that names a video beside it (`<stem>.<first>.mkv`,
    `.mp4` and the like) leaves the file out: `Show S01E07.5.en.srt` is
    7.5's, kept or not yet.
  - **How they are listed**: by name, after the file's own tracks, each
    coded by the language its name gives, with the file's own tracks in
    one `trackCodes` pass, so no two share a code (`en` beside an English
    track is EN-2, and a file with no language is UND).
  - **How they are read**: `…/subtitle/<n>` keeps its one shape, which the
    service worker answers and a device keeps. Past the file's own tracks,
    `n` counts on into the reader's files: the route counts the file's own
    subtitle tracks with one ffprobe and reads the rest from the folder.
    Each file goes through ffmpeg to WebVTT, so a `.vtt` is checked just
    as an `.srt` is converted, and styled ASS is drawn as plain lines, as
    an embedded track is.
  - **The encoding**: ffmpeg reads subtitle text as UTF-8 and silently
    drops a line that is not UTF-8 (measured: a Windows-1252 SRT's
    accented line vanished and ffmpeg exited 0). So a file that is not
    valid UTF-8 and has no UTF-16 mark is read as Windows-1252
    (`-sub_charenc CP1252`), which is what such files most often are. A
    file over 16 MB beside an episode is not a subtitle, and gets a 404.
  - **Apart from the tab's sidecars on purpose**: `sidecarsOf` is what a
    tab writes and reads, and its re-keep deletes every match. The
    reader's files are the reader's, so a tab lists nothing new
    ("In a tab and on THIS PHONE").
- **A downloaded file's audio tracks** (`fileTracks`, `localServer` in
  `streams.ts`; `src/lib/server/anime/repack.ts`): a file with two audio
  tracks or more lists them in its answer, coded from their tags as a
  stream's are (`trackCodes`: JA, EN, and two `spa` as ES and ES-2), and
  marks the quality with `fileTrack`, the track the file plays by itself.
  That is its first: a `<video>` plays a file's first audio track and
  offers no dependable way to pick another (measured, Chromium and Firefox,
  on two tones), and a download puts the original first (`keptTracks`).
  That track's address is the file's own; every other track's is its copy,
  `/api/anime/file/<entry>/audio/<n>`, with `n` its place among the audio
  streams, never its language. The file keeps its address, its kind and its
  bytes, since a device keeps the episode by them ("Offline"); a file with
  one track, or none, answers as it always did (`audio: []`).
  - **What the file holds** (`holds`, `FileHolds` in `src/lib/library/player.ts`, which `streams.ts` writes): the
    container and every codec as a browser's `canPlayType` and
    `isTypeSupported` take them (`containerType`, `codecString` in
    `repack.ts`; RFC 6381, `avc1.640028`, `vp09.00.40.08`, `mp4a.40.2`,
    `ac-3`), each track's channels, and each track's two copies' addresses,
    the first track and a lone one included: one track is no choice, but its
    sound may still be one the browser cannot decode. It comes from the one
    ffprobe the answer already ran, so a file that plays as it is costs no
    more than it did: same address, no ffmpeg, no second ffprobe. A codec
    that cannot be named exactly is null (a bare `avc1` is refused where
    `avc1.640028` is taken, and Chromium and Firefox answer MP3's names
    differently: measured), as is a container other than Matroska or MP4;
    the player asks nothing about a null and plays the file as it always
    has. In a tab there is no ffprobe: mediabunny reads `holds` instead,
    with no copy's address, and the player says plainly what the browser
    cannot play ("In a tab and on THIS PHONE"). THIS PHONE keeps no
    episode, so no file answers there.
  - **A copy whose sound is converted** (`?sound=aac` on the track's
    address, its pieces named `<version>.aac.<n>.m4s`): the picture
    stream-copied as in the plain copy, so it is cut at the same key frames
    and the same playlist lengths (`tests/anime-repack-db.spec.ts` compares
    both against ffmpeg's own, on VP9 whose picture starts with its sound
    and on H.264 with B-frames whose picture starts after it), and that one
    track encoded to AAC by
    ffmpeg's native `aac` encoder, at 64 kb/s a channel (128k for stereo or
    less, 384k for 5.1; `aacRate`). It is for a device that decodes the
    picture but not the sound (AC-3, E-AC-3, DTS, TrueHD), or a track no
    plain copy can carry: past 5.1 (`MOST_CHANNELS`) the track is downmixed
    to 5.1 and lists no plain copy (`copy: null`), since 7.1 AAC appends
    nothing in Chromium's MediaSource though it says it would (measured;
    Firefox plays it). That downmix (`-ac 6`) is measured from an 8-channel
    FLAC track alone: this box's ffmpeg (9.0.2) writes E-AC-3, TrueHD and DTS
    at 5.1 at most, and fed 7.1 it downmixes them itself, silently, and exits
    0 with six channels written, and it writes no DTS-HD MA at all, so no
    7.1 track of theirs could be made. Chromium plays the FLAC file as it is,
    so the downmixed copy is played in a browser only in Firefox, by
    `tests/browse-player-converted-firefox.e2e.ts`. A plain and a converted
    copy of one track are two copies, each with its own ffmpeg, folder and
    names, and never answer for each other; any other `sound` is a 404
    before anything starts.
  - **A picture the device cannot take** (`?picture=<height>` on the
    track's address, with or without `sound=aac`, its pieces named
    `<version>[.aac].p<height>[.<holder>].<n>.m4s`; `convert.ts`, and the
    runs in `repack.ts`): a copy of the track whose picture is encoded to
    H.264, 8-bit 4:2:0 (`yuv420p`) whatever the source, High profile at level
    4.2. Not the source's depth: a Main 10 picture encoded at 10 bits is
    High 10, which Firefox's MediaSource refuses (Chromium takes it:
    measured), and 8-bit is what both take. The answer names it under
    `holds.pictures`: each height offered, best first (the file's own where
    it fits 1920x1080, else 1080, then 720 and 480 below it, `pictureHeights`;
    a 320x180 file is offered at 180 alone), the codec the device is asked
    about (`avc1.64002A`, whatever encoder writes it: the most any of them
    asks of a decoder), and each track's two copies at that height. The
    answer names them without asking whether this ffmpeg has an encoder: it
    starts no ffmpeg at all, a listing or a trial included
    (`tests/anime-repack-db.spec.ts` counts them). The playlist's ask finds
    out, once per binary (`playerH264` in `src/lib/server/encoders.ts`: a
    graphics card whose trial passed, else libx264, else libopenh264), and
    answers **502** where there is none, the status a player already takes
    as a copy that failed: the file plays at the same second. A height the
    file is not offered at, or written any other way, is a 404 with nothing
    started.
    - **Its pieces are its own**, not the file's: key frames are forced on a
      4 s grid, the first frame at or past each n × 4 s, and nowhere else
      (`-g 100000 -sc_threshold 0`), and ffmpeg cuts at each one
      (`-hls_time 1`). So the playlist is written whole from the start, from
      every frame's time (`gridOf`: `cutsOf` over every frame taken as a key
      frame, in the order they are shown), and the cases hold it against the
      playlist ffmpeg writes itself to the millisecond, on 23.976 fps where a
      piece is 96 frames or 95.
    - **Runs, not one ffmpeg.** Encoding is slower than a copy by far (a
      1080p picture about 10 times real time here: 20:00 from 0 took 133.8 s
      for VP9 and 247.4 s tone-mapped), so a far second is never waited for
      from the start. The copy is written by runs, each an ffmpeg into a
      folder of its own (`r1`, `r2`, …, under the copy's), started at the
      piece asked: `-ss` before the input, `-output_ts_offset` to keep the
      clock of a run from 0, `-avoid_negative_ts disabled`,
      `movflags=+frag_discont` and `-start_number`. With those flags a run
      from any piece writes the same init byte for byte and the same picture
      times as a run from 0 (measured; without them the HLS muxer rebases
      each run to 0, and `-copyts` makes the restarted run's first piece
      24 s long), so one init serves every run, read once from the first
      run's first piece and kept; a later run whose init differs fails the
      copy rather than serve a piece under an init it was not written for.
      **A run past piece 0 reads its sound by a second input** (`soundFrom`,
      `convertArgs`), which seeks on its own, so its first piece meets the
      piece before it, which another run may have written. The HLS muxer
      splits a piece's sound at its key frame's decode time, the encoder's
      reorder delay before the cut (libx264's two frames: 83 ms at 24 fps,
      167 ms at 12; none for libopenh264), so a piece's sound starts at the
      first packet at or past that point and the piece before ends there.
      The second input seeks to that point, worked out per copy from the
      encoder's depth (`reorder` in `H264_FLAGS`) and the file's frame time
      (`frameOf`: one over the frame rate ffprobe reads, which the copy's
      constant-rate picture is made at, where the first frames' distances
      agree with it to a millisecond; else their middle, since Matroska
      writes them in milliseconds and puts 29.97 fps at 33 ms, not 33.367):
      a copied sound drops what comes before it (`-copypriorss:a 0`) and so
      starts on the very packet a run from 0's piece does; an encoded one
      is sought to the first point of a run from 0's AAC frame grid (1024
      samples from the track's start) at or past it, and its priming packet
      dropped (`noise=drop=not(n)`), so its packets fall where a run from
      0's do. `setts` moves them back onto the picture's clock. Measured at
      24 and 12 fps, Opus, FLAC and AAC copied, AC-3, FLAC and Opus encoded:
      no hole and no overlap at the first piece, the sound ahead of the
      picture by exactly what a run from 0's own piece has (66 ms for Opus
      at 24 fps, 166 at 12), and every later piece's packets the run from
      0's to the millisecond. Without the second input a copied stream keeps
      its packets from where the seek lands, the source's key frame before
      the cut, up to a whole GOP before its picture (measured: 5.7 s), and
      hls.js, which places an attach by whichever track begins first, would
      play it all that late; cut at the cut instead, the first piece's sound
      started 14 ms after it while the piece before ended 66 ms before (an
      80 ms hole at every seam, 43 ms encoded, where hls.js skipped 0.3 to
      0.6 s). The picture's input and arguments are a run from 0's but for
      the cut, and a run from 0 has one input and its arguments as before.
      The playlist's ask starts nothing; the first piece asked starts the
      first run, where it is asked (hls.js asks the init first, which starts
      a run at 0, and a first piece far from it then restarts at once: a
      restart's first piece comes in 0.3 to 1.2 s, measured).
    - **What a piece asked gets** (`serveConverted`): a piece any run wrote
      is answered from disk, so a seek back starts nothing; a piece a running
      run will reach soon is waited for, up to 8 s, as a plain copy's is
      ("soon": what that run writes in 8 s, by its own speed once it has
      written two pieces, else 8 pieces); anything else starts a run there.
      A killed run is no failure: its pieces stay and are served. A run that
      reaches a piece another already wrote stops, the rest being written.
    - **Two players on one copy, far apart**, each keep a run of their own: a
      run is the asker's to restart only while nobody else reads from it, so
      a tab at minute 2 and a tab seeking to minute 40 never restart each
      other. A player reading what a run wrote ahead of it holds that run;
      one asking where another's run writes shares it.
    - **At most two encodes run at once** on the workstation, over every copy
      (`MOST_ENCODES`), each with a quarter of its cores (`threadsEach`: 5
      threads on this 20-core box, where two at once wrote a 1080p picture at
      4.5 and 4.8 times real time, against 7.5 alone at 5 threads), since the
      owner's own install shares the box (the MP4 export runs one at a time).
      A third asker waits up to 8 s for one, then is answered 503; a run
      nobody read from for 8 s (a player gone without a word, or paused with
      its buffer full) is given to the next asker, its pieces kept. The run
      that asker starts meets the piece before it as any far run does (the
      same `startRun` and `convertArgs`), and a case reads the bytes at that
      seam on a run a takeover made.
    - **Letting go** stops by its child the run only the leaving player read
      from, and the whole copy with its last holder (`letGo` matches the
      height too: a let-go of another mode's copy changes nothing). A run
      nobody read from in two minutes gives its encode back (`IDLE_MS`).
    - **An encode slower than the picture plays never catches up**, so a
      converted copy's 503 is a stall to the player, unlike a plain one's: a
      restart's first piece comes in about a second, and a piece not written
      8 s after it was asked is an encode below real time. The stall clock
      runs (15 s), and its end leaves the copy for the file at the same
      second, as a copy that failed does, never the server failover: the
      download is right here.
    - **An HDR picture is tone-mapped** in its converted copy (a PQ or HLG
      transfer, `isHdr`; read by the copy's own head probe when it is asked
      for, never by the file's answer, which acts on no colour): to linear
      light, BT.709 primaries, Hable's curve, back to BT.709 in TV range
      (`zscale` and `tonemap`), after the scale, since the float chain is the
      costly part (1080p from 9.9 to 5.1 times real time, measured), and the
      copy tagged BT.709. Whether this ffmpeg has `zscale` and `tonemap` is
      read once per binary from its own listing (`listedFilters` in
      `encoders.ts`); without them the picture is converted as it is
      ("Limits"). A file the device decodes is never converted because its
      screen is not HDR (`matchMedia('(dynamic-range: high)')`): that would be
      the costliest thing the player does, for colours a browser may tone-map
      itself.
  - **Lower qualities** (`localServer` in `streams.ts`; `autoQualities` in
    `src/lib/library/player.ts`): DOWNLOADED lists the file first, as it
    always did (`qualities[0]`, which a device keeps and the service worker
    answers), then each height of `pictureHeights` below the file's own, each
    a converted copy with an address of its own (its first track's
    converted playlist: the QUALITY row keys its cells by address) and the
    file's tracks, `holds` and subtitles. A 1080p file offers 720 and 480; a
    2160p one 1080, 720 and 480; a 480p one, or a 320x180 one, nothing. A
    lower quality always plays from its copy at that height (`playsAs`),
    its sound copied where MediaSource takes it and AAC where not, and a
    track switch attaches that track's copy at the height, as the file's
    copies do; offline, once a copy failed, or where the device refuses the
    converted picture, it plays the file at the same second instead.
    - **Only a press starts an encode.** The automatic pickers (the start on
      the device's QUALITY or a phone's 720, NEVER LOWER's fresh list and its
      move, a failover onto DOWNLOADED, a server picked by hand, the stall
      timer's step) see the file alone (`autoQualities`), so a phone that
      opens a 1080p file it decodes plays the file, and no 720 is encoded for
      it. A lower quality attaches when picked in the QUALITY row, or by the
      BUFFERING panel's button, which names the next lower quality while the
      timer will not take it. Once an encode is wanted (the quality playing
      is converted, or the file's picture is one the device cannot take) the
      pickers see them all: the `picture` verdict's own copy then starts at
      the device's cap, and a stall steps down among the converted ones,
      then plays the file.
  - **A subtitle track drawn as pictures** (`PICTURE_SUBTITLES` in
    `repack.ts`; `burnOf`, `playsAs` in `src/lib/library/player.ts`): a
    Blu-ray's PGS, a DVD's VobSub, DVB's and DivX's tracks are pictures, and
    no WebVTT can carry them. ffmpeg refuses to write one as text ("only
    possible from text to text or bitmap to bitmap"), so the subtitle route
    answers 404 for one, as it did before, and the player draws nothing from
    it. Such a track is drawn into a converted copy instead.
    - **Named in what the file holds**: the answer's `holds.burns` lists each
      such track by its place in the quality's subtitles (an embedded
      track's place is its place among the file's subtitle streams), read
      from the one ffprobe an open already runs, by codec name. A codec
      that is neither text nor one of those (closed captions, ARIB) is left
      as it was: ffmpeg cannot overlay it. There is no `burns` where no
      picture can be converted. The track stays in SUBTITLES under its own
      code, as before.
    - **Choosing one attaches a converted copy with it drawn** (`?burn=<n>`
      after `?picture=<height>` on the copy's address, `.b<n>` in its
      pieces' names: a copy of its own, held and let go by that address).
      Its picture is the file's own at the best height offered, tone-mapped
      first where HDR, the track overlaid (`[0:v][0:s:<n>]overlay`), then
      scaled (`pictureArgs` in `convert.ts`). That is so even for a file the
      device decodes as it is: a copy is the only way the track is seen. Its
      sound is copied where MediaSource takes it, AAC where not. A lower
      quality draws it into its own copy. The player asks no WebVTT for it,
      and gives the browser's own PiP no `<track>` of it (`pipTrack`): the
      converted picture carries it into PiP, and the subtitle route would
      answer 404. The e2e case counts every ask of it, the `<track>`'s too.
      Choosing a text track or OFF after it attaches the file, or what plays
      without it, again, at the same second (`setSub` asks `switchTrack`). A
      track that is pictures picked by hand tries its copy again after one
      failed, as a picked audio track does.
    - **A choice carried starts its encode; the default never does**: the
      subtitle choice is carried to the next episode as any is
      (`startTracks`), and when the series', SETTINGS' or the last choice
      names a track that is pictures, the episode opens on its converted
      copy, and the automatic pickers then see the lower qualities as for
      any encode wanted: the reader's choice, kept as it is for a text
      track (OFF or a text track stops it). Where no choice was made, the
      device's language, else the first track, is on, among the text
      tracks only (`drawn`, the start effect's `holds.burns`): an open
      never starts an encode nobody asked for. Where the device's language
      is read as a track that is pictures (an English device, `EN` drawn
      beside a text `EN-2`), its own language's text track is on, even
      after another language's (`ES`, `EN`, `EN-2` opens on `EN-2`); the
      first text track only where none is in that language. The cost: a
      file whose only subtitles are pictures opens with subtitles off
      until one is picked. A pick is kept for the series and as the last
      choice on any anime (`choose`), so only the first open of such a
      series costs the press.
    - **Where no copy can be made or taken** (offline, after a copy failed,
      no H.264 in this ffmpeg, a device that refuses the converted picture,
      unknown codecs, a tab), the episode plays as it would without the
      track, and the track is not drawn ("Limits").
  - **The copy** is the picture stream-copied with that one track into fMP4
    HLS pieces, nothing encoded (`copyArgs`), made by one ffmpeg when its
    playlist is first asked for. The playlist is tsundoku's own, written
    whole before the copy starts, from the file's key frames (ffprobe over
    the video's packets, once per file version: 0.5 s for a 1 GB file here)
    and the cut ffmpeg's muxer makes, the first key frame at or past each
    4 s (`cutsOf`). The 4 s count from the file's start
    (`format=start_time`), not the picture's, and ffmpeg's muxer counts
    from there too: measured on H.264 with B-frames whose picture starts
    0.523 s after its sound, with a key frame 4.273 s into the file (3.75 s
    into the picture), ffmpeg cut there, as `cutsOf` does, where counting
    from the picture's start would not have. ffmpeg's playlist times its
    first piece from the picture's first frame (3.75 s), ours from the
    file's start (4.273 s), because the copy holds the sound from there;
    every other piece is the same. The pieces carry the file's own times
    either way, so the first piece's listed length is all that differs. So
    a start or a seek anywhere names its piece at once,
    and a piece ffmpeg has not reached yet is waited for, up to 8 s (inside
    hls.js's 10 s to a first byte; then a 503, which hls.js asks again). The
    init segment is answered once the first piece is whole: ffmpeg opens it
    empty and fills it then. Measured here, the copy of a 1.1 GB, 24-minute
    file reached 20 minutes in 1 to 4 s.
  - **Its pieces** go under the data folder's `repack/`, a folder to a copy
    (never the library, which a scan reads, nor the temp folder, memory on
    many servers), named by the file's version, its size and time as the
    file route's `etag`: a piece of the file as it was is a 404 for the file
    there is now. At most three copies keep pieces (`KEPT_COPIES`; a copy is
    about the file's size, so three is two tabs on two tracks and one more),
    the least recently asked going first. The three count copies of every
    sound and picture, and three still holds: a copy is about its picture's
    size in either sound mode (the sound, AAC at 384k at most, is a small
    part of it), a converted picture's is bounded by its rate (6 Mb/s at
    1080, 3 at 720, 1.5 at 480: at most 1.1 GB, 540 MB and 270 MB for 24
    minutes, less than most files it stands for), a player plays one copy
    at a time, and the encoders a converted copy holds are bounded on their
    own (two at once, above).
  - **When its ffmpeg stops**, always by the child the server holds: when
    the last player holding it lets go (below); when no piece of it was asked
    for in two minutes (`IDLE_MS`, the backstop for a player that could not
    say it left: a crash, a killed tab, a lost connection; a paused one with
    its buffer full asks for nothing, so a piece asked after that starts the
    copy again and is answered); when the file is downloaded again or deleted
    (checked at every ask and every 15 s); past the three; when the server
    stops (SIGTERM, SIGINT, `sveltekit:shutdown`). A seek never starts a
    second child: one writes from the start, and a seek past what is written
    waits for it. Nor does another track asked for stop it (two tabs, two
    tracks). ffmpeg failing (a full disk) fails the copy whole: its pieces go,
    and its pieces and its init answer 502 (its playlist still answers, from
    the key frames) only while a player holds it, or until it has gone two
    minutes unasked: the player that met the 502 attaches the file, and that
    attach lets go of the copy (below), so the failed copy is dropped at once
    and the next ask (a track picked by hand, another tab) starts a new
    ffmpeg. What a crash left in `repack/` goes at the first copy
    after a start, never at import.
  - **A player holds the copy it plays, and lets go when it leaves**
    (`letGo` in `repack.ts`). Each attach that takes a copy makes an id of
    its own (16 random bytes, in hex: `crypto.randomUUID` needs a secure
    context, which a workstation on a LAN address is not) and asks for the
    playlist with `?holder=<id>`; the server writes that id into every
    piece's name (`<version>[.aac].<id>.<n>.m4s`), so each piece asked keeps
    the hold, and a hold not asked through in two minutes is dropped. The
    id is in the name and not a query since an address is matched by its
    path (a test's route, a cache's key); a piece's cache is so per attach.
    `detach` (a track or quality switch, NEXT, the player's end) and
    `pagehide` (a reload, another site, the tab closed) send `DELETE` to the
    playlist's address with the id, through `fetch(…, { keepalive: true })`,
    which outlives the page (`sendBeacon` can only POST). The server drops
    that hold and stops the copy by its child once nobody holds it: another
    tab on the same copy keeps it playing. An unknown id changes nothing and
    answers the same 204. A page back from the back-forward cache asks on
    with its id, which holds the copy again, started again if it had gone.
    An ask with no holder holds nothing, and such a copy stops at
    `IDLE_MS`: a player from before this, still open, loses its copy when
    another tab lets go of the same one, and its next piece starts it again.
    A copy keeps at most sixteen holds (`HOLDERS_KEPT`), the least recently
    seen dropped.
  - **Every route asks the guard** (`seenEntryOr404`, then the episode row),
    pieces and the let-go included, and reads its parameters by fixed
    patterns before any path is made. In a tab and on THIS PHONE they are a 404 before anything
    starts. `tests/hidden-routes-db.spec.ts` holds that the guard refuses
    a hidden series first, before the episode's row is asked (the row
    refuses one too, so a 404 alone could be either).
  - **In the player** (`whatPlays` in `src/lib/library/player.ts`): the
    file's own track plays from the file, any other from its copy through
    hls.js. A pick in the sheet attaches again at the same second, as a
    quality does (measured: the copy and the file both start on the very
    second the picture was at, 12.000 s and 20.639 s, since hls.js starts at
    the second it is given and a file is set to it), and is kept as a stream's is
    (`series_player`, and the last on any anime), so the next episode
    starts on it: its first attach already takes the copy, at its saved
    place, and the file is never loaded first. Only a quality the
    workstation marked (`fileTrack`) switches; a file whose tracks come
    without the mark plays as it is, its tracks only chosen. The bar's
    label names the track heard: the one the last attach put in the
    element, so a connection that comes or goes changes neither what plays
    nor what is named. The AUDIO row lights that track where it offers it.
    Offline it offers a marked file's own track alone (below), so going
    offline, while the copy plays on from what it has loaded (hls.js holds
    up to a minute ahead) rather than leaving it for a file the device may
    not hold, the label names the copy's track and the row offers the
    file's own, unlit; a press on it attaches the file at the same second.
    Coming back, the row offers every track again, and the file's own track
    plays on until a track is picked. The page's data, read again as the
    outbox sends what waited at the return, works the tracks out again, and
    leaves a quality attached while the server was out of reach as it is
    (`attachedOffline` in `VideoPlayer.svelte`); a pick here attaches. A
    choice made elsewhere (another device, another tab) that arrives with
    the data over a quality attached online moves what plays at the same
    second; over one attached offline it waits for a pick here too.
  - **What this device decodes decides how the file plays** (`playsAs`,
    `deviceDecodes` in `src/lib/library/player.ts`; `whatPlays` is it
    without its verdict, so the attach, a track switch and the label ask one
    rule). Where the answer says what the file holds, the player asks the
    device once per open, in the browser, never on the server and never kept
    (a browser is updated between two opens): `canPlayType` of the file's
    container with each of its codecs, exactly as named (measured, Chromium
    153 and Firefox 155: "" exactly where a Matroska played silent or without
    a picture, and a bare `avc1` answers "maybe"), and MediaSource's
    `isTypeSupported` of the same codecs in fMP4, and of AAC-LC. Then the
    chosen track (a lone one is chosen) plays the cheapest way the device
    takes, cheapest first:
    - **`file`**, the file as it is, at its own address, with nothing started
      on the workstation: its picture and that track both play in its
      container, and the track is the file's own (the first).
    - **`copy`**, the track's plain copy: MediaSource takes its picture and
      its sound in fMP4. Every other track of a decodable file, as before,
      and a file whose container alone is refused (FLAC in Matroska, which
      Firefox plays silent and plays in fMP4: measured, and run in Firefox by
      `tests/browse-player-converted-firefox.e2e.ts`). Firefox given such a
      file itself plays the first track it decodes instead, the wrong one
      where a second is there (measured with a FLAC or an AC-3 track first
      and an Opus one second: the Opus tone was heard).
    - **`aac`**, the copy with its sound converted: MediaSource takes the
      picture but not the sound (AC-3, E-AC-3, DTS, TrueHD; measured, AC-3
      in either browser plays its picture silent, with no error at all), or
      the track is past 5.1 and lists no plain copy.
    - **`picture`**, a file whose picture no copy can carry here (HEVC in
      Chromium, which MediaSource refuses and whose Matroska plays the sound
      with no picture): it plays from the copy with its picture converted
      ("A picture the device cannot take"), its sound copied where
      MediaSource takes it and converted to AAC where not, where the answer
      offers one and MediaSource takes its codec. Without one (no height
      offered, the converted codec refused, no AAC for a sound that needs
      it) it plays as it did before the device was asked.

    The rule is as it was, and the file plays as it always has, where a codec or
    the container could not be named, where the answer says nothing (a tab,
    THIS PHONE, an answer kept from before), offline, once a copy failed, and
    for a stream. A converted track is named as a plain copy's is: a lone
    track names no code, a chosen one its own. Online, the AUDIO row offers
    what it did: no track becomes one the player cannot play that it played
    before. Offline, a marked file's row offers its own track alone
    (`tracksOffered` in `src/lib/library/player.ts`, which the row and its
    MORE list both read).

  - **A copy that fails leaves the file as it is**, at the same second, and
    its own track is named from then on: the copy failing (the workstation
    out of reach, a full disk, a track this browser cannot decode) is not
    the file failing, and the file is right there. A 502 on any of the
    copy's asks, the server's word for a copy whose ffmpeg failed, is taken
    at once: hls.js would ask each piece again for about half a minute, and
    a playing player's stall clock (15 s) would drop the download for the
    source first (measured: the file asked again 105 to 110 ms after the
    copy's playlist, and the source never asked). A 503, a piece not written yet, is left to
    hls.js's asking again, and is no stall: the stall clock starts again at
    each 503 and at each ask hls.js sends after it, so it runs only between
    them (8 s at most) and never drops the download while the workstation
    writes ("Limits"), while the BUFFERING panel stays up and counts from
    the wait's start ("What counts as a stall"); anything else counts once
    hls.js gives up. A
    converted copy that fails is left the same way, and the file plays as it
    can (silent, for a sound this device cannot decode): the copy is not
    asked again, by the start or a switch, until a track is picked by hand,
    which tries its copy again. The file failing is what it always was (TRY
    AGAIN streams).
  - **Offline the file plays as it is**, whatever the choice: a device keeps
    the file and the answer naming it ("Offline"), and only the workstation
    makes a copy. The label and the row name the file's own track, and no
    other track is attempted. The row offers that track alone, so no press
    offline asks for a copy only the workstation makes; pressing it attaches
    nothing. A mark the list does not hold is no mark, and every track stays
    offered, as for a file without one. A copy refused online still lists
    every track, since a press there is what tries the copy again. The
    rule's table, and that offline the one track offered is the one heard
    whatever was chosen, are in `tests/player.spec.ts` ('the tracks the
    AUDIO row offers').

- **In a tab, with no ffmpeg** (`keepWithoutFfmpeg` in `anime/download.ts`,
  `src/lib/server/media/`): the web edition keeps an episode too, into the
  same place and the same layout. [mediabunny](https://github.com/Vanilagy/mediabunny)
  copies the video's packets into the MKV, never decoding them, so it works
  where WebCodecs is absent (Node) as well as in a browser. Loaded with
  `await import` on that path alone: the self-hosted server never loads it.
  - **What it reads**: a plain file, or an HLS of fMP4 or WebM segments (a
    master's highest-BANDWIDTH variant). An HLS of MPEG-TS segments, one
    encrypted, or one with its audio in a playlist apart is **NOT YET**: the
    try fails at once, final, `failure = 'not-yet'`, and its row says why:
    "Not kept in a tab yet: an HLS of MPEG-TS segments isn’t kept in a tab
    yet". So is a host that ignores Range and sends a file longer than 16 MiB
    whole.
  - **How it asks**: every request is a bounded range of at most 2 MiB, the
    first of them asked once and reused, through the same route the player
    uses (`serveMedia`, nothing fetched by mediabunny itself), so the engine
    never answers more than a slice and the guard is the player's.
  - **Subtitles are sidecars**, `<episode stem>.<lang>.vtt` (and
    `.<lang>.<k>.vtt` for a second of one language), Jellyfin's naming, beside
    the MKV (`subtitleSidecar`, `sidecarsOf` in `anime-files.ts`). mediabunny
    copies no subtitle track into Matroska, and reads none back, so a track in
    the file could be neither written nor served. The player lists them as
    the file's tracks and `…/subtitle/<n>` answers from them in a tab.
  - **REMOVE FILE does not take a kept episode back yet**: it removes only what
    is under the downloads folder (`downloadedHere`, `src/lib/server/downloaded.ts`),
    and an episode is kept in the library's own folder, as on a computer. So
    is a kept episode whose file is gone at the next start: it isn't marked
    NOT DOWNLOADED, as a chapter is.
  - **Room twice the episode**: the tab's store writes a file only forwards,
    and Matroska's writer goes back to its head twice (the Segment's size, the
    Duration). So the first MiB is held in memory, the rest written to
    `<file>.body.partial`, and the two joined into `<file>.partial` at the end:
    two copies on disk for a moment. The room asked is the episode's size
    (the Content-Range's total, or the playlist's byte ranges, or its first
    segment times the count) **times two**, before a byte is written. When it
    doesn't fit, the episode stays QUEUED with `failure = 'full'`, no try
    spent, and **the whole lane waits** until that much room is there; then it
    goes on by itself (the room rule's `laneHasRoom`, `engine/lane.ts`).
  - **Memory doesn't grow with the episode**: a made-up 708 MB, 80-minute
    episode (the suite's 18 MB VP9 and Opus MP4 forty times over), kept by
    `keep()` in Node from a local file in the ranges the tab's server
    answers: the live heap after a forced GC stayed at 22 to 26 MB from the
    first slice to the last, buffers at 24 to 66 MB (the 16 MiB read cache and
    the slices in flight), and it finished under `--max-old-space-size=64`
    (not under 48). Peak RSS without forced GCs rises with the size (172 MB
    for 18 MB, 369 MB for 708 MB): V8 collects late when nothing presses it.
    Measured in Node, which runs the same code; not in a tab's worker.

`tests/anime-files.spec.ts`, `tests/anime-download-db.spec.ts` (the real
ffmpeg: a broken server passed over, VP9 and Opus and SubRip in one MKV with
its languages, the NFOs, the import, the file played first, the hidden
folder, a deleted file streaming again) and the download test in
`tests/browse-anime.e2e.ts` (FIRST 4 on the series screen, the episode lane,
the import, played from the file). A file's audio tracks and their copies
are `tests/anime-repack-db.spec.ts`, with the real ffmpeg on files `muxArgs`
makes (its inputs served over loopback by `tests/helpers/loopback-mux.ts`,
as are the episodes of `tests/browse-player-languages.e2e.ts` and
`tests/browse-player-converted-firefox.e2e.ts`): the
listing, a copy holding the picture and its one track, the playlist against
the one ffmpeg writes on uneven key frames, a piece waited for, one child
for two asks, each way a child ends (judged by its pid) and its pieces go,
and the guards; `tests/hidden-routes-db.spec.ts` holds that the guard, not
the episode's row, refuses a hidden series on the playlist, the let-go and
a piece. `tests/browse-player-converted-firefox.e2e.ts` runs the rule's
Firefox answers on a world of its own, Firefox's own answers asked first: a
FLAC track Firefox refuses only in Matroska plays through its plain copy, an
AC-3 track through its copy converted to AAC, a 7.1 FLAC track through its
copy converted and downmixed by `-ac 6`, and an Opus file and an HEVC file
from the file itself, asking for no copy. Its probes (what the element
plays, the tone it sends out, the copies asked, the preview's ffmpegs by
pid) are `tests/helpers/player-probes.ts`', shared with the languages file.

## In a tab and on THIS PHONE

The web edition ([`WEB-EDITION.md`](WEB-EDITION.md)) runs tsundoku's server in
a browser tab, and the phone app's own library, THIS PHONE, is the same build
([`ANDROID-EDITION.md`](ANDROID-EDITION.md)). Neither can start a program, so
neither has ffmpeg or ffprobe. An episode plays in both from its source, in the
same player.

|                                                          | Self-hosted                   | A tab                                                  | THIS PHONE                                 |
| -------------------------------------------------------- | ----------------------------- | ------------------------------------------------------ | ------------------------------------------ |
| HLS and a plain file, servers, qualities, separate audio | yes                           | yes, with the fetcher                                  | yes                                        |
| Subtitles                                                | yes                           | yes                                                    | yes                                        |
| Why a host turned the video away                         | yes                           | yes                                                    | yes                                        |
| Opening and ending from the source, or from AniSkip      | yes                           | yes                                                    | yes                                        |
| Opening and ending from a fingerprint                    | yes                           | no: ffmpeg reads the sound                             | no                                         |
| An episode's picture from its source                     | yes                           | yes                                                    | yes                                        |
| An episode's picture from a frame                        | yes                           | a kept file's, drawn here; a stream's: no              | no: nothing is kept there                  |
| The seek preview                                         | a sprite, or a second picture | a kept file's sprite; a stream's: the time             | the second picture, where a pointer hovers |
| Clips                                                    | yes                           | a kept file's or, online, a stream's, from a key frame | no: MARK IN reads `NOT ON THIS PHONE`      |
| Keeping an episode                                       | yes                           | yes, with mediabunny ("Downloading")                   | no: it keeps no episode                    |
| A downloaded file's audio tracks                         | yes, through a copy           | no: no ffmpeg to make the copy                         | no                                         |
| A downloaded file's sound converted where it can't play  | yes, its copy's               | no: the file plays as it is                            | no                                         |
| Saying what of a kept file the browser can't play        | no need: a copy plays it      | yes, over the picture                                  | no: nothing is kept there                  |

**What needs ffmpeg is never begun** (`runsFfmpeg` in
`src/lib/server/edition.ts`, asked among others by `pictures.ts`,
`skip-marks.ts`, `sprites.ts`, `streams.ts`, and `highlights/clips.ts`, whose
`cut` is ffmpeg's on a computer and a copy of the packets elsewhere). Each of
the first four used to ask the source for the episode's videos first and find
out afterwards: opening a series asked once for every episode without a
picture, and playing one asked for the next two.
An episode that has a file lists it with no height and no audio tracks, which
ffprobe reads, and with no error; its subtitle tracks are the ones kept beside
it, read by their names. A tab's kept file has one audio track anyway: an HLS
with its audio in a playlist apart is NOT YET kept ("Downloading"). `tests/anime-editions-db.spec.ts` counts what the
source is asked.

**What a tab can't play, said plainly** (`keptCodecs` in
`src/lib/server/media/holds.ts`; `cannotPlay` and `cannotLine` in
`src/lib/library/player.ts`). With no ffprobe, a kept file's container and
codecs are read by mediabunny, which reads the headers and each track's own
configuration and never a frame, so the answer's `holds` names them as a
workstation's does, with no copy's address (`holdsOf` writes none, no lower
picture and no drawn track where nothing makes a copy). The player asks the
browser about them as it would anywhere; where it refuses the picture, the
sound, or both, the file still plays as it is (what a `<video>` makes of it is
the browser's), and the band over the picture, where the offline line goes,
says which: `THIS BROWSER CAN’T SHOW THIS FILE’S PICTURE`, `… CAN’T PLAY THIS
FILE’S SOUND`, or `… CAN’T PLAY THIS FILE’S PICTURE OR ITS SOUND`. The words
name no workstation: a tab has none to send a reader to. A self-hosted server
never says them, since a copy plays what the file cannot, and neither a stream
nor a file whose codec has no name does: unknown is not refused.

- **The names, measured** (mediabunny 1.66.7 against ffprobe's fields and
  `codecString`, ffmpeg 9.0.2, on files made here): AV1 is named alike. The
  rest differ in form, not in what they name: H.264's constraint byte
  (`avc1.4d400d` for `avc1.4D000D`), HEVC's sample entry and flags
  (`hev1.1.6.L60.90` for `hvc1.1.6.L60.B0`), VP9's colour fields, which the
  short form leaves out (`vp09.00.20.08.01.02.02.02.00` for `vp09.00.20.08`).
  Both forms of every pair got the same answer from `canPlayType` in Chromium
  153 and Firefox 155, so the picture's string is the file's own, taken as it
  is. A sound is named by the workstation's table (`ac-3`, `ec-3`, `opus`,
  `flac`, `vorbis`, AAC by its own `mp4a.40.n`); MP3, which the two browsers
  answer differently in Matroska, is null, as on a computer. WebM is
  `video/x-matroska`, as ffprobe reads it (`matroska,webm`).
- **Only where it is read**: mediabunny is loaded by `await import` in the tab's
  branch of `fileTracks`, so the self-hosted server never loads it. A file it
  cannot read, one with no picture, or any failure gives no `holds`, and the
  file plays as it always has, saying nothing.

**How a video travels.** The source's videos, their tracks and every address in
their playlists come back from the engine as its own `/video/` addresses, so a
`<video>` or hls.js asks the service worker, which asks the tab's server, which
asks the engine, which asks the host
([`WEB-EDITION.md`](WEB-EDITION.md), "How a request travels"). Everything below
the server holds an answer **whole**, as text. So `web/engine-port.js` never asks
for more than a **slice** of 2 MB (`VIDEO_SLICE`):

- **An open range** (`bytes=N-`, what a `<video>` asks) is answered with one
  slice and the file's true length. That is a whole answer to it: the browser
  plays it and asks again from where it ended, in Chromium and Firefox, with the
  file's index at its start or at its end.
- **No range** (a segment) and **a bounded range longer than a slice**
  (`#EXT-X-BYTERANGE`) get all of what they asked for, slice after slice, as one
  body. Their asker takes what comes as everything: a segment cut short used to
  arrive as a success, and the picture broke with no error. A slice that fails,
  or comes from another place, ends the body in an error.
- **A playlist** is asked for whole. The engine rewrites its addresses and leaves
  the original's `Content-Range` on it, which is then not that body's.
- **No body in this chain waits for its reader**: the server worker reads one as
  fast as it comes. An open-ended body would put the whole episode in memory.
  So a kept episode's own route (`/api/anime/file/<entry>`) answers an open
  range with one slice too (2 MiB, its own `SLICE`) and the file's true length,
  as a clip's copy does ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "The copies"); on a
  computer, whose Node stream waits for its reader, it runs to the end.

**Why 2 MB.** Nothing reaches the page before a whole slice has, and in a tab a
page's own call waits behind the one that is running. Timed through the real engine
in a tab (2026-12-12: Chromium 153 on a Ryzen 5 5600X under load, the host on the same
machine, a picture of each size through `/image/`, which takes the same road; the
median of three):

| Slice | One call into the engine | Of it, the fetcher and the host | A second moves |
| ----- | ------------------------ | ------------------------------- | -------------- |
| 1 MB  | 0.59 s                   | 0.18 s                          | 1.7 MB         |
| 2 MB  | 0.67 s                   | 0.33 s                          | 3.0 MB         |
| 4 MB  | 1.26 s                   | 0.59 s                          | 3.2 MB         |
| 8 MB  | 2.37 s                   | 1.21 s                          | 3.4 MB         |

So 2 MB moves nearly as much as 8 and holds a page's call for under a second. Those
3 MB, about 24 Mbit/s, are also the most a tab can play on such a machine however
fast the link: a 1080p stream heavier than that stalls, and the player steps down.

**The waits above it.** hls.js gives up on a segment after 10 s with no first
byte and asks again, and an abort never reaches the server (a service worker's
request is not told, in either browser), so on a slow link each try queued the
same segment behind itself. In these editions it waits a minute and asks again
once (`hlsConfig` in `src/lib/library/player.ts`); a server that sends nothing is
the stall clock's to leave, at 15 s as anywhere. In a tab the engine answers one
call at a time: pages first, then covers and slices in turn, and of the waiting
slices the one whose stream started last (`web/engine-queue.js`). Which call was
queued last would not do: the segment a seek left is still read to its end, each
next slice asked as the last lands, so its slice is always the latest. A slice
that starts where an answered one ended goes on from it and keeps its place in
the order; any other range, a seek in an MP4 included, is a new start.

**No second picture in a tab.** The seek preview's hidden picture shares the one
call with the one that is playing. Measured with the stand-in engine, a pointer
moved along the bar for 25 s as a 5 MB-a-segment episode began: with 0.1 s a slice,
nothing stalled and 18 of 19 stops drew a frame; with 0.9 s (2 MB in that time is a
link of about 19 Mbit/s), none of 19 did, the episode got 3 slices instead of 17, and in
Chromium it stood still for about 3.5 s. So the tip there says the time alone.

**The place.** The server goes with the tab that leads, and Firefox sends what a
closing page says to the static host instead (a beacon and a plain `fetch`
alike), so the player keeps its last word in the browser, as the readers do
(`src/lib/cache/pending.ts`), and the next one sends it and reads the page again
before it picks its second (`sendKept`). A reload goes on from where it was. In
another tab, when the one that led closes, the old addresses are gone: the
player's next request fails and it asks for the list afresh, at the same second.

**Limits.**

- **A host that ignores `Range` is gathered whole**, each time it is asked. The
  first answer is already everything, so there is nothing to refuse early; a
  short video plays, and a long one costs its whole size in memory.
- **A site's own address** (a source that names no `videoUrl`) goes through the
  fetcher instead of the engine, in slices too. Its playlist's relative addresses
  are read against the address asked for, not the one a redirect ended at.
- **No anime extension has been run in the engine's browser build here.** The
  tests' engine is a stand-in with the real one's habits
  (`web/tests/video/world.ts`).

`web/tests/anime.e2e.ts` plays, seeks, subtitles and resumes an HLS and an MP4
episode in Chromium and Firefox, counts the bytes, and walks it once as the phone
app sees it; `tests/web/engine.spec.ts` holds the slices. It also keeps an episode
whose VP9 picture the browser is made to refuse (`canPlayType` and
`isTypeSupported` answering no for `vp09`), which says `THIS BROWSER CAN’T SHOW
THIS FILE’S PICTURE` over it, while the same file the browser takes and a stream
say nothing ("What a tab can't play, said plainly"). `tests/web-media.spec.ts`
reads `keptCodecs` on files ffmpeg makes here, `tests/player.spec.ts` holds
`cannotPlay`'s table and the words in both languages, and
`tests/anime-repack-db.spec.ts` holds `holdsOf` with no copy.
`tests/anime-file-route-db.spec.ts` holds a kept episode's route in each
edition: an open range runs to the end on a computer and is one slice with the
true length in a tab and on THIS PHONE, its version on a slice too, while a
bounded range, a suffix, a 416, the whole file and a hidden series' 404 are the
same in every edition.

## Episode pictures

Neither KickAssAnime's nor AnimePahe's extension gives an episode a picture:
they never set Aniyomi's `SEpisode.preview_url` (checked in their dex). So an
episode's picture is made on the workstation
(`src/lib/server/anime/pictures.ts`; pure parts in
`src/lib/library/episode-pictures.ts`), from the best place it can, in order:

1. **The source's own**, where an extension sets one. The engine passes
   `preview_url` through its `/image/` proxy as it does posters
   (`bridgeEpisode`), and the plan keeps it as `thumb_url`. A token goes
   stale when the engine restarts, so it's fetched soon after the list
   arrives and kept as a file; one that no longer answers falls through to a
   frame.
2. **A frame of the downloaded file.** In a tab, with no ffmpeg, the frame is
   drawn in the server's worker (`src/lib/server/media/frames.ts`): mediabunny
   reads the kept file in pieces through the server's own files, WebCodecs
   decodes from the key frame before the time, and an OffscreenCanvas gives the
   PNG the rest of this takes. Only where the worker has `VideoDecoder` and
   `OffscreenCanvas` (`drawsFrames` in `edition.ts`); Chromium 153 and Firefox
   155 both do. Never of a stream: that frame stays ffmpeg's.
3. **A frame of the stream**: the first server, its lowest quality (360P is a
   segment of a megabyte or two), the video alone for a separate-audio source
   (`videoOnly`). ffmpeg reads it through the loopback proxy that downloads
   use (`loopback.ts`), so it fetches nothing itself, with
   `-extension_picky 0` as a download's: the proxy's segments have no
   extension, and ffmpeg's HLS reader refuses those otherwise. On
   KickAssAnime an episode's picture comes out in about 10 s (9.8 s measured).
   The option is ffmpeg 7.1's, and an older ffmpeg (Ubuntu 24.04's 6.1, which
   CI runs) refuses the whole command when given it, while it never checks an
   HTTP segment's extension to begin with. So `hls-reader.ts` asks each
   binary's HLS reader once and passes the option only where it exists, for a
   picture, a fingerprint and a download alike.

A frame is taken a quarter in, past the opening; one that comes out dark or
flat (a fade, a title card: `isBlankFrame`) is taken again at 40 %, then 60 %.
Without a length, at 150, 300 and 480 s. The picture is cut to 16:9, 320×180
WebP (the list draws it at 96×54, the player's NEXT card at 128×72), kept as
`$COVER_DIR/episodes/<entry>.webp` and stamped `thumb_at`. It's served at
`/api/anime/thumb/<entry>?v=<thumb_at>`, kept as immutable; a hidden series'
episode is a 404 with reveal off. The stamp, not the file, says there is one,
so a file left by a deleted entry is never shown for a new one with its id.

**As a cover** ([`COVERS.md`](COVERS.md), "A frame"), the picture is made again at
its full size: the source's own, else a frame of the file, else one of the stream at
its **best** quality (`fullPicture`). In a tab, the cover picker can take an
episode whose source gives a picture or that is kept here; the others' cells say
NOT YET HERE, and the line above them says why (`can` in
`api/series/[id]/cover/pick`).

**When**: one at a time, in the background, 1.5 s apart, for episodes without
one: on opening an anime's series screen (they show on the next visit), when
the player resolves an episode (not incognito), and when a download lands.
One that couldn't be made isn't tried again for six hours, except by a download
landing: its frame is read from the file just written, before the library has
attached it. The episode list
draws it over the striped placeholder, and so do the player's NEXT card and
UP NEXT rows.

**The nightly sweep.** Nothing that removes a series or an entry deletes its
episodes' files in `$COVER_DIR/episodes/`: the picture and the seek-preview
sprite with its sidecar (`<entry>.sprite.jpg`, `<entry>.sprite.json`, "The
player"). So the backup timer (`scripts/backup.ts`,
[`BACKUPS.md`](BACKUPS.md)) sweeps them after its snapshot
(`src/lib/server/anime/episode-files.ts`). It deletes every `<entry>.*` whose
id is not an episode's, meaning no entry has the id, or the entry with it
belongs to a series that is not video (`kindFacts(kind).medium`). It opens
the database read-only. Files under an id SQLite gave to a new episode stay:
the sprite is judged by its sidecar on every read (`currentSprite`), and the
picture by the new entry's own `thumb_at`. A file younger than an hour is
left for the next night, since its entry may have been written after the
sweep's query. A failed sweep is logged and does not fail the backup.
`tests/anime-episode-files-db.spec.ts` covers a removed episode, a removed
series, a reused id (a new episode's and a chapter's), a young file, a name
with no id, and no folder.

`tests/anime-pictures-db.spec.ts` (a fake engine's picture, the fixture clip
as a file, as a stream through the loopback proxy and cut into HLS, a stale
picture falling through, a site on the workstation's network refused, the
queue, the route and reveal), `tests/episode-pictures.spec.ts`, and the
plan's in `tests/anime-plan.spec.ts`.

## FOLLOW and REFRESH

As for a manga and a novel (`src/lib/server/anime/follow.ts`): FOLLOW on an
anime's DOWNLOAD row asks its source at once, then every six hours with
FOLLOW's ten-minute step (whatever the engine's other halves did); when it
was last asked is `anime_checks` (migration 49), the row's CHECKED … AGO. An
episode the source lists that no entry is becomes one with ADD's own plan
through the one writer, and is queued in the episode lane unless watched,
fifty a run at most, oldest first. Places follow the source's order, so an
episode it inserted moves the ones after it. A source that fails isn't
recorded as asked.

**An episode the series already has takes the plan's season, number and label
too** (`replanEpisodes`, `src/lib/server/anime/replan.ts`), on FOLLOW's ask, on
REFRESH and on an ADD that promotes a browsing record, so a series written by
a planner fixed since heals the next time its source is asked. What the user
set stays: watched, the place in an episode, a filler or recap mark. In a
series with season rows, a plan from the show's own key, stamped with no
season, keeps every stored season and rewrites the number and label alone.

**FOLLOW asks the last season's source** (`followOrigin` in
`season-facts.ts`): of a series with season rows, the highest season it knows
of, by its rows and its entries, the one that can still air. A last season
with no row, or a series with no rows at all, asks `series.origin_key`. A key
that is that season's alone stamps every episode it lists with that season,
whatever the source calls it, since it numbers from its own first episode; a
key two seasons share (or the series' own) keeps the source's stamps.
Episodes are put back in reading order across sources (`resequenceAnime`).

**REFRESH** is the look beside FOLLOW, on any anime in the library with an
installed source: `refreshSeries` (`src/lib/server/refresh.ts`) asks through
`checkAnime` with `queue: false`, so new episodes become entries and nothing
downloads. The band says what arrived, the sum over every source asked
([`DOWNLOADS.md`](DOWNLOADS.md), "REFRESH").

**A manual REFRESH of a merged anime asks every season's source**, not only
the last (`refreshOrigins` in `season-facts.ts`), because REFRESH is the owner
asking to look again, and an earlier season's source may have added an
episode FOLLOW will never see:

- **Which keys**: every distinct key some season of the series resolves to.
  The seasons are its rows' and its entries' (as for the last season above);
  a season with no row, or a row with no key, resolves to `series.origin_key`.
  A key two seasons share is asked once. A series with no rows asks its one
  key, as it always has.
- **Which season each stamps**: the one season that resolves to it, and none
  when two or more do (the source's own stamps say then). For any key but
  the series' own that is FOLLOW's test (`seasonAlone`), asked by both, so
  the two cannot disagree. The series' own key is where they part: FOLLOW
  never stamps it, since it asks it only for a last season with no row,
  which may answer for seasons nobody numbered; REFRESH asks it for season 1
  of every merged show (the merge makes the first season's series the show,
  so season 1's key is the show's own), and when season 1 is the only season
  resolving to it, what it lists is season 1's.
- **In what order**: season order, one after another, never at once. Each ask
  writes in its own transaction and puts places back in reading order before
  the next one reads what the series already has, so an episode one source
  added is not added again by the next.
- **A partial failure**: one source failing (gone, not answering) is not the
  series'. The rest are still asked and what they added lands; REFRESH fails
  only when every ask failed, as a group of books' REFRESH does.
- **What it costs**: one more ask per source, and only on a press. The bulk
  bar's 30-second deadline (`REFRESH_TIMEOUT_MS`) is per series, so it now
  covers all of that series' asks together.

FOLLOW, its six-hourly step and FOLLOW turned on keep asking the last season
alone (`checkAnime` with no `origin`).

## Offline

**While an episode plays, the device keeps the next one** if it's downloaded
on the workstation, from a 3 GB bucket of its own beside the 2 GB of chapters
(`tsundoku-episodes`; `keepEpisodes`, `cacheEpisode` in `src/lib/cache/`), and
lets this series' watched ones go. ↓ CACHE in SELECT keeps more by hand.
What's kept is the file (streamed into the cache, never into memory), its
subtitles, the answer naming it, and the player's page; the marker is written
last, so a half-kept episode never counts. The service worker answers the
player's Range requests by slicing the kept file ([`OFFLINE.md`](OFFLINE.md)).
Nothing of a hidden series, nothing while reveal is on, nothing incognito. A
kept episode is fetched again when its file changes on the workstation (the
file route's `etag`, its size and time, asked one byte at a time), and it is
weighed by what was stored, not by the answer's `content-length`.

Offline, a kept episode plays under ○ OFFLINE · CACHED STILL PLAYS; one that
isn't says NOT ON THIS DEVICE · ○ NOT CACHED; the next cell reads EP. 8 · NOT
CACHED and is dimmed; the NEXT page never counts into an episode that can't
play. On the series screen, the rows the device doesn't keep read NOT CACHED
and dim. A kept episode whose file has two audio tracks plays its file's own
track offline, whatever the choice, and its AUDIO row offers that one alone:
the others play from copies only the workstation makes ("A downloaded copy
always wins"), and the device keeps no copy (they are not under any address
it caches).

In a tab the band says which plays: an episode the tab kept and this browser
plays whole, under ○ OFFLINE · KEPT IN THIS TAB · ALL PLAYS (the downloaded
server, never any file: a hoster's MP4 is a file too), and a stream, that
MP4 included, plays what has loaded, under ○ OFFLINE · WHAT HAS LOADED STILL
PLAYS. A kept file whose picture or sound this browser refuses ("What a tab
can't play, said plainly") does not play whole, so it keeps WHAT HAS LOADED
STILL PLAYS. THIS PHONE keeps no episode, so it says the second. Each fits a
360 px phone on one line (`web/tests/anime.e2e.ts`).

**A watch while the workstation is out of reach is not lost**: its FINISH and
the time it played wait on the device and are sent when the workstation
answers again, as a chapter's reading does, on every edition (`sendProgress`
in `src/lib/cache/pending.ts`; [`OFFLINE.md`](OFFLINE.md), "Reading offline
doesn't lose stats"; `tests/browse-player-watching.e2e.ts`).

`tests/episode-cache.spec.ts` (what's kept, its own budget and markers, the
Range slices) and the FOLLOW test in `tests/anime-source-db.spec.ts`.

## Measured against live sources

On a scratch library (an in-memory database, its own APK store) against the
real engine and Yuzono's repository
(`https://raw.githubusercontent.com/yuzono/anime-repo/repo/index.min.json`),
"frieren" searched, its first hit added, episode 1 streamed and downloaded at
360P, then the newest two episodes taken out and FOLLOW asked:

| Step                 | AnimePahe 16.56 (lib 16)                                     | KickAssAnime 14.63 (lib 14)                                                           |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Install              | 0.3 s, `isAnimeSource`                                       | 0.9 s, `isAnimeSource`                                                                |
| POPULAR / search     | 12 hits, 0.9 s / 3 hits, 0.4 s                               | 24 hits, 1.2 s / 3 hits, 0.6 s                                                        |
| Preview, ADD         | 28 episodes, COMPLETED; ADD 0.3 s                            | 28 episodes, COMPLETED; ADD 2.4 s, titled episodes                                    |
| Servers              | SEV (Sub), SEV (English); 1080/720/360 each, all 200, 1561 s | VidStreaming; 1080/720/360, 8 audio languages, 9 subtitles, all 200, 1560 s           |
| Download, 360P       | one MKV, H.264 + AAC, 26:01, 45 MB                           | one MKV, H.264, 8 AAC tracks tagged jpn hin tam eng ger spa fre por, 9 SubRip, 310 MB |
| Import, then playing | Ep. 1 available, plays from DOWNLOADED                       | the same                                                                              |
| FOLLOW               | 2 queued, 28 of 28 back                                      | 2 queued, 28 of 28 back                                                               |

That run did not cover **a server failing over** (both sources' servers all
answered; the order is in `tests/anime-download-db.spec.ts` and the player's
`nextServer`), the **poster** (a bare script doesn't run the cover refresh),
or the player itself in a browser against a live source (the e2e runs it on
the fixture clip).

## Limits

- **AnimePahe's videos only download through the engine** (its clearance
  cookies), and the engine forgets every token on restart: a download that
  spans a restart fails and is tried again.
- **No lengths or FILLER/RECAP from an Aniyomi source**: the engine's episode
  list carries neither (url, name, date, number, scanlator and its picture;
  `AnimeEpisode` in `src/lib/import/anime-plan.ts`). A length comes from the
  stream or the file; a picture, where the source gives none, from a frame
  ("Episode pictures").
- **Whether a browser's own picture-in-picture window draws the subtitle
  track is not checked**: Playwright opens one but cannot look into it.
  Firefox's PiP has a setting for showing tracks
  (`media.videocontrols.picture-in-picture.display-text-tracks.enabled`, on
  by default) but has not been watched doing it; Chrome's own video PiP is
  not known to draw text tracks at all; Safari has not been run. Android
  Chrome's picture-in-picture is the system's, and whether it draws a native
  track has not been tried on a phone.
- **A system caption style is not checked**: no OS caption style could be set
  in testing (`--force-caption-style` is ignored by the Chromium build used).
  To check: on an Android TV, turn on Accessibility > Captions with a yellow
  text style, open an episode with subtitles, and confirm only one line
  shows.
- **A converted picture's speed, measured here** (libx264 `veryfast`,
  `-threads 10`, ffmpeg 9.0.2, a 1080p test pattern with light grain, times
  real time between the 3rd and the 20th piece; the first piece from a cold
  start 0.3 to 0.7 s, from 20:00 the same):

  | source                              | 1080  | 720   | 480   |
  | ----------------------------------- | ----- | ----- | ----- |
  | HEVC Main 10                        | 9.9x  | 17.2x | 26.9x |
  | H.264 High                          | 10.5x | 18.0x | 23.9x |
  | VP9                                 | 8.8x  | 14.5x | 19.4x |
  | HEVC Main 10 HDR, tone-mapped       | 5.1x  | 9.2x  | 13.5x |
  | HEVC Main 10, a PGS track burned in | 8.8x  | 10.2x | 12.1x |

  Real film grain is harder than a test pattern, and two encodes at once
  share the box (4.5 to 4.8 times at 5 threads each). A box several times
  slower than this one meets the stall clock at 1080p.

- **No graphics card has encoded a converted copy**: every hardware
  encoder's arguments (`H264_FLAGS` in `src/lib/server/encoders.ts`) are
  unrun on real hardware. On this box each one listed failed its trial
  (no device under WSL2), and libx264 encoded every copy here.
- **The release's ffmpeg, and Windows' and macOS', were not run**: whether
  the build the install pins has libx264 or only libopenh264, and what
  Media Foundation (`h264_mf`) and VideoToolbox (`h264_videotoolbox`) make
  of their sets, is unchecked. Without libx264 and a card, libopenh264's
  Constrained Baseline at the same rate is a softer picture.
- **An HDR picture is converted as it is where this ffmpeg has no
  `zscale`** (the release's build is unchecked for it): its colours come out
  flat and pale, as 8-bit SDR read as if it were, which beats no picture.
- **Dolby Vision profile 5 converts in the wrong colours**: it has no HDR10
  base layer, its picture is in its own colour space (IPTPQc2), and neither
  ffmpeg's decoder nor `zscale` reads it, so its converted copy is green and
  purple. Nothing detects it; a profile 8 file (with an HDR10 base) converts
  as HDR10.
- **A lower quality's encode was measured at 720 and 480 alone** (the
  table above), and two at once share the box: a lower quality is a press
  for a slow connection, and the workstation's speed is what bounds it.
- **A seam between runs is heard, a little, when the sound is encoded.**
  Every seam a player crosses (a restarted run's first piece after another
  run's piece, the middle of a run after another run's last piece, a run
  stopped idle and taken over, whose new run starts as any far run does)
  meets with no hole, with any encoder: a run past piece 0 starts its sound
  where the piece before ends its own and on a run from 0's packet times,
  copied or encoded (the runs paragraph above). An overlap can come with any
  encoder too, since `soundFrom` seeks the sound half a millisecond before
  the split: a copied sound floors that to a whole millisecond, so its seek
  is 0.5 to 1.5 ms before the split (1.27 ms at 29.97 fps), and a packet
  that starts in between is in both pieces; an encoded one starts on the AAC
  grid's first point at or past it, so a frame that starts in that half
  millisecond is in both. A graphics card's reorder is a bound (below), so
  there a frame or two of sound more can be in both. MediaSource keeps the
  one appended last. A copied sound's packets are the same packets, so the
  seam is not there to hear. An encoded one's are two encodings of the same
  sound at the same times, and the frame across the seam is the two
  overlapped (measured on a 440 Hz tone: one 21 ms frame 0.5 dB loud, no
  dip). The first piece's sound is ahead of its picture by the encoder's
  reorder delay, as a run from 0's own pieces are (66 ms at 24 fps); on a
  graphics card that delay is a bound, not a measurement (`reorder` in
  `H264_FLAGS`: three frames for every one unrun here), so a card with fewer
  B-frames starts its restarted sound up to a frame or two earlier still,
  and an attach that starts there is placed that much late. The init stays
  byte for byte the run from 0's.
- **A reader's subtitle file can move the ones after it**: a file added
  or removed beside an episode shifts every `…/subtitle/<n>` after it, and
  a player or device that cached an answer (`max-age` of an hour) may
  draw the old file's lines under the new place until it asks again.
  A RENAME of the episode leaves the reader's files on the old stem, so
  they are no longer listed. A file in Shift-JIS, GBK or any other
  encoding that is neither UTF-8, UTF-16 nor Windows-1252 is read
  wrongly. Each ask of a subtitle runs one ffprobe on the episode to
  count its own tracks.
- **A subtitle track that is pictures is drawn only into a converted copy**:
  offline, after a copy failed, where this ffmpeg makes no H.264, where the
  device refuses the converted picture, and in a tab, it is not drawn at all.
  Each pick of one costs an encode, at the file's own height, even for a file
  the device decodes. A restart (a far seek) loses a line on screen across
  it: with the seek before the input, a display set shown before the
  restart point is not drawn until the next one, as a clip's in point loses
  it ([`HIGHLIGHTS.md`](HIGHLIGHTS.md)). The browser's own
  picture-in-picture `<track>` still asks the track as WebVTT and gets a 404,
  which draws nothing (the converted picture carries the line into PiP
  anyway).
- **Offline, a sound the device cannot decode plays silent**: the device
  keeps the file alone, and only the workstation makes a converted copy.
- **Only a tab says what it can't play, and only what it was asked**: a
  self-hosted server offline, or after a copy failed, plays a file the device
  cannot decode silent (or with no picture) and says nothing. In a tab, an
  MP3 track is not named, so Firefox, which refuses MP3 in Matroska, plays a
  kept Matroska file with one silent and says nothing either.
- **The device's answers under test are Chromium's and Firefox's alone**,
  on the Playwright builds these tests run, both of which decode H.264 and
  AAC: the browse project's Chromium, and Firefox in
  `tests/browse-player-converted-firefox.e2e.ts`, which runs where the two
  differ (FLAC, refused in Matroska and played through its plain copy; HEVC,
  played as it is) and where Firefox alone plays a copy (the 7.1 FLAC
  track's downmix), with an AC-3 track's conversion and an Opus file as it
  is. What stays Chromium's alone is the same code in either browser, not a
  device's answer: the 503 waits (hls.js asking again, the stall clock), a
  converted copy that fails, and the player's leave. No phone, TV or Safari
  was asked.
- **A converted copy is slow to reach a far second, the more so the more
  channels it has**: encoding the sound is ffmpeg's whole cost, so a start, a
  seek, or a switch back to a converted track (whose copy was let go, and is
  written again from 0) far into the episode waits for it. Measured here
  (ffmpeg 9.0.2, a 24-minute file, time to 20:00): a stereo AC-3 track
  14.1-14.3 s (about 84 times real time), a 5.1 AC-3 track 31.4-31.6 s (about
  38 times), a 7.1 FLAC track downmixed to 5.1 51.7-56.6 s (about 22 times);
  Opus stereo 8.9 s; the plain copy 1 s. So the 15 s of the player's stall
  clock are passed from about minute 21 of a stereo track, minute 9.5 of a
  5.1 one, and minute 5.5 of a 7.1 one. The player waits for it, not counting
  the wait as a stall (`attach`: the clock starts again at each 503 and at
  each ask after it), with the panel's BUFFERING showing throughout and
  counting from the wait's start (about 54 S at the landing in the test
  world's 50 s of 503s), and keeps the download. What bounds the wait is hls.js's own tries: six after the first
  ask, 1, 2, 4, 8, 8 and 8 s apart, each ask held 8 s by the server: 87.6 s
  measured, after which the error is final and the file plays at the same
  second as it is (silent, for a sound the device cannot decode). That is
  past 20:00 for every layout here, and about minute 55 of a 5.1 track and
  minute 32 of a 7.1 one: a longer film's far second plays silent. ffmpeg's
  `-aac_coder fast` was slower (32.7 s for stereo), so the default coder
  stays. One ffmpeg writes from the start in either mode, so a far seek never
  starts a second.
- **A converted copy's sound starts 23 ms before its picture**: the AAC
  encoder's priming (1024 samples) puts the picture's first time at
  0.023 s and the sound's at 0, in the pieces as ffmpeg writes them. The
  cuts are the picture's, so the playlist is unchanged; 23 ms is below
  what a viewer sees as out of sync.
- **Only the native AAC encoder of this repository's ffmpeg (9.0.2) was
  run**: the build the install pins has not been checked for it, nor
  Windows' or macOS' ffmpeg.
- **A downloaded file's track copy was measured on this repository's
  disk only**: a 1.1 GB file's copy reached 20 minutes in 1 to 4 s on this
  repository's WSL2 virtual disk, the page cache possibly warm. A library on a spinning disk reads the file and writes the copy on
  it at once, and nothing has measured how long a start far into an episode
  waits there: past the server's 8 s a piece is answered 503 and asked again,
  which the player waits for without counting it a stall, up to hls.js's
  tries (87.6 s here), and then plays the file as it is. The copy's paths are built with
  `fspath.ts`, as the server's are, and have not been run on Windows or
  macOS.
- **The size of a real episode's seek-preview sprite has not been measured.**
