# The web edition's cloud storage

The web edition ([`WEB-EDITION.md`](WEB-EDITION.md)) runs its server in the
tab, so it can't read a folder on a workstation. [`WEB-FOLDER.md`](WEB-FOLDER.md)
covers a folder on the reader's own computer. This document covers the other
way in: the reader's **Google Drive**, **Dropbox** or **OneDrive**. The tab
signs in to the service, lists the files the reader chose, and reads them
from the service. The same importers run on them, so CBZ, CBR, 7z, tar, PDF,
image folders as ZIP, and EPUB come into the tab's library as the folder's do. Nothing goes
through any server of ours, the sign-in stays in this browser, and nothing
in the cloud is ever written or deleted.

The design is in the handoff `web-edition-cloud` (in the design repository,
27 boards, notes n1–n7). It answers the brief `WEB-EDITION-CLOUD.md` (card
c1146). The owner accepted the designer's five defaults on 2026-12-07:

1. **Google Drive reads only what the reader picks**, in Google's own picker
   (the `drive.file` scope). That scope needs no restricted-scope
   verification and no yearly security review. The cost to the reader: they
   select a folder's files, not the folder, and a volume added to Drive later
   comes in only when it is picked (ADD MORE).
2. **Dropbox and OneDrive are browsed in tsundoku's look**, one screen for
   both, as the folder is. A chosen folder is listed again at each RESCAN.
   Both use read-only scopes.
3. **Both READ FROM THE CLOUD and COPY IN are offered**, chosen once per
   service after picking. COPY IN is the default on a phone or tablet (only
   when it fits the browser's share); READ FROM THE CLOUD is the default on a
   computer. Reading from the cloud keeps each chapter once it has been opened.
4. **Google Drive first, then Dropbox**; OneDrive reuses Dropbox's browse
   screen.
5. **The self-hosted app doesn't get this now.**

## Where it stands

| Service      | State                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| Google Drive | Built and tested end to end, with Google and Drive stood in for (below). |
| Dropbox      | Built and tested end to end, with Dropbox stood in for (below).          |
| OneDrive     | Built and tested end to end, with Microsoft stood in for (below).        |

None of the three OAuth apps is registered yet, so no build offers any
service until the owner registers them ("Configuration").

## Configuration

Each service needs an OAuth app registered by the owner, and the build needs
that app's **public** values. There are five:

| Variable                         | What it is                                                              |
| -------------------------------- | ----------------------------------------------------------------------- |
| `TSUNDOKU_GOOGLE_CLIENT_ID`      | The Google Cloud project's OAuth client ID (a "Web application" client) |
| `TSUNDOKU_GOOGLE_PICKER_API_KEY` | An API key in the same project, for Google's picker                     |
| `TSUNDOKU_GOOGLE_PROJECT_NUMBER` | The project's number, which the picker takes as its app ID              |
| `TSUNDOKU_DROPBOX_APP_KEY`       | The Dropbox app's key                                                   |
| `TSUNDOKU_ONEDRIVE_CLIENT_ID`    | The Microsoft Entra app registration's application (client) ID          |

**None of them is a secret.** A browser-only app has no secret to keep:
each value ships inside the page, and anyone can read it there. What stops
another site from using them is each service's list of allowed redirect
addresses and origins, not the values. **No client secret exists anywhere**:
Google's browser sign-in takes none, and Dropbox and Microsoft use PKCE
instead of one ("Signing in").

**Where they go:**

- **A local build** (`yarn run build:web`, `yarn run test:web`): the
  checkout's `.env`. `vite.config.ts` reads the five with Vite's `loadEnv`, so
  a variable set in the shell works too. `.env.example` lists them,
  commented out.
- **The deployed build** (`.github/workflows/web.yml`): GitHub **repository
  variables** of the same names (Settings › Secrets and variables › Actions ›
  Variables), which the Build step passes in as `vars.*`. They are variables,
  not secrets, because they are public: a secret would be masked in the logs
  for nothing.

**A value left out turns its service off** in that build. Google Drive needs
all three of its values (`offered`, `src/lib/web/cloud/services.ts`). A
sign-in that cannot work is not offered on the first screen: tsundoku.lt went
out with no client ids, and its GET STARTED drew three SIGN IN → buttons that
did nothing (the owner's screenshot, 2026-12-17; the button was disabled, so
a press was dropped, but it kept its border, capitals and 44-pixel cell and
read as one that should work). So:

- **A service that is off keeps its row without a button**: its name,
  dimmed, and `NOT OFFERED IN THIS BUILD` under it, in GET STARTED's list and
  in SETTINGS' row of a service not signed in (`CloudStart.svelte`, through
  `only`). The row keeps `data-cloud-service`; it has no
  `data-cloud-sign-in`.
