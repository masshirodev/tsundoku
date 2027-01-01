# The web edition's folder of the reader's own

The self-hosted app reads library folders on the workstation. The web edition
([`WEB-EDITION.md`](WEB-EDITION.md)) has no workstation: its server runs in
the tab. This is how it reads a folder on the reader's own computer instead,
or files from a phone or tablet: CBZ, CBR, 7z, tar, PDF, image folders and EPUB, scanned by the
same importers into the tab's library. Nothing is uploaded and nothing is
written to the folder.

Designed in the handoff `web-edition-folder` (in the design repository; 18
boards), which answers the brief `WEB-EDITION-FOLDER.md`. The owner accepted
the designer's four defaults on 2026-11-27:

1. Firefox and Safari: offer both ways, defaulting to READ FROM THE FOLDER;
   COPY IN offered with its size against the browser's share, only when it
   fits.
2. A plain folder of comics (a folder per series, CBZ files or image folders
   inside) is read everywhere. CBR and PDF are not read yet: they are listed by
   name as NOT READ YET. (A CBR, a 7z, a tar and a PDF read since, as a CBZ
   does: "NOT READ", below.)
3. Downloads into the same folder: not now. The mount is read-only.
4. Phones and tablets pick files, which are copied in; each says a whole
   folder works on a computer.

## Which way a browser gets

Decided by what the browser has, never by its name (`wayHere`,
`src/lib/web/folder.ts`):

| The browser has                                     | The way                                         |
| --------------------------------------------------- | ----------------------------------------------- |
| a coarse pointer and no hover (a phone or a tablet) | **files**: OPEN FILES →, copied in              |
| `showDirectoryPicker` (Chrome, Edge)                | **kept**: the folder, kept across visits        |
| neither (Firefox; Safari by the same rule)          | **pick**: `<input webkitdirectory>`, each visit |

The phone test comes first and is the house's own device rule written as a
media query, `(pointer: coarse) and (hover: none)`: Chrome on Android and
Safari on an iPad have no folder picker. The first paint of GET STARTED's
title and lede says the right thing by CSS, before any script runs.

## The mount

