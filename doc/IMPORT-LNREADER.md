# The LNReader importer

Reads an LNReader backup (a `.zip` of JSON), chosen on OPEN A FILE
([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)), and writes each novel in LNReader's
library as a novel of its plugin: `lnreader:<plugin>:<path>`, every chapter NOT
DOWNLOADED, with what was read. The page in front of it, the upload, the
preview and the log are IMPORT A BACKUP's; [`IMPORT.md`](IMPORT.md) lists every
importer. The code is `src/lib/import/lnreader-backup.ts` (pure) and
`readLnZip` in `src/lib/server/import/backup.ts`.

A novel's plugin is an LNReader plugin, which tsundoku already runs in all
three editions ([`NOVELS.md`](NOVELS.md)), so a novel from the backup reads
online and downloads as one added from BROWSE does.

## Where each name comes from

**None was seen.** No LNReader backup, schema or source was at hand when the
importer was written, and nothing was fetched. Every name below is the
planning read's recollection of LNReader, close to the shapes tsundoku already
reads from LNReader's own plugins (`LnNovel` and `LnChapter`,
`src/lib/import/novel-plan.ts`: `genres` and `status` as strings,
`releaseTime`, `chapterNumber`). The made-up backups in the tests
(`tests/backup-apps.spec.ts`, `tests/import-backup-apps-db.spec.ts`,
`tests/import-flow.e2e.ts`, `web/tests/import.e2e.ts`) are built from these
same notes, so they prove the importer reads what this page says, not that
LNReader writes it.

| Member                       | Read as                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `Version.json`               | only its presence: a zip with it and no novel is an LNReader backup of an empty library |
| `Category.json`              | a list of `{ id, name, sort, novelIds }`; `novelIds` are LNReader's own novel ids       |
| `Setting.json`               | not read                                                                                |
| `NovelAndChapters/<id>.json` | one novel: LNReader's novel row with its `chapters`                                     |

A novel's fields: `id`, `path`, `pluginId`, `name`, `cover`, `summary`,
`author`, `artist`, `status`, `genres` (one comma-separated string; a list is
joined), `inLibrary`, `isLocal`. A chapter's: `path`, `name`, `releaseTime`,
`readTime`, `unread`, `chapterNumber`, `position`, `bookmark`, `progress`.
A boolean may be JSON's `true` and `false` or SQLite's `1` and `0`.

**Members are found by base name**, without regard to case or folder: a
novel is any `<number>.json`, `Category.json` and `Version.json` anywhere in
the zip (`lnMemberOf`). Nothing says every version of the app keeps the
`NovelAndChapters/` folder, and a zip someone repacked may not.