- **With none of the three offered, there is no cloud way**: GET STARTED's
  part one is the folder alone, with no order or numbers to swap, as it was
  before the cloud came, then OR · A LIBRARY YOU SAVED (`offeredServices`,
  which `StartList.svelte` and `CloudStart.svelte` both ask). The
  configuration is a build constant, so the first paint is right.
- **A build with every id draws exactly what it drew before**: the three
  rows, each with SIGN IN →, and the two ways in their device order.

**How they reach the page.** `vite.config.ts` reads them for the web build
only and sets them into the code as one constant, `__CLOUD_CONFIG__`, beside
`__WEB_EDITION__`. `web/adapter.js` passes the same constants to the tab's and
the server worker's own bundles. `src/` never reads an environment variable
for them, so `tests/secrets.spec.ts` has nothing to flag (it fails on a
`*_KEY` read in `src/` that isn't in `SECRET_ENV`), and they are rightly not in
`SECRET_ENV`: SAVE A REPORT has no reason to take out a value the page
already shows. The self-hosted build gets empty strings.

### Registering the apps (the owner's part)

Two redirect addresses, the same for all three services:

- `https://tsundoku.lt/oauth/callback`
- `http://localhost:42160/oauth/callback` (the local web edition)

**Google** (one Google Cloud project):

1. Enable the **Google Drive API** and the **Google Picker API**.
2. Set up the OAuth consent screen with the scope
   `https://www.googleapis.com/auth/drive.file` only. It is a non-sensitive
   scope, so the app can be published without Google's restricted-scope
   review.
3. Create an **OAuth client ID** of type "Web application". Add
   `https://tsundoku.lt` and `http://localhost:42160` as authorised JavaScript
   origins, and the two addresses above as authorised redirect URIs. Its
   client ID is `TSUNDOKU_GOOGLE_CLIENT_ID`. Don't create or use a client
   secret.
4. Create an **API key**, restricted to the Google Picker API and to the
   two origins as HTTP referrers. It is `TSUNDOKU_GOOGLE_PICKER_API_KEY`.
5. The project's **number** (on the project's dashboard, not its ID) is
   `TSUNDOKU_GOOGLE_PROJECT_NUMBER`.

**Dropbox** (the App Console, `https://www.dropbox.com/developers/apps`):

1. **Create app** › Scoped access › **Full Dropbox** (the reader browses
   their whole Dropbox; owner's answer 2 left the App folder out). Name it.
2. **Permissions**: tick `account_info.read`, `files.metadata.read` and
   `files.content.read`, nothing that writes, and **Submit**. A token only
   carries scopes ticked here before the reader signs in.
3. **Settings** › OAuth 2 › **Redirect URIs**: add the two addresses above.
   **Allow public clients (Implicit Grant & PKCE)**: Allow. Leave the app
   secret unused: nothing here takes it.
4. The **App key** is `TSUNDOKU_DROPBOX_APP_KEY`.
5. While the app is in development it signs in its owner and up to 500
   accounts; **Apply for production** before readers at large use it.

**Microsoft** (the Microsoft Entra admin center, App registrations):

1. **New registration**. Supported account types: **accounts in any
   organizational directory and personal Microsoft accounts** (the sign-in
   goes to the `common` endpoint, so both kinds of OneDrive work).
2. Platform: **Single-page application**, with the two addresses above as
   redirect URIs. It must be the SPA platform, not "Web": only an SPA
   redirect lets the page trade the code itself (cross-origin), and it is
   what makes the refresh token last its day.
3. **API permissions** › Microsoft Graph › Delegated: `Files.Read`,
   `User.Read`, `offline_access`. None needs an admin's consent.
4. Don't create a client secret or a certificate.
5. The **Application (client) ID** is `TSUNDOKU_ONEDRIVE_CLIENT_ID`.

## Signing in

`src/lib/web/cloud/oauth.ts` holds the pure part, and `page.ts` holds the
part in the page. A computer opens a **popup**. A phone (the device rule,
`(pointer: coarse) and (hover: none)`), or a reader whose browser blocked the
popup and who chose SIGN IN IN THIS TAB →, goes by **redirect**.

- **Google** gives a browser-only app no refresh token. Its sign-in for
  client-side apps answers with an access token for an hour, in the
  callback's fragment (`response_type=token`). Renewing it means asking again
  with `prompt=none`, which answers at once while the reader is still signed
  in to Google in this browser, and refuses otherwise. With third-party
  cookies gone, that renewal needs a window of its own, so it needs a tap
  ("Departures").
- **Dropbox and Microsoft** use the code flow with PKCE (S256). The code is
  traded for tokens by the page itself (`exchangeCode`), with the verifier
  only this tab held, and no secret. Dropbox's refresh token
  (`token_access_type=offline`) keeps until the reader removes the app, so
  the page and the server worker renew with no window at all. Microsoft's
  refresh token for a single-page app lasts 24 hours from the sign-in.

**The callback address**, `/oauth/callback`, is answered by `web/boot.js`
before anything of the app starts (`answerCallback`,
`src/lib/web/cloud/callback.ts`):

- **A popup** hands the answer to the tab that opened it over a
  `BroadcastChannel` (`tsundoku-oauth`), then closes. A service's window may
  cut `window.opener`, so the channel is used rather than `postMessage` to
  the opener. A window the browser won't let a script close goes on as a
  redirect does, after half a second.
- **A redirect** keeps the answer in `localStorage`
  (`tsundoku.cloud.returned`) and goes back where the reader was. The app
  takes it up when it starts there (`finishReturn`).
- **A callback no sign-in here began** (an old address, a bookmark) goes to
  the library.

What a sign-in under way keeps, until its answer comes, is in `localStorage`
under `tsundoku.cloud.signin.<state>`: the service, popup or redirect, the
PKCE verifier, where to go back to.

## Google Drive

`src/lib/web/cloud/drive.ts`. Under `drive.file` the app sees only files the
reader picked in Google's picker. **A folder picked on its own grants nothing
inside it**, so the Drive-Pick screen says, before the picker opens, to
select a folder's files rather than the folder.

- **The picker** (`openPicker`, `page.ts`) is Google's own script
  (`apis.google.com/js/api.js`, then `gapi.load('picker')`), drawn over the
  tab: a Docs view with folders shown and selectable, several at once, shared
  drives too. It is given the token, the API key and the project number.
- **Each pick adds** (ADD MORE); nothing is replaced, and the same file
  picked twice is one (`addPicks`).
- **Folder names.** The picker gives each file its parent's id. A parent the
  reader also picked is named by that pick. Otherwise Drive is asked
  (`files.get ?fields=name`, the first 50) and, when it won't say, the file
  is a **loose file**. The plain folder's importer groups loose files into
  series by their ComicInfo.xml or their names, as it does a phone's files.
- **The files** under the mount are each picked file at `<folder>/<name>`, or
  `<name>` when loose (`driveFiles`). A name that can't be a path (a slash in
  it) is made safe, and two files of one name in one place are told apart by
  their id (`uniquePaths`).
