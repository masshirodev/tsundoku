# The Aniyomi importer

Reads an Aniyomi backup (`.tachibk`), chosen on OPEN A FILE
([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)), and writes the library from it:
**its manga exactly as a Mihon backup's** ([`IMPORT-MIHON.md`](IMPORT-MIHON.md),
"What becomes what"), and **its anime as anime series**, every episode NOT
DOWNLOADED, with what was watched. The page in front of it, the upload, the
preview and the log are IMPORT A BACKUP's; [`IMPORT.md`](IMPORT.md) lists every
importer. The code is `src/lib/import/aniyomi-backup.ts` (pure) and
`src/lib/server/import/backup.ts`.

Aniyomi is a fork of Mihon: its backup is Mihon's protobuf with anime beside
the manga. A backup dropped in the library's `Mihon/` folder is still read as
Mihon's, its anime left out (HELP's THE LIBRARY FOLDER row still says NOT YET
for it, `help/topics.ts`); this importer is OPEN A FILE's.

## Where each number comes from

**None was checked against a real Aniyomi backup or Aniyomi's source**: neither
was at hand when the importer was written, and nothing was fetched. Each
number is one of three things, and the doc says which:

| What                                                                  | Number                  | From                                                                                                                       |
| --------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| manga, categories, sources                                            | 1, 2, 101               | **Mihon's schema as the repository reads it** (`mihon-backup.ts`), checked on a real Mihon backup                          |
| anime, anime categories, anime sources                                | 3, 4, 102 / 103         | **the repository's existing Aniyomi numbers** (`ANIYOMI_FIELDS`, IMPORT-BACKUP.md "Which app")                             |
| an anime's fields                                                     | a manga's               | **assumed**: an anime mirrors a manga number for number (`readManga`)                                                      |
| an anime's episodes, categories, history                              | 16, 17, 104             | **assumed**, where a manga's chapters, categories and history are                                                          |
| an episode's url, name, seen, place, fetched, uploaded, number, order | 1, 2, 4, 6, 7, 8, 9, 10 | **assumed**: an episode mirrors a chapter (`readChapter`): seen where Mihon has read, the place where it has the last page |
| an anime source's name and id                                         | 1, 2                    | **assumed**, as 101's; 102 and 103 are read alike                                                                          |
| the unit of the place watched                                         | milliseconds            | **assumed**, from the planning read's recollection (below)                                                                 |

The made-up backups in the tests (`tests/backup-apps.spec.ts`,
`tests/import-backup-apps-db.spec.ts`, `tests/import-flow.e2e.ts`,
`web/tests/import.e2e.ts`) are built from these same notes, so they prove the
importer reads what this table says, not that Aniyomi writes it. The first
real backup is the check: a number that is wrong shows as anime with no
episodes, or none at all.

**Read leniently, refuse plainly.** An anime whose bytes don't decode is
refused by its title (or untitled) and the rest come in, as a damaged manga is
(`readRecords`, shared with `readBackupLenient`). An anime category or source
that doesn't read is left out. **An anime source is kept only when it has both
a name and an id**, since nothing here says which of 102 and 103 holds names.

## Telling it

Any of 3, 4, 102 or 103 at the top level is Aniyomi's (`isAniyomi`). An Aniyomi
backup with no anime in it at all carries none of them, reads as Mihon's, and
its row, job and log say MIHON: that is what its manga are, and nothing in the
file says otherwise. An Aniyomi file with anime and no manga is not refused as
empty; with nothing in either library it is NOTHING TO BRING IN · ANIYOMI
BACKUP. A file whose manga and anime all fail to decode is refused naming
them, as SERIES (a damaged record can't say which it was), not as an empty
library ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "Damaged series").

## What becomes what