The server code reads files with `node:fs`, mostly synchronously
(`existsSync`, `readdirSync` while a scan lists its sources), and a picked
folder can only be read asynchronously. So the picked folder is **one
read-only folder in the web edition's fs**, at `/folders/<the folder's own
name>` (`web/mount.js`, routed by `web/fs.js`):

- When the mount is given its backing it **walks it once** and keeps the
  tree in memory: names, kinds, sizes, times. `existsSync`, `readdirSync`,
  `statSync` and their promise forms answer from the tree at once.
- Only the bytes go to the backing: `open` and `read` at a position,
  `readFile`, `createReadStream`, each a `File.slice()`. The importers and
  the page reader run on the mount unchanged.
- **Every write throws `EROFS`**: `writeFileSync`, `mkdirSync`, `rmSync`,
  `renameSync`, `copyFileSync`, `open(…, 'w')`, and the rest.
- One folder at a time. The path carries the folder's own name, so the same
  folder mounts at the same path on every pick, and the series the scan wrote
  (whose paths are absolute) are found where they were.

A backing is one of:

- a `FileSystemDirectoryHandle` the reader picked (Chrome, Edge);
- the `File`s of `<input webkitdirectory>` (Firefox, Safari), this visit only;
- a directory in this browser's own storage (OPFS) the files were copied
  into (COPY IN, and a phone's files), which is a handle too;
- inside the phone app, the `File`s Android's folder sheet hands back to a
  `webkitdirectory` input ([`ANDROID.md`](ANDROID.md), "Choosing a file").
  Each comes from its own document Uri and carries **no relative path**, so the
  folder is named `TREE_NAME` (`Folder`, `src/lib/web/folder.ts`, `pickedName`)
  and its files sit **flat at its top** (`relOf`, `web/mount.js`): series group
  as loose files do (below, "Copying in"), and two files of one name in two
  subfolders collide, the later winning. A folder picked again this way is
  `Folder` again, so CHOOSE AGAIN passes; one first named by a real path and
  then picked as a tree is refused, naming both. That is all the fixed name
  does: every tree is `Folder`, so for a library first opened as a tree,
  **any** tree passes CHOOSE AGAIN (FolderLayer's `expect: f.name`, compared
  in `openPickedFolder`) and is mounted at `/folders/Folder`, and its scan
  marks the first tree's chapters gone, since the plain folder's and Mihon's
  sources mark what is missing (`markMissing`,
  `src/lib/server/import/folder.ts`; the EPUBs' does not). Keeping the fixed
  name is an open owner's decision (c1597's).

**A mount that cannot be read is not an empty folder.** Before a later
visit's ALLOW, after a refusal, after the folder moved, or in Firefox before
it is chosen again, the mount knows the folder by name and has no backing:
every read throws `EACCES`, saying why, and **a scan refuses** before it
starts (`startPickedScan`, `src/lib/server/import/folder.ts`). A scan of an
absent mount would see no files, and a source that marks what is missing
would mark every chapter gone.

**A file changed since the walk.** Chrome's `File` from `getFile()` stops
reading once the file on disk changes. The mount asks the handle for a fresh
`File` on each read, so only a file changed in shape or removed fails; it
fails as a page that could not be read (the reader's RETRY), and RESCAN walks
the folder again before it scans.

## Between the page and the server worker

The server runs in a dedicated worker of the tab that leads
([`WEB-EDITION.md`](WEB-EDITION.md), "One tab leads"). The page's word on the
folder (`window.__tsundokuFolder`, `web/boot.js`) goes to that worker: this
tab's own, or another tab's over a `BroadcastChannel` (a handle and `File`s
both travel by structured clone). Each message is answered once
(`tsundoku-folder-done`), or given up on after five minutes, long enough for a
large folder's walk. The worker's side is `web/folder-worker.js`:

| Message     | What the worker does                                         |
| ----------- | ------------------------------------------------------------ |
| `give`      | walks a handle or `File`s and makes them the mount's backing |
| `refused`   | the reader said no: the mount withholds, saying so           |
| `find`      | looks for the folder again, as at its start                  |
| `copy`      | copies files into OPFS (below)                               |
| `keep-copy` | the copy is the folder from now on                           |
| `undo-copy` | the copy is deleted                                          |
| `forget`    | REMOVE: no folder, and a copy in OPFS deleted                |

**What the browser keeps** is one IndexedDB record (`src/lib/web/folder-idb.ts`):
the folder's name, its way, and, for a kept folder, its handle (a handle
cannot be kept in SQLite). A dedicated worker has IndexedDB, so **the worker
finds the folder by itself** when it starts: on a first open, a reload, and a
tab taking the lead. A kept handle is read only once Chrome says it may be
(`queryPermission` is `granted`; `prompt` is the later visit's ask, `denied`
the reader's no); a copy is found in OPFS by name; a folder picked for one
visit has to be chosen again, because its `File`s die with the tab that
picked them, a takeover's included.

**What the library keeps** is migration 86's `picked_folder`: the name, the
mount path, the way, when it was added and last read, its counts, and the
NOT READ list. The screens read it through `/api/folder`, which also answers
`?entry=<id>`: whether that chapter's file is in the folder.

## The scan

Every door that starts a scan (the library's `?/scan` from RESCAN, MORE and
GET STARTED, `/api/scan`, the command palette, `/search`'s command) reaches
`startScan` (`src/lib/server/import/index.ts`), which in the web edition
hands over to `startPickedScan` when the worker has set
`globalThis.__tsundokuFolder` (absent on the self-hosted app). It refuses
when no folder is chosen or this visit cannot read it, walks the folder again,
and runs the picked folder's own sources (`pickedSources`) through the same
runner and writer as the self-hosted scan. The end is written to
`picked_folder` (`recordPickedScan`) inside the scan's job, just before the
job is marked finished (`runImport`'s `beforeFinish`). The library stops
polling once it sees the job finished, so a record written after it left a
reload in between showing the scan over with nothing found, until something
else reloaded the page. In Firefox under load that took two minutes and
more.

**The walk comes first, and is waited for, on every screen's door.** The
library's `?/scan` (RESCAN from the sidebar and MORE, GET STARTED, OPEN A
FOLDER, SETTINGS' RESCAN, a copy finished) walks the folder
(`walkBeforeScan`) before it asks `startScan`, and the scan reads that walk.
A folder moved, renamed or no longer allowed since it was read fails the walk:
the mount withholds it with why (`moved`, `refused` or `ask`, else
`unreadable`; the same reasons `findFolder` gives), the scan refuses with
`<FOLDER> CAN'T BE READ IN THIS VISIT · <why>`, and the band and the
sidebar's row say so. The doors that are not screens (`/api/scan`, the
command palette, `/search`'s command, the engine's run) answer at once, as
`startScan` always has; their walk fails the same way afterwards, and the
screens say so on their next read.