- **Who signed in** is Drive's `about?fields=user(...)`, which `drive.file`
  may read.
- **Reading**: `files.get ?alt=media` with a `Range` header. **RESCAN** asks
  each picked file as it is now (`?fields=size,modifiedTime,trashed`); one
  that answers 404 or `trashed` is gone ("When things go wrong").

## Dropbox and OneDrive

Both are browsed in tsundoku's look, on one screen
(`src/lib/components/web/BrowseCloud.svelte`, on `/cloud/dropbox` and
`/cloud/onedrive`). What differs between them is only how a folder is listed
and a file read: `Browse` (`stat` and `list`, `src/lib/web/cloud/browse.ts`)
and each service's client. Everything else is shared.

- **The screen** (Browse-Dropbox-Tablet, Browse-OneDrive-Phone): ↑ UP and
  where the reader is; the folder's entries in ruled rows, folders first, a
  check cell each and OPEN → on a folder. A CBR (`.cbr`, `.rar`), a 7z
  (`.cb7`, `.7z`), a tar (`.cbt`) or a PDF is chosen as a CBZ is
  ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A PDF"). A Mihon backup
  (`.tachibk`) shows, dimmed and named (`MIHON BACKUP · NOT READ IN THE
BROWSER YET`), never hidden, with nothing to tick. Other files
  (a `.txt`, a cover JPEG) are not listed at all. Inside a chosen folder every
  row reads `IN A CHOSEN FOLDER · READ WITH IT`, ticked and locked. The foot
  says what is chosen (`1 FOLDER · 1 FILE · 120 MB`, then their names) and
  carries READ IT → or READ THEM →.
- **A chosen folder is listed whole at once**, so its row can say what it
  holds (`FOLDER · 24 FOLDERS INSIDE · 31 GB`) and the foot its total. READ
  waits until every chosen folder is listed. Choosing a folder takes in
  anything chosen inside it.