| Aniyomi                                  | tsundoku                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| a manga                                  | exactly a Mihon backup's manga: `mihon:<source>:<url>`, in the `Mihon` root                          |
| an anime in the library                  | an anime series, `origin_key = aniyomi:<source id>:<url>` (`animeKeyOf`), in its kind's storage root |
| an anime only browsed (`favorite=false`) | **not imported**: 04 — LEFT OUT, BROWSED                                                             |
| a local anime (source `0`)               | **not imported**: its files stayed on the phone (LEFT OUT, LOCAL)                                    |
| an episode                               | an entry, numbered and placed by `planAnime`, `available = 0`: NOT DOWNLOADED                        |
| `seen`                                   | `read_at`: the history's time, else when it was fetched, else when the anime was added               |
| the place watched (not seen through)     | `last_position`, in **seconds** (the file's milliseconds, floored)                                   |
| history (`lastRead`, `readDuration`)     | `last_opened_at`, and one `reading_events` row whose `page` is the place in seconds                  |
| `dateAdded`                              | the series' `added_at`; with none, the earliest episode fetched                                      |
| categories                               | rating, shelves, hiding and an `aniyomi:` tag, by Mihon's convention (below)                         |
| a MyAnimeList tracker (tracker 1)        | the series' MAL link, `via = 'mihon'`, resolved in AniList's anime catalogue; said as Aniyomi's      |
| title, synopsis, status, genres, people  | as BROWSE's ADD writes them (`planAnime`)                                                            |

**Each anime is planned by `planAnime`** (`src/lib/import/anime-plan.ts`), the
planner BROWSE's ADD uses (`planOf`, `engine/anime-source.ts`), so a backup's
anime numbers its seasons and episodes as ADD would, and its key is the one
ADD gives it: an anime added from BROWSE and the same anime from the backup
are one series. `anime-plan.ts` is called, never changed; the importer wraps
it:

- **The episodes are sorted first**, by their source order (10; 0 is the
  newest, as Mihon's `sourceOrder`), because `planAnime` reads its list in the
  source's own order, newest first, and places an unnumbered episode by where
  it is listed.
- **The number is passed through**: an absent number reads as -1, and
  `planAnime` then numbers the episode by its place.
- **The backup's own state is laid on after**, by episode URL, as Mihon's
  `fromBackup` does in `mihon-plan.ts`: `planAnime` plans every entry unwatched
  with no history, and the series with no rating, shelf, hiding or date of its
  own.
- **The kind is `planAnime`'s.** The writer lets the source's own kind win
  (`sourceKindOfKey`), so a source set to serve films gives a film, in `Movies`.
  The preview counts the same kind the writer gives (`plannedOf` asks the same
  expression, `withSourceKinds`), so that film is a MOVIE on the preview too,
  counted in no unit, since a film has none.

### The place watched: milliseconds, assumed

tsundoku keeps an episode's place in seconds (`last_position`,
[`ANIME.md`](ANIME.md); the reading log's `page` too). The planning read
recalled that Aniyomi keeps it in milliseconds, whatever the field is called,
and nothing on this box could say otherwise. **The importer divides by 1000
and floors** (`secondsOf`), pinned by `tests/backup-apps.spec.ts` (754,400 ms
is 754 s). If a real backup shows seconds, `secondsOf` is the one line to
change, and every anime imported before then holds a place a thousand times
too short.

### Categories

**Two lists, two namespaces.** A manga's `categories` (17) are `order` values
of the manga categories (2); an anime's are `order` values of the anime
categories (4). Each list is resolved against its own: an anime's order 1 is
the anime category of order 1, never the manga category with that order.

**Mihon's convention, applied to Aniyomi's anime categories alike**: a rating
name rates (Amazing 10, Good 8, Okay 6), any other name is a shelf, and a "+"
hides (`categoryEffect`, `mihon-plan.ts`). A reader who rates by category in
Aniyomi does it as in Mihon, which it forked; one who doesn't loses nothing,
since every other name is a shelf, and the name is kept as an `aniyomi:` tag.

**The preview's chips and IMPORT's `leaveOut` go by name**, so the two lists
are merged there, and only there: **a name in both lists is one chip**,
counting the manga and the anime in it. Unticked, it leaves both off their
shelves and unrated, and a "+" still hides (`leftOutEffect`). Two chips of one
name would ask the same question twice, and `leaveOut` could not tell them
apart.

## IMPORT

One job, one Source and one `imports` row, as a Mihon backup's, labelled
`ANIYOMI BACKUP`. Its manga land in the `Mihon` root, its anime where ADD puts
one: in its kind's storage root, found by name with ADD's own call
(`ensureNamedRoot`), so a library whose `Anime` root sits elsewhere gets them
there (`seriesRoot`, `backup.ts`). A second backup merges by the importer's
rescan rule, and its words speak for the source as a Mihon backup's do: a
title, synopsis or status not set here follows it ([`SERIES.md`](SERIES.md),
"Who speaks for the source"; `Source.phoneApp`). A scan of the anime folders,
whose NFOs tsundoku wrote with the same `aniyomi:` keys, never speaks.

The library's facts read `mihon:` and `aniyomi:` keys for an Aniyomi file, so
ALREADY HERE and THE SAME ANIYOMI LIBRARY hold for anime, and the log's NO
SOURCE counts an anime against the extensions' sources (`log.ts`).

## Limits

- **Never checked against a real file** (above). The numbers are the
  repository's and a mirror of Mihon's.
- **No downloads come in.** Aniyomi's downloaded episodes stay on the phone;
  every episode is NOT DOWNLOADED, and the result page offers no folder to copy
  them into (that folder reads Mihon's layout alone).
- **Trackers other than MyAnimeList** are skipped, as Mihon's are. A MAL
  tracker's link is stored as Mihon's (`via = 'mihon'`), and the series screen
  says FROM ANIYOMI'S MAL TRACKER for it on an anime (`viaLabel`, asked whether
  the series is an anime: every `mihon` link on an anime came from an Aniyomi
  backup, since Mihon keeps no anime). An Aniyomi backup's **manga** are planned
  as Mihon's, so their link still says FROM MIHON'S MAL TRACKER: telling those
  apart needs the app stored with the link.
- **A backup in the library's `Mihon/` folder is still read as Mihon's**: the
  folder scan is not this importer.