**What it counts is what the viewer may see.** The folder's series count is
not kept: it is counted when the record is read (`pickedRecord(db, reveal)`),
with the library's own rule (`VISIBLE_SQL`: the series not hidden, its root
not hidden), so a Hentoid gallery or a series hidden by hand is not counted
while reveal is off. NOT READ leaves out, with reveal off, every path under a
hidden series' folder: a path carries the series' title.

After the scan, duplicate books are looked for (`findDuplicates`), as after the
self-hosted one ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md), "In the web
edition"). It reads the folder's pages, so it needs the folder for as long as it
runs; closed before it ends, it goes on at the next scan.

### What it reads, and in what order

Each file is claimed by exactly one importer, in this order
(`src/lib/server/import/folder.ts`):

1. **Hentoid**: `H/.Hentoid/`, `.Hentoid/` or `Hentoid/` at the folder's top
   ([`IMPORT-HENTOID.md`](IMPORT-HENTOID.md)). Hidden, as everywhere.
2. **Mihon's downloads**: `<Source> (<LANG>)/<Series>/<Chapter>.cbz` at the
   top, and `Mihon/downloads*/<Source>/…`. A chapter is a folder or any
   archive the plain folder reads (a CBZ, a CBR, a 7z, a tar), never dropped for its
   format. All of `Mihon/` is Mihon's: a backup there is NOT READ: a folder's
   scan imports no backup, and IMPORT A BACKUP does, from the file picked
   there ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md)). So is a CBR, a 7z, a tar or a PDF under
   `Mihon/` outside its downloads (`IN MIHON’S FOLDER, OUTSIDE ITS DOWNLOADS`),
   which nothing else reads.
3. **EPUB**, at any depth outside those, keyed `epub:<folder>/<path>`.
4. **The plain folder of comics** for the rest
   ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A plain folder of comics").
   A file that names a volume beside a chapter is numbered, labelled and
   placed by the rule the self-hosted scan's loose comics use
   (`src/lib/import/comic-places.ts`): `v01 c001` and `v02 c001` are
   `Vol. 1 Ch. 1` and `Vol. 2 Ch. 1` at two places, never one chapter at
   one place, and two copies of one chapter take two places. RESCAN writes
   each chapter's label and place again from the plan, so a folder read
   before this gets them at its next RESCAN, and a chapter whose file went
   (marked gone) keeps a place no other is moved onto. A file replaced under
   another name (`c003.cbz` by `c003 (HQ).cbz`) is the same chapter: its gone
   entry shares its replacement's place, the duplicates pass keeps the copy
   you can open and carries the read state onto it
   ([`DUPLICATE-CHAPTERS.md`](DUPLICATE-CHAPTERS.md)), and the chapters
   after it keep their places.

All but Hentoid's source are named `Folder`: they share the folder's one root
(a root is found by its path), and the band says FOLDER.

### NOT READ