- **The choice is kept in this browser** as it changes (`keepChoice`,
  `page.ts`, into the service's IndexedDB record as `folders` and `chosen`),
  so a later visit shows it again.
- **What a choice becomes** under `/cloud/<service>` (`relistBrowsed`): a
  chosen folder's files under **the folder's name as it was chosen**, at
  their own paths inside it (`Manga/Series A/v01.cbz`), so a folder renamed
  in the service later keeps its series where they were; a file chosen on
  its own at the top, loose. Everything is asked for by the service's id,
  which survives a rename or a move.
- **RESCAN** lists each chosen folder whole again, so a volume added in the
  service comes in by itself. A file chosen on its own is asked for by id.
  A file that went is **gone** (Err-Gone). A chosen folder that isn't there
  any more is **missing**: its files stay listed as they were, so its
  chapters stay, and the sidebar row says `○ /Comics/Manga NOT FOUND` (the
  folder's ISN'T WHERE IT WAS).

**Dropbox** (`src/lib/web/cloud/dropbox.ts`, HTTP API v2):

- **Listing**: `files/list_folder` on api.dropboxapi.com with the folder's id
  (the empty path is the top), `recursive` for a chosen folder, followed by
  `files/list_folder/continue` while `has_more`. A deep listing names the
  folder itself among its entries; it is dropped. An item by id is
  `files/get_metadata`; a missing one answers 409 with `path/not_found`,
  which `call` (`http.ts`) reads as gone.
- **Reading**: `files/download` on content.dropboxapi.com, a POST with the
  argument (`{"path":"id:…"}`) in the `Dropbox-API-Arg` header and a `Range`
  header; content-download endpoints honour ranges. The header must be
  HTTP-header-safe, so every character from 0x7F up is a `\uXXXX` escape
  (`headerJson`); ids are ASCII, but a path would not be.
- **Who signed in**: `users/get_current_account`, a POST with no body and no
  content type, as an RPC without arguments must be. The email, else the
  display name.
- **CORS**: every call sends `Authorization`, so the browser asks first
  (a preflight). Dropbox answers it; the "simple request" workaround in its
  documentation (the token in the URL) is not used, so the token never sits
  in an address.

**OneDrive** (`src/lib/web/cloud/onedrive.ts`, Microsoft Graph v1.0 under
`/me/drive`):

- **Listing**: `/me/drive/root/children` for the top and
  `/me/drive/items/{id}/children` for a folder, with `$select` and `$top`,
  following `@odata.nextLink`. Graph lists one folder at a time, so a chosen
  folder is walked a level at a time. Where an item is comes from its
  parent's `parentReference.path` (`/drive/root:/Books`, decoded). An item by
  id is `/me/drive/items/{id}`; a missing one answers 404.
- **Reading never goes through `/content`**: it answers with a redirect,
  which a browser refuses after a preflight. Instead the item's
  `@microsoft.graph.downloadUrl` is asked for (`?$select=id,@microsoft.graph.downloadUrl`),
  an address that carries its own permission: it is read **with no token**
  and no preflight, with a `Range` header. It works for about an hour, so
  each is trusted for half an hour and asked for again after that, or at
  once when it answers 401, 403 or 404.
- **Who signed in**: `/me`, its `mail`, else `userPrincipalName`, else
  `displayName`.
- **Signing in** is the `common` authority's code flow with PKCE, the scopes
  `Files.Read User.Read offline_access`, and the code traded by the page.
  Its refresh token lasts 24 hours from the sign-in; within it the page and
  the worker renew with no window, after it the reader is asked on the next
  ▶ (`○ SIGN IN AGAIN`), as with Google.

## The mount

`web/cloud-mount.js`. Each service is a read-only folder of the web
edition's `node:fs` at `/cloud/<service>` (`/cloud/drive`, `/cloud/dropbox`,
`/cloud/onedrive`), beside the picked folder's `/folders`. It shares the
folder's read-only fs (`mountFs`, `web/mount.js`), and `web/fs.js` sends a
call for a path under either root to that mount.

- **The tree** is the list of files the page or a RESCAN made: `{ id, path,
size, mtime }` (`CloudFile`, `src/lib/web/cloud/files.ts`). Listing calls
  answer from it at once.
- **The bytes** come from this browser's own copy when the file is kept here
  (opened once, or copied in), from OPFS at
  `tsundoku-cloud/<service>/<file id>`. Otherwise they come from the service,
  one `Range` at a time, so a scan reads a CBZ's directory and ComicInfo.xml,
  not the whole file.
- **A CBR, a 7z or a tar is downloaded whole by a scan**, once: the decoder
  reads it through in 4 MB ranges, and its pages are unpacked into the comic
  cache ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A CBR"), where the covers
  drawn after the scan read them. The cache keeps at most half the room the
  browser's share leaves past the library's reserve, and 4 GB at most, so
  only an archive it has let go by then is downloaded again for its cover,
  or when it is opened. Measured with twelve 100 MB 7z (1.2 GB) on a
  stand-in Dropbox: 26 requests an archive at the scan, and one more after
  it (the cover's 1 KB look at the format). With the fixed 1 GB the cache had
  before, the covers downloaded each archive a second time: 52 an archive.
- **A PDF with a page to draw is read by range too**: pdf.js asks for what
  the page needs (its cross-references, the page and its picture, in 64 KB
  pieces, those side by side in one request), where it was handed the whole
  file before, one `Range` from its first byte to its last
  ([`IMPORT-FORMATS.md`](IMPORT-FORMATS.md), "A PDF"). How many requests a
  page costs from a cloud folder is not measured.
- **A service that can't be read now** (signed out, the sign-in ran out, not
  answering) is not an empty folder: its reads throw, saying why, the way
  `node:fs` would. A sign-in that ran out or was refused is `EACCES`, a file
  gone is `ENOENT`, and the service not answering is `EIO`.