**The app may hand over a folder** holding a data zip and a download zip
rather than one file (the planning read's recollection). The data zip is the
backup; the download zip has no novel in it and is refused as A ZIP WITH NO
LNREADER NOVEL IN IT.

## Reading the zip

The upload's bytes are already whole in memory (under its 100 MB), so the
zip is read **over those bytes**, through a stand-in for the file handle that
`listZip` and `readMember` (`src/lib/server/zip.ts`, called, never changed)
read with: `read` at a position, and `stat`. This keeps `readBackupFile`'s
signature (bytes in, a reading out), which the web edition's case in
`tests/web/zlib.spec.ts` calls, and opens **no second handle on the upload's
file**: CANCEL may delete it meanwhile, and a file still open can't be removed
everywhere (`dropUpload`). In a tab a member is inflated by `web/zlib.js`.

What it answers (each sentence starts with the file's name and ends NOTHING
CHANGED, but NOTHING TO BRING IN):

| The zip                                                        | The answer                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| its directory doesn't read (cut short, ZIP64)                  | A ZIP THAT DOESN'T READ (app `''`)                                                                  |
| no novel member and no `Version.json`: a CBZ, an EPUB, another | A ZIP WITH NO LNREADER NOVEL IN IT (app `''`)                                                       |
| the members it reads claim more than `MAX_RAW_BYTES` together  | IT UNPACKS TO MORE THAN THE 1000 MB A BACKUP MAY HOLD (app `lnreader`)                              |
| nothing in LNReader's library                                  | NOTHING TO BRING IN · LNREADER BACKUP · 0 SERIES IN ITS LIBRARY · N ONLY BROWSED                    |
| none of its novels reads                                       | NOTHING TO BRING IN · LNREADER BACKUP · N NOVELS IN IT DON'T READ AS LNREADER'S: titles             |
| its library only novels no key can carry                       | NOTHING TO BRING IN · LNREADER BACKUP · N NOVELS FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: titles |
| an LNReader backup                                             | its preview                                                                                         |

**A zip that isn't LNReader's is no app's** (`''`), so its log entry says A
FILE · NOT READ: nothing in it says which app it would have been.

**The members it reads are capped together** before any is inflated.
`zip.ts` caps each member at its own claimed size and 256 MB, never the
archive as a whole, so many small members each claiming a lot would still add
up; the sum of the novels' and `Category.json`'s claimed sizes is held to
`MAX_RAW_BYTES`, as the gzip's limit holds a `.tachibk`. A member that claims
less than it inflates to stops at its claim (`readMember`).

**Each member is foreign input.** Each novel is parsed on its own: one that
isn't JSON, isn't an object, or has no `path` or `pluginId` is refused by its
`name` (untitled when it has none) and the rest come in; one whose bytes
don't inflate is refused untitled. When no novel in the library reads, the
refusal names those that didn't, as every app's does
([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "Damaged series"): a field a real
LNReader backup renamed (`plugin_id` for `pluginId`) fails every novel, and
the sentence says so instead of calling the library empty. A `Category.json`
that doesn't read leaves the novels uncategorised.

**MADE** comes from the file's name, as any backup's (`madeAtOf`): a
`YYYY-MM-DD_HH-MM` in it, or none.

## What becomes what

| LNReader                                  | tsundoku                                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| a novel in the library                    | a novel series, `origin_key = lnreader:<pluginId>:<path>` (`novelKeyOf`), in the `Library` root |
| a novel not `inLibrary`                   | **not imported**: 04 — LEFT OUT, BROWSED                                                        |
| a local novel (`isLocal`, plugin `local`) | **not imported**: its files stayed on the phone (LEFT OUT, LOCAL)                               |
| a plugin id no key can carry              | **not imported**, by its title: LEFT OUT, A PLUGIN ID TSUNDOKU CAN'T READ (below)               |
| a chapter                                 | an entry, numbered and placed by `planNovel`, `available = 0`: NOT DOWNLOADED                   |
| `unread` false                            | `read_at`: its `readTime`, else when it came in                                                 |
| `readTime`                                | `last_opened_at`                                                                                |
| `progress`, `bookmark`                    | not kept (below)                                                                                |
| categories                                | rating, shelves, hiding and an `lnreader:` tag, by Mihon's convention (below)                   |
| the plugin                                | a `source:` tag with its name                                                                   |
| title, synopsis, status, genres, people   | as BROWSE's ADD writes them (`planNovel`)                                                       |
| `cover`                                   | kept only as ADD keeps one: an http(s) address, never LNReader's blank or a path (below)        |

**Each novel is planned by `planNovel`** (`src/lib/import/novel-plan.ts`), the
planner ADD uses (`addNovel`, `novels/source.ts`), so its key is the one ADD
gives it: a novel added from BROWSE and the same novel from the backup are one
series. `novel-plan.ts` is called, never changed; the importer wraps it:

- **The chapters are in the source's order, oldest first**, as `planNovel`
  wants: by LNReader's `position` when every chapter has one (assumed to be
  its place in the plugin's list, oldest first), else in the order the file
  lists them.
- **What was read is laid on after**, by chapter path: `unread` false is read,
  at its `readTime` when that parses, else at the import's own time. LNReader
  writes `readTime` as SQLite does (`YYYY-MM-DD HH:MM:SS`), which only some
  browsers parse; it is read as the ISO form it is with a `T`, in the reader's
  own time (`lnTimeOf`; which zone LNReader means is not known).
- **No place is kept.** A chapter NOT DOWNLOADED has no book to hold a place
  in, and LNReader's `progress` is a share of a page tsundoku doesn't have.
- **The plugin's name**, for the `source:` tag and the preview: the installed
  plugin's (`novel_plugins.name`), else what an added repository lists it as
  (`novel_listings`), else its id (`pluginNamesOf`, `backup.ts`).
- **A novel's cover is kept as ADD keeps one** (`publicCover`, `novels/source.ts`):
  only an `http://` or `https://` address that isn't LNReader's "cover not
  available" picture (`lnCoverOf`). The picture's pattern is one export,
  `LN_DEFAULT_COVER` in `lnreader-backup.ts`, which ADD's `DEFAULT_COVER` in
  `novels/source.ts` reads too, so the two refuse the same picture by
  construction. LNReader's plugins store that picture for a novel
  whose site gives none, and a cover the reader set in LNReader is a path on
  the phone, which nothing here can fetch. Either would be written as the
  series' site cover, which beats a linked one (`automaticCover`,
  `covers.ts`), so the plan carries none and the series keeps what it has.
  Whether an address is public is the covers pass's to check (`publicFetch`).
- **A plugin id must parse.** `parseNovelKey` (`library/downloads.ts`) takes
  `[A-Za-z0-9._-]+` only, and a key that doesn't parse is no family's: nothing
  would download it, follow it or read it online. Such a novel is left out by
  its title, with that reason, and never written. It is not counted in the
  library either: the count that refuses a file (`lnreaderLibrary`) and the
  plan (`lnreaderRead`) read one split of the library (`librarySplit`), so a
  file whose library holds no other novel is refused, naming them with the
  same why (`1 NOVEL FROM A PLUGIN WHOSE ID NO SERIES CAN CARRY: Novel 1`,
  beside any that didn't read), and never offered as IMPORT 0 SERIES. A
  preview read before that rule, kept with 0 series, reads its file again
  when opened, so it shows the refusal, and its IMPORT starts nothing.

### Categories

**LNReader's default category is no shelf.** By the planning read's
recollection, LNReader has a built-in category every novel with no other sits
in; read as a shelf, it would shelve the whole library. It is told by its id,
**1**, LNReader's first row, since the app may have named it in the reader's
own language, and by the name **Default** (any case), for a backup whose ids
moved (`isDefaultCategory`). It is no chip, no shelf and no tag.

The others name their novels by LNReader's own `id`, mapped through each
novel file's `id`. **Mihon's convention applies to them alike**: a rating
name rates (Amazing 10, Good 8, Okay 6), any other name is a shelf, and a "+"
hides (`categoryEffect`, `mihon-plan.ts`). A reader who never rated by
category loses nothing, since every other name is a shelf, and the name is
kept as an `lnreader:` tag. Unticked on the preview, a category is no shelf
and no rating, and a "+" still hides (`leftOutEffect`).

## IMPORT

One job, one Source and one `imports` row, labelled `LNREADER BACKUP`. A novel
lands where ADD puts one: the root named `Library`, found by name with ADD's
own call (`ensureNamedRoot`; `seriesRoot`, `backup.ts`), whatever its path; made
at tsundoku's own device folder (`devices/tsundoku/Library`) when there is none. A second backup merges by the
importer's rescan rule, and **its words speak for the source** as a Mihon
backup's do, although its root is tsundoku's own device folder: the file says
it is a phone app's (`Source.phoneApp`), where the writer's own rule would
read that folder as tsundoku's own book. An EPUB tsundoku wrote carries the
same `lnreader:` key and never speaks ([`SERIES.md`](SERIES.md), "Who speaks
for the source").

The library's facts read `lnreader:` keys for an LNReader file, so ALREADY
HERE and THE SAME LNREADER LIBRARY hold for novels. A plugin is installed when
`novel_plugins` has it and it did not fail, as an extension is; the preview's
INSTALL posts `ln:<plugin id>`, which EXTENSIONS' own `install` action takes
(`pluginOf`), and its REVIEW… and ADD A REPOSITORY open EXTENSIONS' novels
tab, as the result page's ADD A REPOSITORY does (read from the novels' keys,
[`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)). The log's NO SOURCE counts a novel against `novel_plugins`, comparing the
key's prefix exactly (`lacksSource`, `log.ts`): a plugin id may hold `_`,
which LIKE would read as any one character. The log heads a novel's missing
plugins PLUGINS.

## Limits

- **Never checked against a real file** (above).
- **No downloads come in.** LNReader's downloaded chapters stay on the phone;
  every chapter is NOT DOWNLOADED, and DOWNLOAD fetches it from its plugin.
- **The place in a chapter is not kept**, nor bookmarks.
- **A backup in the library folder is not read**: LNReader's is read only on
  OPEN A FILE (HELP's THE LIBRARY FOLDER row says NOT YET for it).
- **A preview counts a novel in volumes**, as the registry counts a novel
  (`kindUnit`), though LNReader counts chapters and a plugin's entries are
  chapters. On purpose: the preview counts each series as IMPORT writes it
  (its kind, [`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), 01), and once written
  every screen calls these entries VOL. (the series screen, a sheet's
  `12 VOL · 3 READ`), so CHAPTERS on the preview would be true of LNReader and
  false of the series a minute later; the result's 03 says VOLUME too
  (`0 VOLUME FILES CAME IN`). The fix is the registry's (a plugin novel's
  entries are chapters however they came, and BROWSE's ADD says VOL too), not
  this preview's (`tests/import-backup-apps-db.spec.ts` holds it).