Every file the scan meets and does not read is named, with why, never skipped
silently: an archive that is not whole or doesn't open (`THE ARCHIVE ENDS
EARLY · COPY IT AGAIN`), a PDF that doesn't (`THE PDF DOESN’T OPEN WHOLE ·
COPY IT AGAIN`), one locked with a password (`LOCKED WITH A PASSWORD`: a PDF
encrypted with no password to open is read, every page drawn), one
past the limits of pages, bytes or time (`TOO LARGE TO OPEN`), a file that
couldn't be read just now, which is not damage (`COULDN’T BE READ JUST NOW ·
RESCAN TO TRY AGAIN`: changed since the folder was read, moved, or a cloud
read refused or signed out, whichever read failed, the first look at its
format included; for a CBR, a 7z or a tar, also its decoder not starting;
[`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A CBR"), one whose pages the browser's share had no room to keep (`NO ROOM
LEFT TO KEEP ITS PAGES · FREE SOME SPACE, THEN RESCAN`: a full share, or a
private window's small one; "A 7z or a tar" there), a Mihon backup, and a
CBR, a 7z, a tar or a PDF under
`Mihon/` outside its downloads. Pictures and text outside a chapter are neither read
nor listed: they were never comics. The list is tried again at each RESCAN.

A CBR (`.cbr`, `.rar`), a 7z (`.cb7`, `.7z`) or a tar (`.cbt`) is read as a
CBZ is, its bytes deciding whatever it is called
([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A CBR" and "A 7z or a tar"): the
server worker decodes it with libarchive compiled to WebAssembly,
into the comic cache, which in a tab is in the browser's storage (the tab's
file system, [`WEB-EDITION.md`](WEB-EDITION.md)), in slices that leave the
screens answering. A tab keeps at most half the room its share leaves past
the library's reserve for the comics unpacked there, and 4 GB at most, as a
computer does: the covers drawn after the scan read the pages the scan
unpacked, rather than unpacking each archive again.

A PDF is read the same way ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A
PDF"): a page that is one JPEG is kept as that JPEG, and every other page is
drawn by pdf.js in the server worker the first time it is shown, and kept in
that cache.

**A list stored by an earlier scan keeps its words.** A NOT READ list is kept
with the folder's record, and a CBR, a 7z or a PDF an earlier scan named is
still on it, as `CBR · READ FROM THE NEXT RESCAN`, `7Z · READ FROM THE NEXT
RESCAN` or `PDF · READ FROM THE NEXT RESCAN`, until RESCAN reads it; every why a list
was ever stored with keeps a line (`whyLine`, `src/lib/web/folder-view.ts`).

## The screens

All under `__WEB_EDITION__`; the self-hosted app draws none of them.

- **The empty library** is GET STARTED's web variant
  ([`ONBOARDING.md`](ONBOARDING.md), "The web edition"): 01 Open a folder
  (`OpenFolder.svelte`), with what a folder can hold, that nothing is
  uploaded, and that Chrome asks once.
- **The scan's end** replaces IMPORT FINISHED: `✓ <N> SERIES · <M> FILES NOT
READ` with SHOW THE <M> →, opening the NOT READ list (`ScanEnd.svelte`,
  `NotReadSheet.svelte`).
- **The sidebar's folder row**, under the shelves (`FolderRow.svelte`): the
  folder's name and series, then `READ JUST NOW · RESCAN`, `○ ASKED ON THE
FIRST ▶ OF A VISIT`, `○ NOT FOUND · CHOOSE IT AGAIN`, `○ NOT ALLOWED THIS
VISIT` or `○ CHOOSE IT AGAIN TO READ`. Its RESCAN opens the sidebar's own
  question.
- **SETTINGS › 05 — LIBRARY**: FOLDER (or FILES, copied in) and NOT READ
  beside KEPT and CLEARED BY ([`SETTINGS.md`](SETTINGS.md)); with no folder,
  `FOLDER · None` and OPEN A FOLDER →, the way to choose one again once the
  library is not empty.

### The later visit's ask, on the first ▶

The handoff's note n3: "on the first ▶ of a visit, not a band. A library that
only browses never sees it." The library, its covers and what was read are
already in the tab's database, so browsing asks nothing. `FolderLayer.svelte`
(drawn by the layout) holds a way into the reader when the folder cannot be
read and the chapter is the folder's (the server's word, `/api/folder?entry=`;
a chapter read online from a source never asks), and opens the ask: READ FROM
<FOLDER>, NOT NOW, ALLOW AND READ →. ALLOW's press is the tap Chrome needs to
raise its own question (`requestPermission`), and the chapter opens once it is
answered yes. The four ways a screen is reached:

- **a tap on ▶** (a plain link, the series' chapter row) and **a `goto`**
  (CONTINUE's Resume, from the library): `beforeNavigate` cancels, asks, and
  goes on to the same address;
- **a popstate** back or forward into `/read/`: cancelled the same way, and
  gone on by the same step of history (`history.go(delta)`);
- **a whole load** of `/read/<entry>` (a reload, a bookmark) has no navigation
  to hold: the ask opens over the reader once the layout mounts, and the
  reader reads its data again after ALLOW. The reader is drawn without the
  other screens' chrome, so the layout mounts the layer over it on its own,
  with the bands off (`<FolderLayer bands={false} />`); without that the
  ask never opened and the chapter could not be read.

In Firefox and Safari the ask is CHOOSE <FOLDER> →, COPY IN INSTEAD, NOT NOW.
A folder chosen again must have the same name; "nothing is read again unless
it changed": a re-pick gives the mount its backing and does not scan.

**RESCAN asks the same way**: the confirm of RESCAN's question, posting
`/?/scan`, is held while Chrome's question is raised by that same tap, then
posted as it was, and the server says what the folder allows.

### Errors

- **The folder moved or was renamed** (`NotFoundError` on the walk): a band
  over every screen, `○ <FOLDER> ISN'T WHERE IT WAS`, with CHOOSE IT AGAIN →;
  the library stays.