## Between the page and the server worker

The page and the server worker talk as the folder's do: the page sends a
word through `web/boot.js` (`window.__tsundokuCloud`) to the leading tab's
worker, and the worker answers `tsundoku-cloud-done` (`web/cloud-worker.js`).

- **The worker fetches with the browser's own `fetch`**, captured before
  `web/worker.js` replaces `globalThis.fetch` with the site fetcher. A
  service's API is not a site the fetcher should touch.
- **The token** is read from IndexedDB each time it is needed, so a renewal
  in the page is seen by the worker, and the other way round.
- **The words**: `find` (the services this browser keeps, mounted when a tab
  takes the lead), `give` (a service's files, its folder from now on),
  `relist` (RESCAN's listing), `keep` and `keeping` (a chapter downloaded
  whole and its progress), `copy`, `undo-copy` and `drop-kept` (COPY IN and
  its undo), and `forget` (REMOVE). The file id travels as `file`, never
  `id`: `id` is the relay's own, matching each answer to its word.
- **The library** reaches the worker through `globalThis.__tsundokuCloud`
  (`cloudBridge`, `src/lib/server/import/cloud.ts`), absent on the
  self-hosted app.

## What the browser keeps

IndexedDB `tsundoku-cloud`, store `services`, one record per service
(`src/lib/web/cloud/kept.ts`): who signed in, the token, the way it is kept,
Drive's picks and folder names (or Dropbox's and OneDrive's chosen folders),
and the files as last listed. Both the page and the server worker read it,
so a tab that takes the lead finds every service by itself.

**The sign-in lives here and nowhere else.** It is not in the library's
SQLite (a saved report or a backup reads that) and never on any server.

The files kept here are in OPFS under `tsundoku-cloud/<service>/`.

## What the library keeps

`cloud_source` (migration 88), one row per service: who signed in, the way
it is kept, a summary of what was picked (for SETTINGS), when it was added
and last read, the files and bytes read, the files NOT READ and why, the
files a RESCAN found gone, and chosen folders not found. The series count
is counted when the row is read, as the viewer may see it. NOT READ and
the gone files follow reveal, as the folder's do: a path carries a series'
title (`cloudRecord`).

Answered by `/api/cloud` (`GET`, with `?entry=<id>` for a chapter's file:
which service, its id, whether it is kept here, whether the service can be
read now) and changed by `POST` (`choose`, `way`, `remove`, `gone-out`).

## The scan

`startCloudScan`, `src/lib/server/import/cloud.ts`, reached by the
library's own `?/scan` with a `cloud` field naming the service. With no
picked folder, the library's own RESCAN reads every service it has.

1. **Each service is checked first.** If it can't be read now (signed out,
   the sign-in ran out), the scan refuses, saying SIGN IN AGAIN. A scan of
   it would see no files, and a source that marks what is missing would mark
   every chapter gone.
2. **Each service is listed again** (Drive: each picked file as it is now).
   A file gone is found here.
3. **One scan runs** the plain folder's importers (`pickedSources`,
   `src/lib/server/import/folder.ts`) on each service's mount, labelled with
   the service's name. Keys are the folder's: an EPUB is
   `epub:cloud/drive/…`, a plain folder's series `folder:cloud:drive/…`.
4. **Just before the scan is marked finished**, each service's row records
   what was read, NOT READ, and the gone files (kept until TAKE THE N OUT).

The screens ask `/api/cloud` again until the scan's record lands: while a
service's first scan runs (READING…), and after a RESCAN starts, for ten
minutes at most (`settling`, `state.svelte.ts`).

## The screens

All drawn by the web edition only.

- **GET STARTED** (`CloudStart.svelte` in `StartList.svelte`): YOUR FILES
  holds two ways, and either one ticks the step (note n1). On a phone or
  tablet the cloud comes first; on a computer the folder does. The order and
  the numbers are swapped by the device rule in CSS, so the first paint is
  right. Each service's row says what it lets tsundoku see, and SIGN IN →
  opens the sheet. A service the build does not offer has no SIGN IN →, and
  a build that offers none draws no cloud way: the folder alone
  ("Configuration").