- **Chrome was refused**: `○ CHROME WASN'T ALLOWED TO READ <FOLDER>` with ASK
  AGAIN and ✕, and the line for a folder blocked for good (the site's
  settings beside the address). The next ▶ asks again.

Neither band polls the library's load; the folder's own answer is asked again
every 1.5 s only while the folder is being read or copied, for ten minutes at
most.

**A press says what its write came to, where it was pressed.** The library's
record of the folder (`choose`, `src/lib/web/folder.ts`) and the scan
(`scanFolder`) each answer in words when they did not go through, and every
screen that pressed them draws those words:

- **A folder the library did not confirm** (`choose` after OPEN A FOLDER,
  CHANGE, CHOOSE IT AGAIN or a copy kept). Lost with the tab that ran the
  server, or with no answer at all (`nobodyAnswered`), it says
  `THE CHANGE IS NOT CONFIRMED · TSUNDOKU DID NOT ANSWER`, starts no scan,
  and reads `/api/folder` again, which shows a choice that did land, with
  RESCAN beside it. Refused, it says
  `THE FOLDER COULDN'T BE READ · THE LIBRARY REFUSED THE FOLDER (<status>)`,
  as the worker's own errors are said.
- **A scan refused or lost** says the library's words
  (`<FOLDER> CAN'T BE READ IN THIS VISIT · …`) or
  `THE CHANGE IS NOT CONFIRMED · …`. A scan that started says nothing new;
  one answered `type: 'error'` says nothing.

Where: OPEN A FOLDER says it under its press (GET STARTED); SETTINGS under its
folder rows (`folderNote`, beside the cloud's `cloudNote`), for RESCAN, CHANGE
and its own OPEN A FOLDER, whose row goes once the folder is read again; the
folder's own band with ✕ says it for the moved band's CHOOSE IT AGAIN and a
copy kept (`FolderLayer.svelte`). The next press there clears it.

## Copying in

Firefox's and Safari's second way, and a phone's only one. After the scan a
folder read this visit offers the choice (FF-Choice-Desktop): READ FROM THE
FOLDER, the default, or COPY IT INTO <BROWSER> with its size against the
browser's share (`navigator.storage.estimate()`), offered only when it fits;
a share not measured offers nothing and says so.

The copy runs in the server worker (`web/copy.js`), file by file, through a
sync access handle in pieces of a megabyte, never a whole file in memory: the
one way every OPFS browser shares. **A file is either whole or absent**: a
write the browser refuses part-way (`QuotaExceededError`) removes the file it
was writing and stops the copy, and the band says `○ COPYING STOPPED · THIS
BROWSER'S SHARE IS FULL` with the counts, the files not copied, UNDO ALL and
KEEP THE <N>. A copy that finished becomes the folder: the mount's backing is
the OPFS directory, with no pick on later visits.

A phone's files are copied into a folder called `Files`; ADD on SETTINGS copies
more into it. Loose files group into series by ComicInfo.xml's `Series`, else
by what the file's name says, else one series each
([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md)).

## REMOVE

The handoff's note n5. REMOVE asks (`RemoveFolderSheet.svelte`):

- **Keep its series** (checked by default): covers, read state, ratings and
  shelves stay; a chapter will not open until a folder holding it is chosen
  again.
- **Take its series out**: they leave the library, and what the reader made
  of each is remembered by its key in migration 86's `remembered_series`,
  so choosing the folder again brings it back as it was.

In both, the files on the computer are not touched, and a copy in OPFS is
deleted, freeing its space. The sheet closes on a REMOVE the library
confirmed, and on one that landed but whose answer was lost with the tab: the
library's next answer no longer has the folder, so the sheet closes with its
row (through its `onclose`, so SETTINGS' flag that opens it is reset, and the
next folder opened on the same page does not find it open). One lost before it
landed stays open with `THE CHANGE IS NOT CONFIRMED · TSUNDOKU DID NOT ANSWER`
under its question, and one refused with `TSUNDOKU REFUSED IT`; the server
worker forgets the folder either way, since the reader asked for it, and the
library's next answer says whether it still reads it. **CHANGE** picks another folder; the
old folder's series stay, as REMOVE's default keeps them.

What a take-out remembers (`src/lib/server/import/picked.ts`): the series'
title, kind, direction, rating, favourite and hidden as the reader left them;
its shelves, by name; each entry's read state, rating and favourite, by the
entry's key; and its reading log, so HISTORY and the counts come back. A
series' delete cascades through some forty tables (`REFERENCES series(id)`);
tags (a RESCAN finds them again), catalogue links (asked again), highlights
and Works are not remembered. The restore runs when the scan creates the
series again (the source's `written` hook), and the memory is spent. A
tombstone would keep the series out, the opposite of what take-out means, so
none is written.

## Beside the folder: the cloud

The reader's Google Drive, Dropbox or OneDrive is the other way into YOUR
FILES ([`WEB-CLOUD.md`](WEB-CLOUD.md)). It shares this mount's read-only fs
(`mountFs`, `web/mount.js`), the plain folder's importers (`pickedSources`,
whose EPUB keys take a `keyBase`), and REMOVE's take-out (`takeOutUnder`,
`picked.ts`). GET STARTED shows the two ways together.