- **The sign-in sheet** (`CloudLayer.svelte`; SignIn-Tablet, SignIn-Phone)
  says what the service will see, that tsundoku only reads, that the sign-in
  stays in this browser, and that nothing goes through tsundoku.lt, before
  the service's window opens. CONTINUE TO GOOGLE → opens it.
- **Waiting** (Wait-Tablet): the tab behind the popup shows `○ WAITING FOR
GOOGLE’S WINDOW` with SHOW IT AGAIN and CANCEL.
- **`/cloud/[service]`** (Drive-Pick, Drive-Back): signed in, what to do in
  the picker (`CBZ · CBR · 7Z · CBT · PDF · IMAGE FOLDERS AS ZIP · EPUB`, and what is only
  listed), then what came back by folder, loose files counted by format
  (`2 CBZ · 1 7Z · 0 EPUB · 64 MB`: CBZ and EPUB always, the rest when picked),
  folders picked without their files flagged with SELECT ITS FILES →, the files not read named, and HOW TO
  KEEP THEM (COPY IN only when it fits). Its foot is ADD MORE and READ THE N
  FILES →, pinned at the window's foot, or on a failed save's band when one is
  up, with the band's room under the frame so the last row scrolls clear of it
  (doc/WAITING.md, "The stack covers nothing").
- **The sidebar** (`CloudRow.svelte`): each service the library reads, under
  the folder's row: its series, when it was read and RESCAN, or what stops
  it (`○ 3 FILES GONE · SHOW`, `○ SIGN IN AGAIN · ASKED ON THE NEXT ▶`).
- **The scan's end** (`CloudScanEnd.svelte`, Done-Landscape):
  `✓ 38 SERIES · 2 FILES NOT READ`, `FROM GOOGLE DRIVE · READ FROM THE CLOUD
· 4.2 GB`, SHOW THE 2 →.
- **The ▶ of a chapter not kept here** (Later-Open) is held: the whole file
  is downloaded and kept, with its progress over the reader
  (`14 OF 38 MB · THE CHAPTER OPENS ONCE IT’S HERE`, the part in the total's
  unit as every pair is), and then the reader opens it. A whole load of the
  reader (a bookmark) is held the same way, over the reader.
- **SIGN IN AGAIN** (Later-SignIn): when the sign-in ran out and can't be
  renewed quietly, the ▶ asks, and SIGN IN AGAIN AND READ → signs in (for
  the account signed in before) and opens the chapter. A library that only
  browses never sees it, and a chapter kept here never asks.
- **SETTINGS › 05 — LIBRARY** (Settings-Desktop): each service signed in has
  three rows. The service's row has the account, how long the sign-in lasts,
  SIGN OUT and REMOVE. PICKED has what was picked and ADD MORE. KEPT has how
  it is kept, RESCAN and CHANGE. A service not signed in has GET STARTED's
  row. One NOT READ row covers every service. **On THIS PHONE** every
  service's row is dimmed, with no SIGN IN, and says `NOT YET ON THIS PHONE ·