## What is not here yet

- **Video files** (an MP4, an MKV) are neither read nor named: the scan
  builds a Mihon source and an EPUB source (`pickedSources`,
  `src/lib/server/import/folder.ts`) and no anime one, and NOT READ's names
  (`notReadByName`) have no reason for a video, so an episode in the folder is
  passed over as a picture is. Once a scan lists one, its bytes need nothing
  more: the episode's route (`/api/anime/file/<entry>`) asks `statSync` and
  `createReadStream(path, { start, end })`, which the mount answers from the
  File's `slice()`, and `web/stream.js` hands that stream on (measured over a
  3 MB file: a 1 MiB range and the last 10 bytes came back exact). Whether the
  browser can decode it, and the words when it can't, are the player's.
- **A Mihon backup** in the folder is named, not read: it comes in through
  IMPORT A BACKUP, which reads it in this edition too
  ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "In the web edition").
- **A renamed folder** chosen again mounts under its new name, so its series
  are new ones; the old name's stay, as CHANGE leaves them.
- **Safari** is not run by any test project: its path is Firefox's by the
  feature rule, and its share is not measured.

## Testing

- `tests/web/fs.spec.ts`: `open`, `read` at a position and past the end, a
  folder opened then read, a stream, against Node's own fs.
- `tests/web/zlib.spec.ts`: `inflateRaw` and `gunzip` on DecompressionStream,
  their bound, and a CBZ's member read by `zip.ts` through it.
- `tests/web/mount.spec.ts`: the mount over a fake handle tree and fake
  `File`s, `EROFS` on every write, a mount with no backing refusing.
- `tests/web/folder-view.spec.ts`: every line the screens draw, and `wayHere`.
- `tests/web/folder.spec.ts`: the page's side of a pick, over a stand-in relay,
  IndexedDB and `/api/folder`: a folder named by its Files' relative path, a
  tree's Files with none opened under `TREE_NAME`, nothing picked as
  cancelled, CHOOSE AGAIN's compare, the scan's three answers (lost with
  the tab, refused, started), and the library's answer to a folder chosen,
  a copy kept and REMOVE: confirmed, lost with the tab (the relay's own
  `lostAnswer`, and no answer at all), and refused (a JSON answer, a 503
  among them). The page is the tab's: `editionHere` is mocked to `web`, since
  only there is the relay's plain 503 a lost answer.
- `tests/folder-plan.spec.ts`, `tests/folder-import-db.spec.ts`: the plain
  folder, NOT READ, the claim order, RESCAN, REMOVE and the restore;
  `tests/comic-places.spec.ts`: the volume, the label and the walk the plain
  folder shares with loose comics.
- `tests/archive.spec.ts`: the decoder a CBR, a 7z or a tar is read by, and a
  PDF's picture rule and its pages drawn one by one, in Node.
- `web/tests/folder.e2e.ts`: the browser cases ([`TESTING.md`](TESTING.md),
  "The web edition"), a 7z's, a CBR's and a PDF's pages drawing in both
  browsers among them. In Chromium's kept folder, the words of a press that
  did not go through: OPEN A FOLDER with its choice lost, then its scan
  refused and lost, then SETTINGS' REMOVE that lands with its answer lost,
  its sheet closing, and SETTINGS' own OPEN A FOLDER on the same page, whose
  scan is refused and over which no REMOVE sheet opens ('OPEN A FOLDER says…'); SETTINGS' RESCAN refused for real and lost, and the
  moved band's CHOOSE IT AGAIN with its scan lost ('a folder gone since it was
  read…'); REMOVE lost, its sheet staying ('REMOVE: keeping…'). A post is lost
  or refused by wrapping the page's `fetch` for the next one (`answerNext`):
  the tab's own service worker answers it, out of `page.route`'s sight; one
  that lands first (`landThenLose`) reaches the server, and its answer is
  dropped for the relay's lost one.