NO SERVICE KNOWS THE APP’S OWN ADDRESS, SO A SIGN-IN HAS NOWHERE TO COME
BACK TO` (`CloudStart.svelte`): the app's origin (`local.tsundoku.invalid`)
  is registered with no service. No service can be signed in there already: a
  sign-in is kept in the browser that made it, and a library file opened on
  the phone carries none (`cloud_source` stays as it was,
  `src/lib/library-file/putback.ts`). GET STARTED draws no cloud way there.
- **REMOVE** (`RemoveCloudSheet.svelte`, Settings-Remove-Desktop): keep its
  series (the default) or take them out, remembered by series key, as the
  folder's REMOVE does (`takeOutUnder`, `picked.ts`). Either way the sign-in
  is forgotten in this browser and what was kept here is deleted. **SIGN
  OUT** alone keeps the picks and anything kept: those chapters still open,
  and RESCAN asks to sign in.
- **The bands on a narrow window**: the popup band's two actions (SIGN IN
  IN THIS TAB → and TRY AGAIN) stack under 600px, so the band's text keeps
  a line beside them instead of being squeezed to nothing.

## When things go wrong

- **Refused** in the service's window: `○ GOOGLE DRIVE WASN’T ALLOWED ·
NOTHING WAS READ`, with TRY AGAIN.
- **The popup blocked**: `○ THE BROWSER BLOCKED GOOGLE’S WINDOW`, with SIGN
  IN IN THIS TAB → (the redirect) beside TRY AGAIN.
- **Cancelled** (CANCEL in the waiting band): the band leaves, and the row
  says `SIGN-IN CANCELLED · NOTHING KEPT` until the next press. Not an
  error.
- **Files gone** (Err-Gone): found at RESCAN and listed with where they were
  (`GoneSheet.svelte`), PICK IT AGAIN → going back to the picker. Their
  chapters stay in the library until TAKE THE N OUT. They are never deleted
  silently. TAKE THE N OUT (`takeOutGone`) takes out only what the sheet
  showed: with reveal off, a hidden series' gone files are neither taken out
  nor cleared from the list, which still names them with reveal on. A series
  it leaves with no chapter goes, remembered by its key first, as REMOVE's
  take-out does, so picking the same files again brings back its rating,
  favourite, shelves and the reading of each chapter that comes back.
- **The service not answering**: chapters kept here still open; the ▶ of
  one that isn't kept says `○ GOOGLE DRIVE ISN’T ANSWERING`.
- **Offline**: chapters kept here open; the band says the rest need a
  connection.
- **The share full** during COPY IN: the folder's band, with UNDO ALL and
  READ THE N FROM THE CLOUD.
- **Not read**: named, with why, as the folder's are (an archive or a PDF
  that is broken, locked with a password or too large to open).

## Departures from the handoff

Each is where the services or the app differ from the mock, decided in
building it:

- **Service marks are left out; the names are set in text.** Note n1 allows
  each service's mark only as its brand kit allows. Those terms were not
  verified for this card, so no mark is drawn. Adding one is its own change,
  after reading each kit.
- **Drive-Back says `2 FILES SELECTED`, not `13 OF 13 FILES SELECTED`.**
  Under `drive.file` the app can't count a folder's files that weren't
  picked, so the "of" can't be known.
- **A file whose folder Drive won't name is a loose file** (see "Google
  Drive"), where the mock always shows a folder.
- **The popup closing is not seen as a cancel.** A service's window may cut
  `window.opener` and isolate itself, after which `popup.closed` reads true
  at once. So a closed popup leaves the waiting band up until CANCEL.
- **Google's renewal needs a tap.** Note n5 says Google renews hourly
  without the reader seeing it. A browser-only app gets no refresh token
  from Google, and a `prompt=none` sign-in in a hidden frame needs
  third-party cookies, which browsers have stopped sending. So a sign-in
  past its hour asks on the next ▶ (SIGN IN AGAIN AND READ →) or the next
  pick, and Google answers that window at once, with nothing to type, while
  the reader is signed in to Google in this browser.
- **A scan longer than an hour** may meet Google's token running out
  partway: the worker can't renew Google's token with no window, so the
  reads after that fail as a sign-in that ran out. Signing in again and
  RESCAN reads the rest. No test covers a scan that long.
- **The download comes before the reader, as a sheet**, not inside the
  reader with the first page showing (Later-Open). The page reader reads a
  CBZ's directory at its end, so the first page can't show before the file
  is whole.
- **The tile's `↓` marker** for a chapter kept here is not drawn yet.
- **Choice-Phone** (the keep choice as its own screen on a phone) is folded
  into the same `/cloud/[service]` screen as the computer's.
- **GET STARTED's step title stays "Open a folder"**, which the folder card
  set; the cloud is the first section under it on a phone.
- **The scan's end shows the service read last** when the library reads
  both a folder and a service: the folder's end wins.
- **A folder's row says what it holds only once it is chosen.** The mock
  draws every folder with its size (`FOLDER · 24 FOLDERS INSIDE · 31 GB`).
  Neither Dropbox nor OneDrive's listing carries a folder's size, and
  counting one means listing all of it, so a folder not chosen reads
  `FOLDER`, and choosing it lists it whole (`FOLDER · LISTING…` meanwhile).
  A folder with no folders inside says its files instead
  (`FOLDER · 40 FILES · 0.3 GB`), where the mock says `40 EPUB`.
- **Rows inside a chosen folder are drawn ticked and locked**, reading
  `IN A CHOSEN FOLDER · READ WITH IT`. The mock doesn't draw that case; the
  alternative, letting a file be chosen twice, would mean two paths for one
  file.
- **The foot counts files chosen on their own beside folders**
  (`1 FOLDER · 1 FILE · 120 MB`); the mock shows folders only.
- **On a phone the browse screen keeps GET STARTED's ← and SIGN OUT in its
  bar**, where Browse-OneDrive-Phone draws `← BACK` and the service alone:
  the bar is the same screen's at every width.

## What is not here yet

- **Shared items**: OneDrive's "Shared with you" and a Dropbox team space
  are not listed; the browse screen starts at the reader's own top.
- **A Dropbox shared with the reader through a team space** (a
  `Dropbox-API-Path-Root` other than home) is not listed: the browse screen
  starts at the reader's own top.
- **The self-hosted app** (owner's answer 5).

## Testing

- `tests/web/cloud-oauth.spec.ts`: each service's authorize address, the
  callback's answer, the code traded with the verifier and no secret,
  renewal where each service allows it, and which services a build offers
  (`offeredServices`: none with no id, one with one, Drive only with all
  three of its values, all three with every id). That pure function is what
  decides GET STARTED's cloud way, so a web build without `CLOUD_TEST_ENV`
  is not built for an e2e of the no-id case: the build every web spec uses
  offers all three, and `web/tests/cloud.e2e.ts` holds that case's three rows
  and their sign-ins.
- `tests/web/cloud-drive.spec.ts`: the picker's answer as picks, ADD MORE,
  folder names and loose files, Drive-Back's summary, the four failures,
  ranged reads, RESCAN's gone files, and a 401 renewed once.
- `tests/web/cloud-mount.spec.ts`: the mount over a fake reader, kept copies
  first, a withheld service, and each failure as `node:fs` says it.
- `tests/web/cloud-view.spec.ts`: every line the screens draw, the default
  way, and the callback address's three cases.
- `tests/web/cloud-page.spec.ts`: the page's side, over stand-ins for the
  popup, the real BroadcastChannel, `localStorage`, the relay and
  `/api/cloud`: a popup sign-in and its refusal, a blocked popup, a second
  sign-in letting the first go, the redirect there and back, the picker
  built with the build's values, folder names asked of Drive, and every
  word to the worker (the file's id as `file`, never `id`).
- `tests/web/cloud-kept.spec.ts`: the record in IndexedDB (a stand-in
  store), and the screens' shared answer: RESCAN asked again until a
  service is read after it or ten minutes pass, and what keeps the screens
  polling.
- `tests/web/cloud-dropbox.spec.ts`: Dropbox's listing followed past a
  page, an item by id, ranged reads with a header-safe argument, the
  account; the browse screen's order and counts; what a choice becomes, and
  RESCAN bringing in a new volume, naming a file gone, and keeping a missing
  folder's files.
- `tests/web/cloud-onedrive.spec.ts`: Graph's listing past a page and
  walked a level at a time, where an item is from its parent's path, the
  account, reads from the download address with no token, the address asked
  for again once it stops working, and a choice made into files.
- `tests/cloud-import-db.spec.ts`: the record, reveal, TAKE THE N OUT (with
  reveal off and on, and a series it empties remembered), REMOVE, a scan that refuses before it starts, and one that starts and
  records the gone files beside those already listed.
- `tests/migrations-db.spec.ts`: migration 88.
- `web/tests/cloud.e2e.ts`, in Chromium and Firefox: sign in, pick, read,
  a chapter downloaded once and drawn; refused; the popup blocked and SIGN
  IN IN THIS TAB; the scan's end, SETTINGS, SIGN OUT and REMOVE; RESCAN
  finding a file gone; a sign-in that ran out; the Drive foot on a real
  failed save's band, on Drive-Pick's short page and pinned over Drive-Back,
  clear of it at the end, its buttons pressed through it, and back on the
  window's foot after PUT BACK. A save fails here only in the tab's own
  server, which the page reaches through its service worker, out of
  `page.route`'s reach, so the suite's build carries a switch that makes that
  server refuse saves (doc/TESTING.md, "The web edition", "A failed save"):
  the case imports a backup, FAVs a series with the switch armed, and carries
  the band to Drive-Pick by clicks, through SETTINGS' sign-in.
  `web/tests/cloud-dropbox.e2e.ts`,
  in both browsers: sign in with PKCE (the code traded with the verifier,
  no secret), browse past a page, choose a folder and a file, the choice
  kept across a reload, read by id and range, a chapter downloaded and drawn;
  RESCAN with a new volume and a file gone; a chosen folder gone. The browse
  screen's frame is measured against Browse-Dropbox-Tablet.
  `web/tests/cloud-onedrive.e2e.ts`, on a phone's width: the popup blocked
  and the sign-in made by redirect, the code traded with the verifier,
  browsing past a page, a folder chosen, the bytes read from the download
  address with no token, a chapter drawn; the phone's frame measured against
  Browse-OneDrive-Phone, with nothing scrolling sideways. **Nothing
  reaches Google, Dropbox or Microsoft**: the test build carries made-up
  values (`CLOUD_TEST_ENV`, `playwright.web.config.ts`), and the context
  answers Google's sign-in, its picker script, Drive v3, Dropbox's sign-in,
  token endpoint and API v2, and Microsoft's sign-in, token endpoint, Graph
  and download addresses itself. Playwright's `context.route` reaches the
  server worker's own requests in both browsers. The Drive screens' frame is
  asserted by measurement (the 72px bar, 60px rows and foot buttons, the
  64px choice rows with their 56px check cell and 22px box), so a later tidy
  that changes them fails here.
