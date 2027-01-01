# The web edition

The web edition is tsundoku running in a browser tab, with nothing installed:
the same app, built a second way, whose server runs in the reader's own
browser instead of on a computer, at tsundoku.lt once it is deployed. This
document records how its screens get their data (decided on 2026-11-25 with a
working proof), how the build is made and tested, and what is still open. It
grows as the edition does.

The self-hosted app is unchanged by any of it: the web edition is a second
build of this repository (`yarn run build:web`), and nothing it adds reaches
`yarn run build`. The same build is planned to run inside the Android app, with
a native engine in CheerpJ's place ([`ANDROID-EDITION.md`](ANDROID-EDITION.md)).

## The decision: the server runs in the tab

**SvelteKit's own server, with every route's `load` and form action as they
are, runs in a dedicated Worker of the page.** A service worker hands it the
page's requests; it answers them exactly as the Node server would. SQLite runs
in that worker too, in its WebAssembly build, on the browser's private file
storage (OPFS). The screens do not know which server answers them.

The other way was a data interface per screen: every `+page.server.ts` load
and action rewritten as calls with two implementations, the server's and the
browser's. It was set aside:

- **It is a rewrite, and a lasting double.** There are 29 page loaders and
  their actions plus about 70 `+server.ts` endpoints. The library's loader is
  753 lines with some 25 actions; the series page's is 1,448. Each would be
  split in two, and every change after it made twice, or the editions drift.
- **It would need everything the chosen way needs anyway.** The browser half
  of each interface still calls `src/lib/server/` (the queries, the rules,
  `db.ts`), so it still needs SQLite in the browser and the same stand-ins for
  Node. The interface adds the rewrite on top and removes nothing.
- **The chosen way was cheap to prove.** One session took the library screen
  from nothing to rendering, writing and persisting in Chromium and Firefox,
  below. A rough estimate for the interface on the same screen was a few days,
  and a week or more for the series page alone.

What it costs instead: the server's code has to load in a browser. That is
what the stand-ins below are for, and each Node-only capability (files,
processes, native image code) is a stand-in to write when a feature needs it.

## How a request travels

```
any tab (SvelteKit's client, unchanged)
  │  fetch /__data.json, ?/action, /api/..., <img src=/api/...>
  ▼
the app's service worker (src/service-worker.ts, built with __WEB_EDITION__)
  │  static files (/_app/, static/, boot.js, server/) → its cache, else the network
  │  a navigation → the app's shell (index.html)
  │  a kept chapter or episode → its cache, as in the self-hosted app
  │  everything else → the leading tab ($lib/web/relay)
  ▼
the leading tab (web/boot.js) → its server worker
  ▼
server worker (web/worker.js): SvelteKit's Server, the app's hooks and routes
  └─ SQLite (WebAssembly) on OPFS, through web/sqlite.js
```

The server cannot live in the service worker itself: SQLite's OPFS mode needs
a dedicated worker's synchronous file handles, which a service worker has not
got. So a tab owns the server worker, and the service worker reaches it
through that tab.

**An answer comes back streamed.** The server worker sends a response's head
as soon as SvelteKit has it, then its body piece by piece, then an end
(`tsundoku-response` with `stream`, `tsundoku-chunk`, `tsundoku-end`); the tab
passes each piece on, and the service worker answers the page with a stream
at the head (`src/lib/web/relay.ts`). It matters because SvelteKit streams a
load's promises: a source's series preview draws ASKING THE SOURCE… at once
and fills in when the source answers, a search draws each source's results as
they come. Until 2026-11-26 the worker read every body whole first, so those
pages waited for their slowest part with nothing on screen (c1121). A body cut
off part-way by the server ends in an error, and so does one whose tab is
lost part-way, rather than hanging; the timing log ("Measuring") keeps both a
streamed answer's head and its end. Nothing on the way waits for the page to
read a piece, so a route that streams a kept file (an episode, a clip's copy)
answers an open range a slice at a time ([`ANIME.md`](ANIME.md), "How a video
travels").

**Kept awake while it answers.** A browser ends a service worker that has had
no event for a while, and the `fetch` event's `respondWith` counts only until
the head. Firefox ends it `dom.serviceWorkers.idle_timeout` after its last
event (30 s by default), and an answer whose body was still waiting on a slow
source (a stuck novel plugin, an engine call) was ended there mid-body: the
page got a clean end with the rest missing, and no error. Measured in
Firefox with that limit at 5 s and at 15 s: the head came at once, the worker
was started again at the limit, and the body stopped. Since c1323 the leading
tab (`web/boot.js`) posts `tsundoku-awake` to the service worker every 10 s
while any answer it relays is open, and the worker holds that message's
event (and each `fetch` that comes while one is open) with `waitUntil` until
the relay has none open (`busy()`, `quiet()` in `src/lib/web/relay.ts`). A
message from a page is an event, so the idle count starts again each time.
`web/tests/long-answer.e2e.ts` holds a source's list 60 s in Chromium and
Firefox, and 45 s in Firefox with both limits at 15 s, and both Firefox
cases lose the list without the keep-awake. If the worker is ended anyway
(the tab gone quiet, a browser that caps a worker's life), the page still
sees a clean end: the worker that would say otherwise is the one ended. A
request the router makes for a link did not end this way in Firefox, even at
5 s; only the page's own `fetch()` did. A live screen's `EventSource` stream
through the worker is kept up too (Firefox 155 and Chromium 153, 2026-12-31,
the server's end raised to 90 s for the run): at the default limits one stream
lived 80 s in both, and in Firefox without the `awake` too, the `fetch`
event's own hold being enough that long; with both Firefox limits at 15 s it
lived 80 s with the `awake`, and without it the worker was ended under it at
36 s and 61 s, the `EventSource` opening a new stream each time. A stream the page stops reading,
a screen closed or one the worker was ended under, is not told to the server:
the service worker lets go of its own port alone, and nothing carries the
cancel on to the leader or the server worker, so that answer stays open, and
the leader's `awake` with it, until the server ends it
([`DOWNLOADS.md`](DOWNLOADS.md), "In a tab").

### Pages before pictures

The server worker answers many requests at once, but they share one thread
(an icon or a cover is fetched through the fetcher, then decoded and redrawn
in the worker, `web/sharp.js`), one fetcher and one network. A screen asks for
its pictures all together, and before c1149 they all started together: on
2026-11-26 BROWSE › EXTENSIONS › AVAILABLE asked for about 150 extension icons
at once, they finished together after about 27 s, and the list's own
`__data.json` waited 15–25 s behind them. So the worker starts requests in two
lanes (`web/request-lanes.js`):

- **The page lane**: everything that is not a picture, a page's data, a form
  action, an API call made with `fetch()`, a video's slice. It starts at once
  and never waits.
- **The picture lane**: a request the page made for a picture (the browser's
  `destination` is `image`, which an `<img>` and a CSS background both are;
  the service worker passes it on, `src/lib/web/relay.ts`). For a request that
  came without one (a service worker from an older build), the routes that
  only serve pictures, by path: icons, covers, page thumbnails, engine images.
  A write (anything but GET or HEAD) is never a picture.
- **At most four pictures run at once**, first come, first served; the rest
  wait in the worker. **While a page waits for its answer, only one does.** A
  page counts until its answer's head is out, not until its streamed body
  ends, so a search streaming its sources' results for half a minute does not
  hold pictures to one all that time.
- **Pictures are never stopped**: the lane always keeps one slot, so a stream
  of page requests slows them and nothing more. A picture already running is
  never paused; the lower limit holds back only the next.
- **What it does not do.** A picture the page no longer wants (its row
  scrolled away, the screen left) still runs once its turn comes: the page's
  cancelling does not reach the worker. Since part 1 of c1149 a row asks for
  its icon only near the screen (doc/BROWSE.md), so the queue is a screen's
  worth, not a repository's. Nor does it order the engine: calls into Java
  have their own queue, which puts a page's call before covers the same way
  ("The engine", `web/engine-queue.js`).

The timing log ("Measuring") gives a picture that waited its `waited`, in ms.
`tests/web/request-lanes.spec.ts` holds the policy, and
`web/tests/pictures-wait.e2e.ts` shows it in Chromium with the real fetcher:
forty icons held unanswered, four reach the site, and REPOSITORIES opens
meanwhile.

### One service worker

The web edition's service worker is the app's own, `src/service-worker.ts`,
built a second way. Where the self-hosted app's worker fetches from the
server, the web edition's asks the leading tab instead (`server()` in that
file), and every request the server answers is answered there, since nothing
on the network could. Everything else is the same worker: the app shell kept
for offline use, chapters and episodes kept on the device, the reader's
network-first rules. Two differences, both because the server is in the tab:

- **Install does not wait for the app's files.** The tab cannot start until
  the worker controls it, so keeping 13 MB first would hold every first
  visit. The tab asks for the copy once it runs (`tsundoku-precache`, at every
  start), and the worker keeps the client, the shell, `boot.js` and the
  server's files (listed by the build in `server/files.json`): only those this
  build's cache lacks, a hundred at a time, since a build's files never change
  and Chromium fails a tab's own requests in a burst of every one.
- **No copy of each screen.** The self-hosted worker keeps the last answer of
  each screen for when the server cannot be reached; the in-tab server always
  can, so it keeps none.

**No keepalive to the app's own address.** Firefox does not send a
`keepalive` request through a service worker: it goes to the network, where
a static host answers it with the app's page, `200`. The app sends its
reading events, a device's check-in and a few choices with `keepalive: true`,
so in Firefox each was lost while looking saved (c1123, 2026-11-26). `boot.js`
wraps the page's `fetch` before the app runs (`web/keepalive.js`) and drops
the flag from any request to the app's own origin; it bought nothing here,
since the server it would keep a request alive for is the same tab.

**No `no-store` on a write to the app's own address either.** Firefox refuses a
`cache: 'no-store'` request while it is offline, before the service worker is
asked (`NetworkError`), and SvelteKit posts every form that way. So with the
network off no edit, rating or shelf change saved in Firefox, though the server
is in the tab. The same wrapper sends such a write to the app's own origin
with the browser's default cache mode: a POST is never taken from the HTTP
cache. A read keeps its `no-store`, but for the few the tab's server answers
that a screen asks with it (`OWN_READS`, matched on the path alone): SAVE
THIS LIBRARY's progress (`/api/library-file/<id>`), asked twice a second while
a save runs, offline too; and SETTINGS' TV code (`/settings/tv`) and UPDATE's
loop (`/api/updates`), which no tab or THIS PHONE asks today. Those go with
the default as well, GET or HEAD, and the service worker answers them, with no
HTTP cache in front. Every other read keeps it, and nothing under `/_app/` is
ever listed: some reads go to the host and not to the tab's server
(`/_app/version.json`, which the service worker leaves to the network), and
the HTTP cache would answer those with an old build's version. The rest of
the tab's `no-store` reads ask a source (DOWNLOADS' and MOVE's searches and
their comparison, a site's check, the engine's WebView) or a panel a tab never
draws (WI-FI's), so they have nothing to say offline. Another site's request
keeps its mode. `web/tests/series-edit.e2e.ts` edits and
saves offline in both browsers; it lifts its own route first, because while a
context routes, Firefox sends the page's own requests past the service worker.
`web/tests/web-edition.e2e.ts` asks the listed reads offline, with no route,
and the version too, which is still not reached.

**Reading is kept until the server has it.** The tab that leads is the
server, so closing or reloading it right after a chapter's last page took the
FINISH on its way with it. In the web edition every reading event is kept in
the browser's storage before it is sent and let go only once the server's own
JSON answers it; the reader's close is kept, not beaconed, and the next start
sends what is left (`postReading`, `closeReading` and `flushPending` in
`src/lib/cache/pending.ts`; `tests/pending-queue.spec.ts`). The player keeps its
last second the same way. A beacon would not do in Firefox: from a page that lives
on it goes through the service worker, but from one being closed or reloaded it
goes to the static host, and so does a plain `fetch` (measured in Firefox 155;
Chromium sends all of them through).

### One tab leads

`opfs-sahpool` lets one connection hold the database, so one tab runs the
server and the others use it. In `web/boot.js`:

1. Every tab asks for the `tsundoku-server` Web Lock, first without queueing
   (`ifAvailable`). The tab that gets it starts the server worker, tells the
   service worker it leads (`tsundoku-leader`), and holds the lock for as long
   as it is open. It starts the app once its server is ready, so a server
   that cannot start is shown.
2. A tab that does not get it starts the app at once (its requests wait in
   the service worker until a leader is ready) and queues for the lock.
3. When the leader closes, the browser gives the lock to the first tab in
   line, which starts its own server on the same database and says so. The
   SQLite stand-in tries opening the pool again for up to 10 s, because the
   closed tab's worker can still hold its files for a moment.
4. The service worker sends every request to the leader it was last told of.
   It can be stopped and started again at any time, which forgets the leader:
   it then asks every window (`tsundoku-who-leads`) and the leader answers.
   A request with no leader waits up to a minute (a first visit climbs every
   migration), then is answered 503.
5. A request sent to a leader that closes before answering is answered when
   the next leader says it is ready, or sooner when another request finds the
   leader's window gone first: it is lost with that server, and is never sent
   twice, since it may have been a write. A form action is answered as a
   refusal the screen shows ("Taking over", below); anything else, 503.

### A new build

A deploy replaces the host's files and brings a new service worker, which
takes over at once: it must, since a first visit cannot start until a worker
controls it. But the leading tab's server keeps running the build that tab
loaded, and loads its route chunks lazily. Until c1138 (2026-11-26) the new
worker deleted the old build's files as it took over, so the old server's
next new screen asked for a chunk gone from the cache and from the host, and
the tab failed with a 500 until it was reopened. A tab opened meanwhile also
ran the new client against the old server. Now (`src/lib/web/builds.ts`,
`src/lib/web/move.ts`, `src/service-worker.ts`):

- **Every tab says which build it runs** (`tsundoku-build`, from `boot.js` at
  its start, and again when the worker asks with `tsundoku-which-build`); the
  leader's `tsundoku-leader` carries its build too. `boot.js` also writes it
  on `<html data-web-build>`.
- **A build's files stay while any open tab runs it.** The web edition's
  `activate` deletes nothing; a build's `tsundoku-shell-<build>` goes once
  every open tab has said its build and none runs that one. A tab too old to
  say keeps every build until it closes, and is asked once only.
- **One build at a time.** While the leader runs an older build, the worker
  serves that build's fixed-name files (`/index.html`, `boot.js`,
  `server/worker.js`, the engine) to every tab, so a tab opened meanwhile
  runs the same build as the server. Files named by their content
  (`/_app/immutable/`, the server's chunks) come from whichever kept build has
  them.
- **The tabs move together.** The app learns of a deploy from
  `/_app/version.json`, which the worker now always takes from the host (the
  server in the tab only knows its own build), and loads the next screen
  whole, as the self-hosted app does. In the web edition that tap first has
  the new worker fetched (`registration.update()`, also done as soon as the
  deploy is seen), asks it which build it is, and if it is the new one tells
  it to move (`tsundoku-moving`, answered before the tab goes, or the
  navigation could reach the worker first and be given the old build). The
  worker then serves its own build to everyone and sends every other tab
  `tsundoku-reload`. The first tab to start again starts the new server.
- **What it does not do.** A write in flight in another tab when it reloads
  is lost with it, as when a tab is closed (a form is answered as a refusal,
  "Taking over"); reading events are kept and sent again. A worker stopped
  and started again forgets which build the leader runs until the leader
  answers `tsundoku-who-leads`, and meanwhile serves its own. Chromium hands
  over to a new worker only once the old one has no event in progress, so a
  page that kept messaging the old worker would hold the new one back (the
  test watches the registration instead).

**The self-hosted app's reload-once stays out of the way here.** The shell is
generated from the same `src/app.html`, so it carries the inline script that
reloads a page once when its own scripts fail to load (doc/SERVING.md, "A
deploy reaches the tablet"). It does nothing in the web edition, where the
page loads `/boot.js`: `boot.js` starts the app itself and turns a failure
before the first screen into its could-not-start screen, with TRY AGAIN, and
the rules above keep every running build's files, so a missing chunk is a
broken deploy rather than an update. A reload there would race that screen,
and hide it. The service worker's other half of the fix, keeping old builds'
shells for kept screens, does not reach the web edition either: its worker
keeps no screens (every navigation gets the shell) and its `activate`
deletes nothing.

`web/tests/new-build.e2e.ts` makes a second build from `build-web/` the way a
deploy changes the host (a new version, every server chunk renamed), opens a
tab on the first, switches the host, and checks that the open tab still opens
a screen whose server chunk it had not loaded, that a tab opened then runs
the old build, that the next tap moves both to the new one, and that the old
build's files go. Without the fix it fails in both browsers: Firefox at that
screen, Chromium at the second tab.

### Forms

A form posted without `use:enhance` is a navigation, whose answer the browser
shows as the page. The web edition shows only its shell, so the service
worker can pass on only a redirect and sends anything else back to the
page's address, its result lost. **Every form in the app posts with
`use:enhance`** (since c1116), so this is the no-script case only. Two forms
had script of their own on submit, and `enhance` ignores a form's own
`preventDefault`: SEARCH's bar decides in its `SubmitFunction` what it answers
itself and cancels the post, and the TV's pairing digits empty themselves
after a post, as the page load used to do. A new plain POST form is a bug in
the web edition.

### Cookies

The server code keeps a few things in cookies (the theme, reveal, incognito,
the sign-in ceremony, a TV's pairing) and reads them from a request's
`Cookie` header. A browser forbids script both ways: a `Request` made in
script drops a `Cookie` header, and a `Response` made in script drops
`Set-Cookie`, silently. Every request and response of the in-tab server is
made in script, so until 2026-11-26 the server never saw a cookie and none it
set was kept (c1131: the theme could not be switched).

**The browser's own jar stays the jar** (`web/cookies.js`):

- The leading tab reads `document.cookie` as it hands each request to its
  server worker, which gives SvelteKit a request whose headers carry it (a
  standalone `Headers` has no such guard, so the request's are replaced).
- In the server worker, `Headers` and `Response` are taught to remember every
  `Set-Cookie` written to them, kept by the browser or not; the worker sends
  them to the tab with the answer, and the tab writes each into
  `document.cookie` before passing the answer on, so the next request carries
  it.
- `HttpOnly` is dropped on the way in: script cannot set it, and with no
  network server there is nothing for it to keep the cookie from. Everything
  else (path, max-age, SameSite, Secure) stays.

Every server route is unchanged, the cookies are shared by every tab of the
site, and clearing the site's data clears them with the library.

**The theme on the page** follows `data.theme` in the layout, not only the
page the server rendered: `/light` and `/dark` post with `use:enhance` (c1116),
which keeps the page, and the web edition renders no page on a server. In
the self-hosted app this also fixed `/light` showing only after a reload.

## The library database

**Where it lives.** One SQLite file, `/tsundoku.sqlite`, in the browser's
private file storage for this site (OPFS), inside SQLite's `opfs-sahpool`
pool under the folder `/tsundoku`. The pool names its files itself, so the
database is not a file a visitor can find in OPFS by that name, only through
SQLite. It is the self-hosted schema exactly: `db.ts` opens it and climbs
every migration on the first visit, with the same version checks, and the
hidden-series filters (`visibility.ts`) run unchanged. The browser test opens
every test as a first visit, so it climbs them all every run.

**No copy before a migration.** The self-hosted app copies the database before
its schema moves (doc/BACKUPS.md, "Before a migration"). The web edition does
not, decided on 2026-11-25:

- Each migration already runs in its own transaction, so one that fails
  leaves the database at the last good version; a copy only helps against a
  migration that succeeds and damages data.
- Against that, a copy in the same storage is lost with it: clearing the
  site's data, or the browser clearing it, takes both. The web edition's net
  is the account's encrypted save (planned before launch), not a second file
  in the same place.
- OPFS could hold one (a `VACUUM INTO` a second pool file works), so this is a
  choice, not a limit. Until there are accounts, a bad migration in a
  tester's browser has no undo; the web edition is not public before then.

The copy is attempted and fails in the stand-in for `node:fs`, which
`db.ts` already catches: it logs "no snapshot before migrating" in the
server worker's console and carries on, which is what the decision says.

**Resetting it.** Clearing this site's data in the browser (the site
settings, or Firefox's "Clear cookies and site data") removes the database,
the service worker and the offline copy; the next visit is a first visit.
There is no reset inside the app yet: SETTINGS has none in the self-hosted
app either.

**Keeping it.** A browser may clear a site's storage under disk pressure
unless the site asked it not to (`navigator.storage.persist()`): Chrome and
Edge decide silently, Firefox asks the visitor. `$lib/web/keep.ts` reads the
answer, asks, and remembers that it asked, since a browser that said no and
one never asked both answer "not persisted". SETTINGS' 05 — LIBRARY has two
rows in the web edition only, KEPT (where the library is, and the browser's
answer, with ASK or ASK AGAIN) and CLEARED BY. On THIS PHONE the two name
the app's own storage and what clears it, clearing the app's data or removing
the app, with no browser to ask (`keepLines` takes the edition first); when the browser was asked and
said no, a standing band over SETTINGS says the library can be cleared and
that the browser holds the only copy (handoff `web-edition-start`,
`Keep-Refused`; the `Band` component's `wrap`, so the detail is read whole).
The first ask comes after the first series is added (the owner's choice,
2026-11-25), from the ADD card (c1123).

Departure from the handoff: it offers Chrome on a desktop a second place,
**a folder** the visitor picks, "which moves the library there". The
database cannot move there: `opfs-sahpool` needs OPFS's synchronous file
handles, which a picked folder does not have. A folder the reader picks is
read, never written ([`WEB-FOLDER.md`](WEB-FOLDER.md)); writing downloads
into it is for later, as a separate yes under a `tsundoku/` subfolder (the
owner's decision 3 there).

## The build

`yarn run build:web` sets `TSUNDOKU_WEB=1`, and `vite.config.ts` then picks the
web edition's adapter (`web/adapter.js`). An adapter is SvelteKit's public way
to package an app for a runtime; this one uses only the builder's public calls
(`writeClient`, `writeServer`, `generateManifest`, `generateFallback`):

| Output (`build-web/`)             | What                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| `index.html`                      | SvelteKit's SPA shell, its start held until `boot.js` calls it, and the starting screen |
| `_app/`                           | the client, exactly as the self-hosted build has it                                     |
| `service-worker.js`               | the app's own service worker, built with `__WEB_EDITION__`                              |
| `boot.js`                         | starts a tab: the service worker, the lead, the server                                  |
| `plugin-frame.html`               | the box a novel plugin's worker is made in, as it is in `web/`                          |
| `server/worker.js` and its chunks | SvelteKit's `Server` and all server code, bundled and minified                          |
| `server/files.json`               | the shell, `boot.js` and the server's files, for the offline copy                       |

`yarn run serve:web` serves it locally at `http://localhost:42160/` (port 42160
is the web edition's on the workstation).

What a novel plugin runs on (`web/plugin-worker.js` and its libraries, 480 KB) is
bundled apart into one text, which the server worker imports as a chunk of its
own when the first plugin is asked, so a start doesn't load it.

The web build differs from the self-hosted one in `vite.config.ts` only, never
by `if (web)` in a screen:

- **`__WEB_EDITION__`**, a build-time constant. It is the literal `false` in
  the self-hosted build and in the specs (`vitest.config.ts`), so no
  environment variable on a server can switch the web edition's rules on.
- **No sign-in.** `src/lib/server/auth.ts` lets every request in when
  `__WEB_EDITION__`: the tab is its own only client. It ignores
  `TSUNDOKU_TOKEN` and `TSUNDOKU_LOGIN` too, because the build renders its
  fallback page with the build machine's environment, `.env` included: a
  developer's token made that render a redirect to `/login` and failed the
  build. The browsers workflow's `web` job builds with both set to hold it.
- **No cross-site form check.** SvelteKit refuses a form post whose Origin is
  not its own. The web edition's server has no network address, only this
  origin's own pages reach it, and a `Request` made in a browser cannot carry
  an Origin header at all, so the web build trusts every origin
  (`csrf.trustedOrigins`). The self-hosted build keeps the check.
- **The service worker is registered by `web/boot.js`**, not by SvelteKit:
  the tab must wait for it to take charge before the app starts.

## The stand-ins

Everything in `web/` is plain JavaScript run by the build, outside the app's
TypeScript. Each part is checked against the real thing in
`tests/web-edition.spec.ts`.

- **`better-sqlite3` → `web/sqlite.js`.** The part of its API tsundoku uses
  (`prepare` with `get`, `all`, `run`, `pluck`, `raw`; `exec`; `pragma`;
  `transaction`, nested as savepoints; `close`), over SQLite's official
  WebAssembly build (`@sqlite.org/sqlite-wasm`). Synchronous, like
  better-sqlite3, because the `opfs-sahpool` VFS is, so `db.ts` and every
  query run unchanged, migrations included. Statements are cached per SQL
  text: tsundoku prepares freely, and a WebAssembly statement is never
  collected. The spec runs the same statements on both and compares every
  answer.
- **Node's built-ins → `web/node-stubs.js`**, a build plugin. Every built-in
  becomes a module with the same export names, read from Node at build time,
  each throwing "not in the web edition" when called. Importing never fails,
  so all the server code loads; only a path that really needs the machine
  fails, naming the call. Replaced rather than stubbed: `path`
  (`web/node-path.js`, posix, checked against Node's), `buffer` (the npm
  package), `async_hooks` (below), and a few calls made while modules load
  (`util.promisify`, `util.debuglog`, `os.platform`, ...).
- **`node:crypto` → `web/crypto.js`** (the "Crypto" the code reads). The
  server code hashes inline and synchronously (an extension's handle, a
  file's fingerprint, a cache key), and a browser's WebCrypto is
  asynchronous, so `createHash` and `createHmac` are @noble/hashes' (audited,
  MIT, synchronous; SHA-1, the SHA-2 family, MD5), and `randomBytes`,
  `randomInt` and `randomUUID` the browser's own randomness;
  `timingSafeEqual` compares in constant time. `tests/web/crypto.spec.ts`
  holds every hash to Node's own output. Signatures are not here: the one
  check that verifies one (an extension's APK) uses WebCrypto in both
  editions ("Installing an extension").
- **`undici` → `web/undici.js`.** The browser has `fetch`. tsundoku takes only
  undici's `Agent`, which `net-guard.ts` gives fetch so a server cannot be
  steered at private addresses; in a tab the "server" is the reader's own
  browser, whose own rules govern that, and its fetch ignores the agent.
- **`node:net` → `web/net.js`**, the pure calls only (`isIP`, `isIPv4`,
  `isIPv6`), held to Node's own answers in `tests/web-edition.spec.ts`; every
  other name stays a stub. `net-guard.ts`'s `checkPublic` asks `isIP`, then
  resolves a name with `node:dns`, which a tab does not have: in the web
  edition it still refuses an address written as a private one and a name
  that can only be local (`isLocalName`, `src/lib/server/public-ip.ts`), and
  leaves every other name to the browser. Installing from a real repository
  failed on this until 2026-11-26. Where such a name leads is checked by the
  fetcher ("The reader's own network", below).
- **`sharp` → `web/sharp.js`.** Native code cannot load in a tab, so the
  server worker answers six of its chains from `createImageBitmap` and
  `OffscreenCanvas`:
  - **`rotate().resize().webp().toBuffer()`**, a thumbnail (a browse cover, a
    page, an episode still, an icon, a clip's still), drawn by the browser. Its cut and size are
    a pure `plan()`, held to real sharp's output.
  - **the same with `metadata()` and `extract()`**, a cover cut to its tile
    ([`COVERS.md`](COVERS.md), "The cut"): `metadata()` gives the upright size, and
    the picture it decoded is the one `toBuffer()` draws.
  - **`grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer()`**, the grey
    pixels a page's hash is made of ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md)).
    The browser only decodes; `greyPixels` shrinks, the way libvips does, because
    each browser smooths in its own way. Without `rotate()` in the chain sharp
    reads the picture as it is stored. A browser turns it by its EXIF orientation
    whatever it is asked (`imageOrientation: 'none'` included, in Chromium 153 and
    Firefox 155), so the orientation is taken out of the bytes first (`asStored`).
  - **`stats()`**, each channel's `mean` and `stdev` only
    (`anime/pictures.ts`). It runs in a tab on a frame of a kept episode drawn
    by WebCodecs (`anime/pictures.ts` `drawnFrame`); a stream's frame is never
    taken there ([`ANIME.md`](ANIME.md), "Episode pictures").
  - **a page's copy** for HIGHLIGHT on a page (`highlights/pages.ts`,
    `pageCopy`): each page's upright size first, by `rotate().metadata()`
    (its `autoOrient`; the picture it decoded is the one drawn next), one
    page and a spread alike. A page within WebP's 16383 px is drawn by
    `rotate().png()` and then `webp()`; a spread's pages are drawn so, a
    picture made with `sharp({ create })`, the pages drawn over it by
    `composite()`, and `resize({ fit: 'inside' })` to WebP's 16383 px before
    `webp()`. `toBuffer({ resolveWithObject: true })` answers `{ data, info }`,
    its `format` the one the browser really encoded: a canvas hands back PNG
    for a WebP past 16383 px. A page longer than WebP allows is drawn straight
    at its fitted size by `resize()` with both sides and `fit: 'fill'`, then
    `webp()`; a spread wider than WebP allows is fitted page by page first,
    each drawn straight at its share the same way, and only then composited.
    So neither one page nor a spread draws a canvas larger than the copy, and
    one past the browser's canvas is kept (the limits measured:
    Chromium drew 16384 × 16384 and refused 20000 × 20000 at `convertToBlob`;
    Firefox drew 20000 × 20000 and refused 20000 × 30000; the fitted spread is
    at most 16383 × 16383, under both). Each page is still decoded whole by
    `createImageBitmap`: whether a browser decodes one page past its canvas's
    limit (two pages of 10000 × 30000, 300 million pixels each) was not
    measured. `tests/web-edition.spec.ts` holds it on a canvas stood in for,
    with a limit scaled down, and a page stored on its side (EXIF's
    orientation 6) on the stand-in and on real sharp, where `metadata()`'s
    `width` and `height` are the stored size and only `autoOrient` is the
    upright one.
  - **`trim({ threshold })`**, a page's plain border for CROP BORDERS
    (`pages/crops.ts`), by `trimBox`: sharp 0.34's rule, the top-left pixel as
    the background, each channel smoothed by a 3 × 3 median first (the edges
    copied), any channel past the threshold content, a picture all background
    kept whole. `tests/web-edition.spec.ts` holds it to real sharp on framed
    pages, specks and thin lines, and the offsets carry sharp's signs.

  **A hash made here matches one made by sharp**, so a library could move
  between editions and keep its hashes. A page matches another within 12 bits
  (`PAGE_BITS`; a different page is 23 and up). From the same pixels the shrink
  is within 3 grey levels and 3 bits of sharp's; from a JPEG or a WebP, which
  sharp has its decoder make smaller first, within 9 bits. `tests/web-edition.spec.ts`
  holds both on drawn pages from 640 × 960 to 2000 × 3000 and a strip of
  800 × 9000, and `web/tests/duplicates.e2e.ts` holds each browser's own decoders
  to the same numbers. (A plain average of the pixels was tried: up to 14 bits.)

  Every other call still throws, naming itself: `jpeg` and `toFile` (a
  poster). The settings calls are accepted. Until 2026-12 `png`, `trim` and
  `composite` threw too, and CROP BORDERS kept "no border" for every
  page it asked: a measure sharp cannot run now keeps nothing, and a library
  in a tab or on THIS PHONE forgets what it kept before once, the first time a
  chapter's borders are asked (`page_crops_cleared` in `settings`, a key no
  library file carries).

- **`node:zlib` → `web/zlib.js`**, five calls. Two read, in Node's callback form:
  `inflateRaw`, a CBZ's or an EPUB's deflated member (`src/lib/server/zip.ts`),
  and `gunzip`, a Mihon backup (`src/lib/server/import/mihon.ts`). Both run on
  the browser's own `DecompressionStream`, held to Node's `maxOutputLength`:
  they stop with Node's `ERR_BUFFER_TOO_LARGE` as soon as the output passes it.
  A browser inflates only asynchronously, so the server code does in every
  edition. Three write: `crc32` and `deflateRawSync` a zip (`zip-write.ts`; a novel's chapter
  read online is made a book in memory), and `gzipSync` the backup the downloader keeps
  beside its chapters. None of them packs anything. It
  writes the format's stored blocks, since a browser deflates only
  asynchronously, its caller is synchronous, and the book is kept for ten
  minutes. Every other name (`gunzipSync`, `deflateSync`, …) stays a stub.
  `tests/web/zlib.spec.ts` holds each to Node's.
- **`node:stream` → `web/stream.js`**, `Readable.toWeb` alone, which hands back
  the web stream the web edition's `createReadStream` already made (a page
  image's route); everything else about `Readable` still throws.
- **`process`, `Buffer` and timers → `web/process.js`**, set before any server
  code loads. The environment names the database (`/tsundoku.sqlite`, in
  OPFS). Timers get Node's `unref()`, which the background jobs call, and
  `setImmediate`, which a browser lacks, is a pause of 100 ms, so the requests of
  the screen run between an import's batches, each up to twenty series or a
  quarter of a second, whichever comes first (`BATCH` and `BATCH_MS` in
  `src/lib/server/import/index.ts`; `tests/web/process.spec.ts`). One turn of the event loop was not enough: the
  import's progress page came up after 18 to 30 s in Firefox, and after 4 s with
  the pause (2026-12-11, 164 series). Until it was there, an import
  or a picked folder of twenty series or more stopped at the twentieth.
- **`node:buffer` → `web/buffer.js`**: the `buffer` package (v6, for the
  BigInt reads an APK's signing block needs), taught `base64url`, which it
  lacks and the server code uses for ids, tokens and MACs (a source's browse
  page failed with "Unknown encoding: base64url"). Checked against Node's own
  in `tests/web-edition.spec.ts`.
- **`AsyncLocalStorage` → `web/async-hooks.js`.** Paraglide keeps each
  request's language in one. The browser has none, so this one holds one
  store at a time. Requests that interleave would see each other's store; in
  the web edition every request is the same reader's, in the same language, so
  the answer is the same. That holds by construction: the server decides each
  request's language from the tab's cookie and the tab's own
  `navigator.languages`, which `boot.js` sends with every request it relays,
  never from `Accept-Language`, so two requests of one tab can't be decided
  apart unless the reader changes the language, and that change reloads
  ([`I18N.md`](I18N.md), "Which language a device reads"). Anything that
  needs a real per-request store must not rely on it.

## The fetcher

A page cannot read a response from another site unless that site allows it,
and no source does; nor can it set `Cookie`, `Referer` or `User-Agent`. A
browser extension with host permissions can do both, so the web edition's
network goes through one: **the fetcher**, a Manifest V3 extension, one build
for Chromium and Firefox. It fetches and nothing else: a URL, a method, headers
and a body in; the status, headers and bytes out. It knows nothing about any
source, so it rarely needs updating and holds nothing worth reviewing beyond
"it makes requests" (the design's reasons are in the private design
repository's `plans/WEB-EDITION.md`, "The fetcher extension").

| Where                                                         | What                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/fetcher/`                                            | Everything the extension decides: the protocol, the origin check, headers, cookies, rules, bytes, the suffix list, and what it may reach on the reader's own network (`reach.ts`, `watch.ts`). Pure, with no `chrome.*`.                                                                                                       |
| `src/lib/web/fetcher-client.ts`                               | The page's side: the handshake, and `fetch()` through the extension.                                                                                                                                                                                                                                                           |
| `fetcher/background.ts`                                       | The background (a service worker in Chromium, an event page in Firefox): hands the browser's APIs to `src/lib/fetcher/service.ts`.                                                                                                                                                                                             |
| `fetcher/content.ts`                                          | The content script: hands the page's window to `src/lib/fetcher/relay.ts`.                                                                                                                                                                                                                                                     |
| `fetcher/confirm.*`, `fetcher/options.*`, `fetcher/pages.css` | The fetcher's own pages: the confirmation window and the options page ("Asking the reader", "The options page").                                                                                                                                                                                                               |
| `fetcher/manifest.json`                                       | The manifest's template: the build fills in the content script's matches. `fetcher/webext.d.ts` types the few WebExtension calls made.                                                                                                                                                                                         |
| `src/lib/fetcher/open.ts`                                     | The toolbar button (a manifest `action` with no popup): it brings an open tsundoku.lt tab and its window forward, or opens one. Finding the tab by its URL needs only the host access the fetcher has, not `tabs` (checked in Chromium, 2026-11-30). The options page's header, ANSWERS tsundoku.lt ONLY, is a link there too. |
| `fetcher/icons/`                                              | The extension's icons (16, 32, 48, 128 px), tsundoku's own 積 from `static/icons/icon-512.png`; the 128 px one is 96 px of artwork in 16 px of transparent padding, as the Chrome Web Store asks. The build copies them into each edition.                                                                                     |
| `fetcher/build.ts`                                            | Bundles each script into one unminified classic file, in `build-fetcher/store/` or `build-fetcher/development/` for Chromium, with a copy under Firefox's manifest beside each (`…-firefox/`; below).                                                                                                                          |

The logic lives in `src/lib/fetcher/` rather than beside the manifest because
the page and the extension share its protocol (one `FETCHER_PROTOCOL`, one set
of message types, imported by both, so they cannot drift), and because there
it is typechecked by `yarn run check` and measured by the unit suite's
coverage like the rest of `src/lib`. The glue in `fetcher/` is checked by
`tsc -p fetcher/tsconfig.json`, part of `yarn run check`, and exercised by the
browser test. The extension needs a build step anyway: a content script cannot
be a module, so whatever it shares must be bundled into it.

### Two builds: store and development

**The store build answers `https://tsundoku.lt` only.** The development build
also answers a development server on `http://127.0.0.1` or `http://localhost`
at any port, and must never be published: any page there (a dev server, a
local tool, something an npm package started) would get a fetcher that sends
the visitor's cookies for every site.

```sh
yarn run build:fetcher         # the store build:       build-fetcher/store/ and build-fetcher/store-firefox/
yarn run build:fetcher --dev   # the development build: build-fetcher/development/ and build-fetcher/development-firefox/
```

**Each edition comes in two folders**, the same scripts under two manifests
(`manifestFor(template, edition, browser)`): Firefox's adds `dns` and
`webRequestBlocking`, which its lookup before sending needs ("The reader's own
network", below) and which Chromium would flag as unknown, and each keeps its
own browser's background (`scripts` for Firefox's event page,
`service_worker` for Chromium), since each warns about the other's. Until
2026-11-27 one folder served both, and `web-ext lint` warned that Firefox
ignores `service_worker`.

The decision lives in one place, `src/lib/fetcher/protocol.ts`: the two origin
lists, `isAllowedOrigin(origin, edition)`, `contentScriptMatches(edition)` and
`manifestFor(template, edition)`. The build passes its edition to the code as
the constant `__FETCHER_EDITION__` and writes the manifest through
`manifestFor()`, so the manifest's matches, the content script's check and the
background's check cannot disagree. `fetcher/manifest.json` carries no matches
of its own, so a hand-copied template cannot ship loopback either. The
development build is named "tsundoku fetcher (development)" in the browser's
list, so the two are never mistaken for each other.

Held by `tests/fetcher-protocol.spec.ts` (the store manifest and origin list
name no loopback host) and by the browser test, which runs the built store
bundles themselves on a loopback origin and finds them refusing it, and loads
the store build into Chromium, where a loopback page gets no fetcher.

### The message protocol

The page and the content script share the page's window and talk by
`window.postMessage` on it, to the page's own origin; each side reads only
messages whose `source` is that window, whose origin is its own, whose
`channel` is `tsundoku-fetcher`, and whose `from` is the other side.

| Message                                                                               | Direction      | What                                                                                            |
| ------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| `ping` `{ nonce }`                                                                    | page → fetcher | Is a fetcher here, and what can it reach?                                                       |
| `hello` `{ to, protocol, version, transport, access }`                                | fetcher → page | The answer to one ping (`to` is its nonce), once the background has answered a fresh probe.     |
| `request` `{ id, request: { url, method, headers, body } }`                           | page → fetcher | `headers` is a list of `[name, value]` pairs (order and repeats kept); `body` a Uint8Array.     |
| `response` `{ id, response: { status, statusText, url, redirected, headers, body } }` | fetcher → page | `url` is the final one after redirects; `body` a Uint8Array whose buffer is transferred.        |
| `error` `{ id, message, refused? }`                                                   | fetcher → page | In words: `network error: …`, `only http and https are fetched, not file:`, …; `refused` below. |
| `allow` `{ id, host, port? }`                                                         | page → fetcher | Ask the reader to allow a host on the reader's own network; no `port` is every port.            |
| `allowed` `{ id, allowed, why? }`                                                     | fetcher → page | What the reader chose, or why they were never asked (`AllowRefusal`). Never the list.           |

A refusal of the reader's own network carries what it refused as data
(protocol 3, c1156), so the page needn't read it out of the sentence:
`refused: { host, port, asked, answeredFrom? }`. `host` is as a URL writes it,
`port` the one it would have connected to (the scheme's own when none was
written), `asked` whether it is the host the page asked for rather than one a
redirect or an answer landed on, and `answeredFrom` the address the answer
came from when a name led to the reader's network (check 3, below). The
page's client rejects with a `FetcherRefused` holding it.

Between the content script and the background, runtime messages: a `probe`
of bytes, echoed with the site access (below), `fetch` `{ transport, request }`,
answered by `fetched` `{ ok, response | message, refused? }`, and `allow`
`{ host, port? }`, answered by `allowed`. The confirmation window, an extension
page of the fetcher's own, sends `ask-details` and `ask-answer` ("Asking the
reader", below); the background takes those only from a sender whose URL is
under the extension's own base (`runtime.getURL('')`), and takes everything
else only from its content script on an allowed origin, so neither can stand
in for the other.

### The handshake

The extension announces `FETCHER_PROTOCOL` (`src/lib/fetcher/protocol.ts`),
a whole number raised only when a message changes shape: 3 since 2026-11-27
(c1156: `refused` and `allow`), 2 before. `connectFetcher()`
pings and waits for the hello that answers its ping, and answers one of five:

- `ready`, with a `fetcher` whose `fetch(request)` resolves to the response
  or rejects with the fetcher's words, and whose `access` is `all`, or `some`
  when the visitor narrowed the extension to some sites (a fetch to another
  then fails as a network error);
- `no-access`: installed, but allowed to reach no site. The visitor grants it
  in the browser's extension settings; connect again afterwards (on focus,
  say), and no reload is needed;
- `missing`: no hello in time (how long that is: "Other sites"): not installed,
  not allowed on this origin, or its background not answering;
- `too-old`: the extension speaks an older protocol than the page. Update the
  extension;
- `too-new`: the extension is newer than the page. Reload for the new app.

A fetcher on any other protocol is refused whole rather than half-used.
Protocol 2 added the nonce and `access`.

**Site access is asked afresh for every ping.** The content script probes the
background on each, and the background asks the browser:
`permissions.contains({ origins: ['<all_urls>'] })` for `all`, else whether
`permissions.getAll()` grants any origin besides the content script's own
matches (Chromium lists those as granted, but they are tsundoku's pages, not
sources) for `some`, else `none` (`siteAccessFrom`). A browser that cannot say
counts as `none`. The hello answers its own ping by nonce, so an answer probed
before a grant never reaches a client that asked after it.

Firefox makes Manifest V3 host permissions something a visitor can withhold:
Firefox 155 granted them when the add-on was installed (the browser test needs
no preference for it), and the visitor can withdraw them in `about:addons`,
which is `none`. Chromium grants them on install and lets a visitor narrow
them to some sites, which is `some`.

### Who it answers

`https://tsundoku.lt`, and in the development build a development server at
`http://127.0.0.1` or `http://localhost` on any port (above). Nothing else: a fetcher that answered any page
would let every site act inside the visitor's sessions elsewhere. Checked three
times:

1. **The manifest's content-script matches** carry no port (Firefox ignores a
   pattern with one; one without matches every port), top frame only.
2. **The content script** checks `location.origin` against the list before it
   listens at all (`startRelay`).
3. **The background** answers only its own content script (`sender.id`), in a
   tab, in the top frame, on an allowed origin: `sender.origin` in Chromium,
   the origin of `sender.url` in Firefox, which gives no `sender.origin`
   (`mayAnswer`).

`tests/fetcher-protocol.spec.ts` holds the manifest's matches to the list.

### What it sends

Each header the page asks for is sorted three ways (`src/lib/fetcher/plan.ts`):

| Header                                                                                                      | Goes                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Most (`Accept`, `Content-Type`, `X-Requested-With`, …)                                                      | Through `fetch()` itself.                                                                                                                                                                 |
| `User-Agent`, `Referer`, `Origin`, `Accept-Charset`, `Date`, `DNT`, `Via`                                   | Through the request's session rule: `fetch()` drops them without a word. An `Origin` the page did not ask for is removed, so the extension's own (`chrome-extension://…`) never goes out. |
| `Cookie`                                                                                                    | Replaced by the browser's own (below). The page's is never sent.                                                                                                                          |
| `Accept-Encoding`; `Host`, `Connection`, `Content-Length` and the other framing headers; `Sec-*`, `Proxy-*` | Never. The browser writes its own `Accept-Encoding` and decodes the body; the framing is the browser's; `Sec-*` are its account of the request.                                           |

The fragment is dropped (it never reaches a network). Only `http` and `https`
are fetched, with the methods a rule can be scoped to (`GET`, `HEAD`, `POST`,
`PUT`, `PATCH`, `DELETE`, `OPTIONS`), and a `GET` or `HEAD` carries no body.
`fetch()` is called with `credentials: 'include'` (cookies the site sets in
reply are kept by the browser), `referrerPolicy: 'no-referrer'` (a Referer is
the page's or none), `cache: 'no-store'` (the engine keeps its own cache) and
`redirect: 'follow'`. In the answer, a body the browser decoded loses its
`Content-Encoding` and `Content-Length`, which described the encoded bytes.

### Cookies

**The browser's cookies are the only cookies.** A request made by an extension
belongs to no site, so the browser leaves out the cookies a site keeps in its
own partition (CHIPS), and Cloudflare's `cf_clearance` is one of them. So the
fetcher builds the Cookie header itself through the `cookies` permission: the
unpartitioned cookies for the URL, plus those in the site's own partition,
`cookies.getAll({ url, partitionKey: { topLevelSite } })`. A cookie both reads
return is sent once; longer paths come first, as a browser orders them.
Nothing is copied between jars. A browser that refuses `partitionKey` gives
the unpartitioned cookies alone.

The partition is named by the **Public Suffix List**: scheme plus registrable
domain (`https://a.b.example.co.uk` is in `https://example.co.uk`'s), with the
list's private section counted, as both browsers count it
(`someone.github.io` is a site of its own). The last two labels would name
`co.uk`, and find nothing.

Over plain http to a loopback host (`localhost`, `127.x`, `[::1]`), the URL's
https form is asked too. Both browsers count loopback as a secure context and
send it Secure cookies, and a partitioned cookie is always Secure, but
Firefox's `cookies.getAll({ url })` matches the scheme strictly and leaves
them out. Found by the browser test: Firefox stored the test's partitioned
cookie, sent it itself to a tab on `http://localhost`, and returned it to the
extension only for the https form. It touches only development; sources are
https.

### The suffix list: vendored, not a dependency

The list is `src/lib/fetcher/public_suffix_list.dat`, a copy of
`https://publicsuffix.org/list/public_suffix_list.dat`, read by a matcher of
under a hundred lines in `src/lib/fetcher/psl.ts` that follows the list's own
format (exact rules, `*.` wildcards, `!` exceptions, the default `*`, IDN rules
in punycode). It is bundled into `background.js` unmodified, its MPL-2.0
notice included, and parsed on the first request after the background starts.
It is 345 KB of the extension's 379 KB.

Why not `tldts` or `psl` from npm: either would be a dependency inside an
extension that can read every site's cookies, more code for a store reviewer
and a supply chain to watch, for an algorithm the list's format specifies in a
page. The list itself cannot be fetched at build time, which has no network.
So the data is vendored and the code is ours, and both are tested
(`tests/fetcher-psl.spec.ts`, which reads the vendored copy).

**Refreshing it**: `yarn run fetcher:psl` downloads the list, refuses a
download without both sections or with fewer than 5,000 rules, writes the file
and prints its `VERSION`; commit the result. Do it before each release of the
fetcher. A stale list only matters for a suffix added since: a site under it
would be named one label too wide, its partitioned cookies not found, and a
Cloudflare source would answer 403 until the list is refreshed.

### The User-Agent

A Cloudflare clearance is valid only with the User-Agent that earned it, which
is the browser's. So **a host holding a `cf_clearance` cookie** (in either jar)
gets the browser's own User-Agent whatever the page asked; any other host gets
the one the page (the engine) asked for, or the browser's when it asked for
none (`chooseUserAgent`).

### Session rules

Every request gets its own `declarativeNetRequest` session rule
(`buildRule`), carrying its User-Agent, Referer, Origin and Cookie:

- **Scoped to the one request**: this exact URL (`urlFilter: |url|`, case
  sensitive), this method, resource types `xmlhttprequest` and `other`, and
  `tabIds: [-1]`, the requests that belong to no tab, so nothing a tab loads is
  ever touched. A URL with `*` or `^` in it, which a urlFilter reads as
  wildcards, is matched by an escaped, anchored `regexFilter` instead.
- **Removed when the answer is in**, or on failure. A rule that could not be
  removed keeps its id for good.
- **Unique ids under concurrency**: each request takes the smallest id not in
  use and gives it back after (`RuleIds`). Session rules outlive the background
  (a stopped service worker or event page leaves its rules), while requests do
  not, so every rule present when the background starts is a leftover and is
  removed before the first is added.
- **One request at a time per method and URL**: two in flight to the same URL
  would each match the other's rule, and which rule's headers win is not
  defined. So those queue (`KeyedQueue`), and each reads the cookies in turn,
  after the one before it was answered. Requests to anything else run at once.
- **Ranked above the guard's** (`RULE_PRIORITY`, `plan.ts`): a request's rule
  is priority 4, above the guard's allow (3) and block (2) below. A
  modifyHeaders rule ranked below a matching allow is not applied, so a host
  the reader allowed would otherwise go out with no cookies; a block blocks
  whatever a header rule's rank.

### The reader's own network

The self-hosted server never fetches a private address on a source's,
an extension's or a repository's say-so (`src/lib/server/net-guard.ts`;
doc/EXTENSION-ENGINE.md, "Repositories on your own network"). In the web
edition every one of those fetches is the fetcher's, made by the reader's own
browser from inside their home network, so an index, an extension or a
redirect could aim it at the router, a NAS or a printer, with the browser's
cookies for that host. **The fetcher refuses the reader's own network as the
server does** (c1140, decided by the owner on 2026-11-27), with one way back:
hosts the reader allows one at a time. What counts as the reader's own network
is one definition for both editions, `src/lib/server/public-ip.ts`:

- **An address that is not public**: loopback, private, link-local,
  carrier-grade NAT (a tailnet), unique-local and the rest of the IANA
  special-purpose space (`isPublicIp`, moved there from `net-guard.ts`).
- **A name that can only be local** (`isLocalName`): `localhost`, `.local`,
  `.lan`, `.internal`, `.home.arpa`, and a name with no dot at all (`router`).

No single place sees every request, so there are three checks
(`src/lib/fetcher/reach.ts`):

1. **Before fetching**, the URL the page asked for (`refusal`). Nothing is
   sent, and the page is told `refused: 192.168.1.1 is on your own network;
allow it in the fetcher's options to reach it`.
2. **Every redirect hop**, by the browser. `fetch()` follows redirects itself
   and an extension can't read a redirect's Location (`redirect: 'manual'`
   gives an opaque answer), so the guard is a set of declarativeNetRequest
   session rules (`guardRules`): a block for each range and for the local
   names, as `regexFilter`s over the URL the browser writes, scoped like the
   per-request rules to `tabIds: [-1]`, so the reader's own browsing is
   untouched. The browser applies them to every hop, so the hop is never sent.
   They are installed before the first request; a fetcher that cannot install
   them sends nothing (`the fetcher's guard could not be set up: …`). Ids from
   `GUARD_FIRST_ID` (1,000,000) up, far from the per-request ones. The rules
   are wider than `isPublicIp` in three places, on purpose: every IPv4-mapped
   IPv6 address, all of 6to4 (`2002::/16`) and all of NAT64 (`64:ff9b::/96`),
   whose public uses are rare and whose IPv4 address inside a regex would
   match badly. `tests/fetcher-reach.spec.ts` holds the regexes to
   `isPublicIp` over 20,000 sampled addresses and every range's edges.
3. **Where a public name led** (`refusedAddress`, `lookupRefusal`): a name can
   resolve to a private address (DNS rebinding). **Firefox** lets an
   extension resolve a name first (`dns.resolve`, in a blocking
   `webRequest.onBeforeRequest`), so there such a request is cancelled before
   anything is sent. **Chromium** has no such call, and its `webRequest`
   cannot block in Manifest V3: it reports the address connected to
   (`onResponseStarted`, `onBeforeRedirect`), the answer is thrown away and
   the page told `refused: rebind.test led to 127.0.0.2, which is on your own
network; …`, **but the one request has reached the device.** That gap is
   Chromium's alone, and it takes a hostile name pointed at a private address;
   the store listing is to say so when it is written (c1156).

The background passes the browser's `webRequest` events for its own requests
(those outside every tab, made from its own origin) to `RequestWatch`
(`src/lib/fetcher/watch.ts`), which links them to the fetch the service made
by method and URL (one at a time, as above), judges each hop and each address,
and hands the verdict back when the fetch settles. The events come from the
browser's other process and may land after `fetch()` has answered, a
redirect's among them: Firefox failed the hop case one run in two that way. So
a fetch whose request the browser reported waits for that request's
`onCompleted` or `onErrorOccurred` before answering, at most `SETTLE_MS` (1 s).

**The allow list.** Hosts the reader allows, kept in the extension's own
`storage.local` (`allowedHosts`), never set from the page: the page runs the
very extensions the guard protects the reader from. An entry is a host
(`nas.lan`, every port) or a host and port (`192.168.1.20:8080`, that port
only), made canonical by `parseAllowEntry`; each becomes an allow rule above
the blocks, and a change in storage replaces the rules at once. An entry that
is an address also covers any name that led there, which is how a proxy on the
reader's own network is allowed in Chromium (it reports the proxy's address as
the one connected to; Firefox says when a request was proxied, and its address
is then not judged). The development build always allows `localhost`,
`127.0.0.1` and `[::1]` (`builtInAllowed`), since its tests' sites are on
loopback; `127.0.0.2` is loopback too and refused, which is what the browser
test aims at. How the reader adds to the list is "Asking the reader", below;
the options page shows it, and keeps beside it where each entry came from
(`allowedHostsMeta`: `asked` or `hand`, and when).

An OPDS server the reader adds themselves (Komga on a NAS) is the one fetch
here that _is_ meant for the reader's own network. Adding it asks the fetcher
to ALLOW its host first, folded into ALLOW AND CHECK →, and every request to
it carries its sign-in, which the fetcher passes through unchanged
(`Authorization`, `X-API-Key`; a 401 reaches the page with no browser dialog).
[`OPDS.md`](OPDS.md), "Adding a server" and "Through the fetcher".

#### Asking the reader

A refusal is only met by a reader who keeps something on their own network,
and for that reader the way in is two presses and no typing (c1156, handoff
`fetcher-options` revision 1; the first design, a page to type hosts into, was
too much for the reader the owner had in mind). tsundoku's page may **ask**;
only the reader **answers**, in a window the fetcher opens itself, which
nothing on the page can press (`src/lib/fetcher/asks.ts`):

1. The page calls `fetcher.allow(host, port)` from a press. The content
   script forwards it only while the page has the reader's activation
   (`navigator.userActivation.isActive`), so a page can't raise the window
   on its own (`no-press`).
2. The background opens `confirm.html` as a small popup window (a tab on
   Firefox for Android, which has no `windows`). It shows only what the
   background knows itself: the origin of the tab that asked, the host and
   port, and, for an address, how many sites it refused answers from there
   and since when (how a proxy shows itself). Nothing the page sent beyond
   the host and port. CANCEL holds the focus, so Enter never allows; Escape
   cancels; closing the window is cancelling.
3. ALLOW adds exactly what was asked (`nas.lan:8080`, or an address on every
   port for a proxy) to the list, stores it, and installs its rule, all
   before the page hears `allowed`, so the page's retry is not refused by a
   rule not yet in place. The window closes.

One ask at a time: a second, while the window is open, brings it forward and
is answered `busy`. A host the reader cancelled in a tab isn't asked again in
that tab until it loads a new page (`declined`; `tabs.onUpdated` with
`status: 'loading'`, which a client-side navigation doesn't fire). A host on
the internet has nothing to allow (`not-local`); one already allowed is
answered yes without a window. A fetcher older than protocol 3 is reported
`too-old` by the handshake, so there is no fetcher that can refuse but not
ask; the design's board for one ("a fetcher too old to confirm") is not built.

#### Where tsundoku meets a refusal

A screen sees only the fetcher's sentence: the request went through the
engine's Java or the server worker, often in the tab that leads rather than
the one on screen, and before the screen's own script ran. So `relay()`
(`web/engine-start.js`), which every web-edition request to a site passes
through, remembers each refusal's data on its way past, in `localStorage`
under `tsundoku:refusals`, which every tab of the origin reads, for ten
minutes (`src/lib/web/refusals.ts`). A screen looks up the refusal whose
sentence its error shows (`refusalIn`; `ownNetwork`,
`src/lib/web/own-network.svelte.ts`) and draws it with
`src/lib/components/web/OwnNetwork.svelte`, in three cases:

- **The host the page asked for**: ALLOW `<host:port>`, which asks the
  fetcher from the press; while its window is open the button reads ANSWER IN
  THE FETCHER'S WINDOW. On yes, the screen tries again by itself: REPOSITORIES
  asks the form again and says, once, ALLOWED IN THE FETCHER in its FOUND
  block (`?allowed=`); a source's page loads itself again. On no, a quiet line
  says why (cancelled, `declined` until a reload, `busy`).
- **A redirect or an answer that landed on the reader's network**: where it
  was sent, from which site (`refused.from`), and nothing to allow: tsundoku
  doesn't ask the reader to follow a site onto their network.
- **A proxy**: refusals for two or more sites that all answered from one
  address (`proxySuspect`), on BROWSE and on a source's page: ALLOW
  `<address>` on every port, through the same window.

An ALLOW forgets the refusals it answered (`forgetRefusals`), so nothing goes
on offering what is allowed. Tests: `tests/web/refusals.spec.ts`,
`tests/web/engine.spec.ts` (the relay remembers a refusal and nothing else),
and `web/tests/own-network.e2e.ts`: in Chromium, the real web edition with the
development fetcher, a repository on `127.0.0.2` refused under REPOSITORIES,
ALLOW, the fetcher's window, and the repository found with ALLOWED IN THE
FETCHER.

#### The options page

`options.html` (the manifest's `options_ui`, opened in a tab): the list,
newest first, each entry with what it covers (EVERY PORT, or PORT 8080 ONLY;
an address adds that a proxy at it is covered; an asked one says when), and
REMOVE, at once, with UNDO in a band until the page is left. **ADD BY HAND** is
folded away: a host, or a whole address cut down to its host and port, with
EVERY PORT INSTEAD; it refuses two words, another scheme, an address holding a
name and password (nothing of it kept), a host on the internet, one the list
covers already, and a port outside 1 to 65535 (`checkHandEntry`,
`src/lib/fetcher/options.ts`). The page writes the same storage key the
background reads, so a change is in force at once. Its words, and the
window's, are in `src/lib/fetcher/words.ts`, in English and Brazilian
Portuguese by the browser's language; the pages use the app's own tokens and
Plex fonts (`fetcher/pages.css`), bundled by Vite with the scripts.

Tests: `tests/fetcher-asks.spec.ts` (every rule above),
`tests/fetcher-options.spec.ts` (ADD BY HAND's refusals, coverage),
`tests/fetcher-service.spec.ts` and `tests/fetcher-client.spec.ts` (the
refusal's data end to end, an ask answered through the service, the window's
messages taken from it alone, no press), and the browser test's "asking the
reader" in Chromium: an ask with no press, a real press, the window's
contents and focus, Enter cancelling, `declined` until a reload, ALLOW and
the retry reaching `127.0.0.2`, and the options page's REMOVE, UNDO and ADD
BY HAND against the browser's rules. Firefox's window can't be driven by
Playwright (its add-on runs under web-ext), so there the flow is the unit
specs'.

Tests: `tests/fetcher-reach.spec.ts` (the definitions, the regexes against
`isPublicIp`, the allow list), `tests/fetcher-service.spec.ts` ("the reader's
own network": the guard first, each check, the late report, the proxy, the
lookup), and the browser test, which in both browsers is refused `127.0.0.2`
asked for and redirected to, with nothing sent there, and in Chromium a name
mapped to `127.0.0.2` (`--host-resolver-rules`), its one request received and
its answer refused.

### Bytes

| Leg                         | Chromium 153                                       | Firefox 155                              |
| --------------------------- | -------------------------------------------------- | ---------------------------------------- |
| page ↔ content script       | structured clone; the answer's buffer transferred  | the same                                 |
| content script ↔ background | JSON: a Uint8Array arrives as an object, so base64 | structured clone: a Uint8Array as itself |

Which form a browser takes is not assumed from its name: the content script
sends the background a probe of all 256 byte values on start and keeps
`binary` if they come back intact, `base64` otherwise (`src/lib/fetcher/bytes.ts`).
The browser test asserts what each browser did, so a Chromium that starts
cloning shows up there. Base64 costs a third more bytes and a pass each way;
Chromium caps one runtime message at 64 MiB, far above a page image.

### Loading it by hand

For a development server, build the development edition first:
`yarn run build:fetcher --dev` writes `build-fetcher/development/` for
Chromium and `build-fetcher/development-firefox/` for Firefox. (The store
builds in `build-fetcher/store/` and `build-fetcher/store-firefox/` answer
`https://tsundoku.lt` only.)

- **Chrome, Edge**: `chrome://extensions`, turn on Developer mode, **Load
  unpacked**, pick `build-fetcher/development/`. After a rebuild, press its
  reload button.
- **Firefox**: `about:debugging#/runtime/this-firefox`, **Load Temporary
  Add-on…**, pick `build-fetcher/development-firefox/manifest.json`. If the page says
  `no-access`, the fetcher's **Permissions** tab in `about:addons` allows it
  to access data for all websites. A temporary add-on lasts until Firefox
  closes. `npx web-ext run --source-dir build-fetcher/development-firefox` does the
  same in a fresh profile.

Then open tsundoku on `http://localhost:<port>` or `http://127.0.0.1:<port>`;
`connectFetcher()` answers `ready`.

### How it is tested

- **Unit specs**, no browser: `tests/fetcher-protocol.spec.ts` (origins, the
  sender check, the manifest), `fetcher-psl` (the format and the vendored
  list), `fetcher-cookies`, `fetcher-plan` (headers, User-Agent, the rule),
  `fetcher-schedule` (ids, the queue), `fetcher-bytes`, `fetcher-service` (the
  background on a fake browser: rules added and removed, concurrency,
  failures) and `fetcher-client` (the real client, relay and background on a
  fake window, crossing as each browser does). They cover `src/lib/fetcher/`
  and the client whole.
- **The browser test**, `yarn run test:fetcher`: the development build in
  Playwright's Chromium and in the system Firefox, fetching from a local
  server that records what it received, partitioned cookie included, and the
  store build refusing loopback pages (doc/TESTING.md, "The fetcher
  extension").

### Open

- **Redirects.** The rule matches the URL asked for, not where a redirect
  leads, so a later hop goes with the browser's own User-Agent, no Referer and
  only the cookies the browser attaches itself (no partitioned ones). The
  answer says `redirected` and its final `url`. If a source needs its headers
  on every hop, the fetcher must follow redirects itself.
- **Set-Cookie** never reaches the page (`fetch()` hides it). The browser
  keeps the cookie, so the next request carries it.
- **No abort or timeout message.** A request the page stops waiting for still
  runs to its end.
- **No word when access changes.** A grant or a withdrawal is seen at the
  page's next `connectFetcher()`; the fetcher does not tell a page that is
  already connected. The page reconnects when it regains focus.
- **`none` was not shown in a real browser.** Withdrawing a permission needs
  the browser's own settings, which the test does not drive; the specs cover
  it on a fake browser.
- **Store review**, as the design warns: `<all_urls>` and `cookies` are what
  a reviewer looks at hardest.

## Files

The server code writes files as it does on a computer (an installed
extension's APK, a backup), mostly with the `*Sync` calls, so the web
edition's `node:fs` has to be synchronous. It is (`web/fs-store.js`): files
and directories are rows of a second SQLite database, `/tsundoku-files.sqlite`,
on the same `opfs-sahpool` VFS as the library, which is synchronous in the
server worker. The pool keeps ten files ready (each database is two: itself
and its journal).

- **Reading part of a file**: `open(path, 'r')` gives a FileHandle with
  `read` at a position, `stat` and `close`, and `createReadStream` a web
  ReadableStream read in pieces: what `src/lib/server/zip.ts`, the page reader
  and the covers ask. So a CBZ's pages and an image folder's open in a tab.
- **A large file's bytes are not in the table.** A file opened to be written
  (`open(path, 'w')`, a downloaded chapter) keeps them in a file of its own in
  the browser's storage (`web/kept-files.js`, the folder `tsundoku-kept` beside
  the pool's), and its row holds that file's name and size. SQLite reads a value
  whole to give any part of it: with ten files of 50 MB in the table, 64 KB
  from the middle of one took 33 to 36 ms, listing their folder read all 500 MB
  (about 450 ms), and deleting half gave nothing back (better-sqlite3,
  2026-12-12). Kept apart, a read is a slice, a rename moves only the row, and a
  delete gives the space back at once. These files are read asynchronously
  only: a `*Sync` read of one throws `ENOTSUP`, as a picked folder's does.
- **Listing never reads a file.** `existsSync`, `statSync` and `readdirSync` ask
  a row's length, not its bytes; `tests/web/kept-files.spec.ts` holds it.
- **A file is written forwards.** A write at a position behind the end is
  not one these files take. An episode's MKV, whose writer goes back to its head
  twice, is kept as a head in memory and a body written in order, joined at the
  end ([`ANIME.md`](ANIME.md), "Downloading", in a tab).
- **A tab closed midway** leaves the two stores disagreeing, so the bytes are
  written whole before a row names them, and a row goes before its bytes do. The
  next start, once the pool is this worker's alone, drops bytes no row names and
  rows whose bytes are gone (`tidyFiles`).
- **A file is removed once at a time.** The browser refuses to remove a file
  something holds, another removal of it included (`NoModificationAllowedError`),
  and `rm` drops the bytes `rmSync` has just begun to drop: so a second ask
  joins the removal under way and answers when the bytes are gone. A file
  refused because a writer still held it is asked again at the next write and
  whenever a writer lets go, not left for the next start.
- **A database is no file of `node:fs`.** The library's, and the two a library file's
  open makes ([`LIBRARY-FILE.md`](LIBRARY-FILE.md), "The open"), are the pool's, which
  the table knows nothing of: `Database.files` (`web/sqlite.js`) says which are there
  and removes one, and the server code asks through
  `src/lib/server/library-file/databases.ts`. `VACUUM INTO` and `ATTACH` work on the
  pool in Chromium and Firefox; **`ATTACH` of one that isn't there makes it**, so ask
  first.
- **The folder the reader picked** is a read-only folder at `/folders/<its
name>` (`web/mount.js`): `web/fs.js` sends every call for a path under it
  there, and every other to the table ([`WEB-FOLDER.md`](WEB-FOLDER.md), "The
  mount").
- **The reader's cloud storage** is a read-only folder per service at
  `/cloud/<service>` (`web/cloud-mount.js`), routed by `web/fs.js` the same
  way ([`WEB-CLOUD.md`](WEB-CLOUD.md), "The mount").
- **The calls the server code makes**: `existsSync`, `mkdirSync`,
  `writeFileSync`, `appendFileSync`, `readFileSync`, `renameSync`, `rmSync`,
  `rmdirSync`, `unlinkSync`, `readdirSync` (with file types), `statSync`,
  `lstatSync`, `copyFileSync`, `cpSync`, `statfsSync`, and the same as
  promises from `node:fs/promises` (`stat`, `readFile`, `readdir`, `mkdir`,
  `writeFile`, `rm`, `rename`, `unlink`, `cp`, `access`, …).
- **Node's semantics, held call by call**: `tests/web/fs.spec.ts` runs each
  story (the APK's write-then-rename, a folder renamed onto an empty one, `rm`
  of a folder without `recursive`, …) on a real folder and on the stand-in,
  and expects the same answers and the same error codes (`ENOENT`, `EEXIST`,
  `ENOTDIR`, `EISDIR`, `ENOTEMPTY`, `ERR_FS_EISDIR`).
- **Everything else still throws**, naming the call: the stand-in plugin
  (`web/node-stubs.js`) takes every name `web/fs.js` and `web/fs-promises.js`
  export as the real call and stubs the rest of the module.
- **Room on the disk** is the browser's to refuse, at the write: a site's
  quota is known only asynchronously, so `statfsSync` answers plenty. The
  downloader asks `navigator.storage.estimate()` itself, and waits
  ([`DOWNLOADS.md`](DOWNLOADS.md), "A full device waits"). A write to a file of
  its own that finds no room throws `ENOSPC`; through SQLite it is
  `SQLITE_IOERR`.
- Clearing the site's data clears the files with the library.

## Saving a file

A file the server makes for the reader to keep (SAVE A REPORT's
`/api/report`, a highlight's copy) is an `<a href="/api/…" download>`, and
in the web edition that link does not reach the tab's server by itself.
Chromium sends a `download` link's request to the network, not to the
service worker, so the host answers with the app's page and the reader saves
`report.html`. Firefox saves nothing. Both were measured on tsundoku.lt on
2026-12-07.

So the layout takes the click over, in the web edition and inside the phone
app (`takesDownloadLinks`, `src/lib/web/download.ts`). A plain click on a same-origin `download` link
is fetched with `fetch()`, which always goes through the service worker, and
saved from a blob under the name the answer's `Content-Disposition` gives. A
modified click, another site's link and the blob link it makes itself are
left to the browser. When the fetch fails in a tab, the address is opened as
a page instead. The service worker sends an `/api/` address navigated to on to
the server rather than answering it with the shell, so the reader at least
sees the answer. `web/tests/web-edition.e2e.ts` saves the report in both browsers.
Inside the phone app, THIS PHONE's page and a paired computer's alike, the
blob goes to the app instead, whose WebView saves no download, and Android asks
where it goes ([`ANDROID.md`](ANDROID.md), "Saving a file"). A fetch that fails
there is logged (`console.warn`, with the address) and the page stays: the
WebView would leave it for the raw answer, or a blank screen, and save nothing.
The layout's band says it, COULD NOT FETCH THE FILE · NOTHING WAS SAVED · TRY
AGAIN, with a ✕, since it reports what happened ([`BANDS.md`](BANDS.md)):
`saveThroughServer` calls back to the layout, as `download.ts` draws nothing. It
is drawn on THIS PHONE's page and on a paired computer's, so its words name
neither. A tab's failure says nothing of its own: the address it opens is the
answer. `tests/web/download.spec.ts` holds both ways, and the door case in
`tests/library-save-flow.e2e.ts` holds the band with SAVE A REPORT's fetch
aborted.

SAVE THIS LIBRARY ([`LIBRARY-FILE.md`](LIBRARY-FILE.md)) is a POST the page makes
itself, so nothing is taken over: it gathers the answer and saves it with the same
`saveBlob`. So does SAVE CLIP's MP4 on a computer ([`HIGHLIGHTS.md`](HIGHLIGHTS.md),
SAVE CLIP), which a tab never makes: there SAVE CLIP is a plain link to the MKV,
taken over as any `download` link is.

## Other sites

Server code fetches other sites as it does on a computer: a repository's
index, an extension, a catalogue's API. In a browser that fetch is held to
the cross-site rules, which most sites refuse, and carries none of the site's
cookies. So the server worker's `fetch` (`web/site-fetch.js`) sends:

- **this origin** (the app's own files) to the browser's fetch;
- **the engine's origin** to the engine (below);
- **any other site** to the leading tab, which sends it through the fetcher
  extension with the browser's cookies, in the engine's text frame;
- and, when the tab has **no fetcher**, to the browser's own fetch after all:
  a site that allows cross-site reads (a repository's index on GitHub's raw
  files does) still answers, and one that does not fails as a network error,
  as a computer with no network would.

**A cover the tab could not ask for is asked again.** A series' cover that
failed is not asked for again for a week ([`COVERS.md`](COVERS.md)), so that a
scan does not keep asking a site that refuses. Before c1327 the tab's own
refusal counted too: after an import with no fetcher, every cover whose site
refuses other pages failed, and installing the fetcher the next day changed
nothing for a week. Now a cover's fetch that _throws_ in a tab (no fetcher, or
no network) sets no week, and the next pass asks again; a site's status, a
picture that is not one, a timeout, an address that is not public and a
picture too big still do (`refusedByTab`, `src/lib/server/covers.ts`). A
cover on an OPDS server of the reader's own counts the same: a fetch that
throws on its way there (no fetcher, no network, the fetcher refusing the
reader's own network) costs it no week, and the server's status, its sign-in
refused and its 15 s still do (`ServerAway.timedOut`,
`src/lib/server/opds/client.ts`). THIS PHONE asks through the app's own
client, where a throw is the site's, so it counts there as on a server. Rows
an earlier build set this way still wait out their week: nothing clears them
when a fetcher first answers.

The headers go as they were given, so a video's host gets the `Referer` the source
asked for: a `Request` made in a browser drops that one, `Origin` and `Cookie`
without a word. (The fetcher sends the browser's own cookies whatever it is
asked.) An open range is asked a slice at a time, as the engine's is.

**A novel plugin's requests take another door**, `fetchForPlugin` in the same
file: never this origin or the engine's, never a private address, and never the
browser's own fetch ([`NOVELS.md`](NOVELS.md), "Its requests").

The tab keeps one connection to the fetcher for the engine and these
requests together (`fetcherConnection`). Finding the fetcher is a question
with a time limit (`connectFetcher`, `src/lib/web/fetcher-client.ts`), because
a browser without one never answers:

- **A browser that never had a fetcher waits 1.5 s.** Every reader without one
  pays it, at the first request to a site and again after each focus.
- **One whose fetcher has answered on this origin before waits up to 10 s**
  (a mark in localStorage, `tsundoku:fetcher-answered`). The hello comes back
  through the browser's own process, which is busy while the app starts:
  measured in Firefox on 2026-12-11, the same fetcher answered within 0.15 s on a
  first visit and in 0.3 to 2.2 s on the visits after it, awake, with the page's
  main thread never stalled for more than 0.15 s. Past the old fixed 1.5 s, the
  request went out as the browser's own and the site seemed to refuse it.
- **A fetcher that stays silent for the 10 s is gone**, and the mark with it: an
  uninstalled fetcher costs one long wait.
- **A hello after the 1.5 s still counts**, for as long as the long wait would
  have lasted: the requests after it use the fetcher, with no focus needed, and
  the next visit waits longer. The engine, told `off` meanwhile, starts at the
  next focus or visit.

A missing fetcher is remembered until the tab is focused again, so a screen of
site requests does not wait for the hello once per request.
`web/tests/install.e2e.ts` holds a hello back for 4 s in both browsers.

## Installing an extension

The same screens and the same server code as the self-hosted app (BROWSE →
EXTENSIONS, `src/lib/server/engine/extensions.ts`, doc/BROWSE.md), with
nothing of the machine's left in the path:

1. The repository's `repo.json` and index, and then the APK, are fetched by
   the server through the fetcher ("Other sites"). **No repository ships with
   the web edition** and none is suggested: the visitor adds their own.
2. The APK's signature is checked exactly as the self-hosted app checks it,
   both halves (APK Signature Scheme v2 over the APK's bytes, and the signer's
   certificate against the repository's key), with WebCrypto, which Node and
   browsers share (`apk-signature.ts`). A DSA signature, which WebCrypto lacks
   and no repository checked uses, is refused in the browser.
3. The APK is kept in the files database ("Files"), written beside and renamed
   as on a computer.
4. The engine in the tab loads it: dex2jar converts it inside CheerpJ, once,
   and keeps the converted jar under `/files/engine` (tsundoku-engine, "The
   browser target").

The extension's prebuilt `.jar` that some indexes list beside the APK would
skip the conversion (15-27 s per extension in Chromium, once), but the APK is
what is signed, and the jar is not: it is not used.

`web/tests/install.e2e.ts` runs the whole of it in Chromium with the real
engine and the development fetcher, against a local repository listing a
real extension signed by Keiyoushi's key: add the repository, install,
reload, still installed. `web/tests/browse.e2e.ts` goes on from there: the
extension's POPULAR through the engine, its covers drawn in the tab, and a
series opened, its preview on screen while the test still holds back the
source's episode list (the streamed answer, "How a request travels"); every
request to the extension's site is answered by the test with made-up pages.
`web/tests/read.e2e.ts` reads one of its chapters online to the end, in the
vertical strip a webtoon opens in, and finds it kept: the browsing record says
1 of 3 read across a reload, and HISTORY lists it (c1122).

## The engine

The extension engine (tsundoku-engine, doc/EXTENSION-ENGINE.md) runs in the
leading tab, in CheerpJ, a JVM compiled to WebAssembly, in a **dedicated
worker** of its own, so its start-up and its calls never hold the page's main
thread. Measured on 2026-11-25 with the spike's jars: CheerpJ 5.0 starts in a
worker in Chromium and Firefox (the runtime in about 1 s, the library in about
6 s), and a call from JavaScript into Java works there as in a page.

```
server worker: the engine client, unchanged
  │  fetch(ENGINE_URL + "/dalvik") — ENGINE_URL is http://engine.tsundoku.invalid
  ▼
web/engine-port.js: that origin's fetch goes over a MessagePort
  ▼
engine worker (web/engine-worker.js): BrowserEngine.handle(head, body)
  │  tsundoku-engine's own routing, no socket
  ▼  a source's request: BrowserTransport.fetchNative(head, body)
the leading tab (web/engine-start.js) → the fetcher extension → the site
```

- **One call into Java at a time.** CheerpJ refuses a call from JavaScript
  into Java while another is running ("Java code still running, check for a
  missing 'await'"), and a browse grid asks for its 32 covers at once. So
  `web/engine-queue.js` runs the calls one by one, a page's call (a list, a
  series, a chapter) before any waiting cover or video slice, covers and slices
  in turn, the slices of the stream started last first, a chapter being
  downloaded behind them all ([`DOWNLOADS.md`](DOWNLOADS.md), "In a tab"), and answers a call that throws with `ERR`,
  never stalling the rest. The cost is that the
  engine works one request at a time; doing several at once needs the engine
  to run them on Java threads of its own (c1139). tsundoku-engine has that
  half now (`BrowserEngine.submit`, which queues a call on a pool of the
  engine's own threads and answers it through a native `deliver`; its
  `doc/FORK.md`, "The browser target"), and this queue still sends one call
  into Java at a time: the client's half is still to do.
- **No second client.** The server code's engine client
  (`src/lib/server/engine/client.ts`) talks to `ENGINE_URL` as it always does.
  In the web edition that names an origin that exists nowhere, and the server
  worker's `fetch` sends that origin over a port to the engine's worker
  (`web/engine-port.js`); every other fetch is the browser's own.
- **One frame, both ways** (`web/engine-frame.js`): a request is
  `METHOD\nURL\nName: value…` plus a base64 body; an answer is
  `STATUS\nName: value…\n\nBASE64`, or `ERR <message>`. Text, because a
  string is what crosses CheerpJ's boundary cheaply and exactly. The app's
  calls into the engine and the engine's calls out to a site use the same
  frame, so tsundoku-engine's browser side is one encoder and one decoder.
- **The engine's state.** `off` (no engine jar in this build, or no fetcher),
  `starting`, `ready`, or `failed`. Off and failed fail a call at once, as an
  engine that is down does for the self-hosted app, so its screens say what
  they already say; starting holds a call (up to two minutes) until the engine
  is ready, so a source's page fills in rather than failing in the first
  seconds. The server worker holds calls the same way until the tab's first word
  on the engine. The app's questions about the engine itself (`/challenges`,
  `/capabilities`, `/webview`) are not held: they fail at once while it starts,
  so BROWSE draws without it. `<html data-web-engine>` carries the state in the
  tab that leads, and every tab knows it (`engineBoard`,
  `src/lib/web/engine-state.ts`, over a BroadcastChannel):
  [`BROWSE.md`](BROWSE.md), "While the engine starts".
- **When it starts.** The leading tab starts it once its server is up and a
  fetcher answers (the owner's choice, 2026-11-25: without a fetcher it could
  reach no site). A tab without one tries again when it is focused, so a fetcher
  installed meanwhile is noticed with no reload. A tab taking over the server
  starts its own engine.
- **Its jar.** `build:web` copies tsundoku-engine's slim browser jar from
  `TSUNDOKU_ENGINE_JAR` to `build-web/engine/engine-browser.jar`; without it
  the build has no engine, says so, and the library works without sources.
  CheerpJ reads a jar by byte ranges, which the browser's HTTP cache does not
  keep, so the service worker keeps the jar whole (with the shell's copy, so a
  new build brings a new jar) and cuts each range from it. A missing jar is
  never kept: a static host may answer it with the app's page.
- **CheerpJ** is loaded from its CDN (`cjrtnc.leaningtech.com/5.0`), as its
  free Community licence (one-person companies) requires: serving the runtime
  from anywhere else counts as self-hosting, which Community does not include
  (cheerpj.com/docs/licensing, read 2026-11-26). The same licence asks for "a
  'Built with CheerpJ' credit in your application", naming no place, link or
  logo. It is a row in SETTINGS › 07 — BROWSE, under EXTENSIONS: ENGINE ·
  BUILT WITH CHEERPJ, linking to cheerpj.com (`cheerpjRow`, a tab's only, not THIS PHONE's, which has no CheerpJ,
  c1135). The self-hosted app runs the engine as a JVM and shows none.
- **What the app adds to the contract** (tsundoku-engine's `doc/FORK.md`,
  "The browser target"):
  - **An extension's JavaScript runs in the browser.** Some extensions run a
    site's scripts through QuickJS, which is far too slow in CheerpJ (about
    20 s to create; one page script did not finish in ten minutes). The
    engine's browser target sends each script to
    `BrowserScripts.evaluateNative` instead, and the engine's worker runs it
    in a worker made from a `data:` URL (`web/script-sandbox.js`): an opaque
    origin, with none of the app's storage, cookies or fetcher, since the
    script is the site's code. One at a time, 30 s each, a script past the
    limit losing its worker. That page list then takes 2.5 s (3.3 s on the
    desktop engine).
  - **A fetch's final URL**: the relay adds `X-Tsundoku-Final-Url` when a
    redirect moved a fetch, and the engine shows OkHttp the redirect it would
    have followed itself.
  - **No FlareSolverr**: `cf-proxy-url` is dropped on the way to the engine
    (`engineHeaders` in `web/engine-port.js`): a site's check is the visitor's
    to pass in a tab of their own.
  - **Bounded video**: the engine answers a call whole, in memory, so a
    `/video/` call asks for a slice of 2 MB at most. An open range is answered
    with one, and a player asks again for the rest; a request with no range, or
    a longer bounded one, gets all of it, slice after slice
    ([`ANIME.md`](ANIME.md), "In a tab and on THIS PHONE").
- **Its storage.** CheerpJ's `/files/` is persistent (IndexedDB): the engine's
  data folder is `/files/engine`, so an extension converted once stays
  converted.

## The proof

Run on the workstation on 2026-11-25, in Chromium (Playwright's) and Firefox:

- The library screen rendered from tsundoku's own loaders: the empty library,
  GET STARTED 0 OF 7, the shelf counts, all read from a fresh database in OPFS
  that had climbed every migration in the browser.
- A form action wrote: `?/newShelf` through the relay, answered with the same
  `303` redirect as the Node server, in 34 ms (Chromium) and 49 ms (Firefox).
- **The real "+ NEW SHELF" form**, a plain POST with no `use:enhance`, created
  a shelf and landed on it.
- The shelf was still there after a reload, and after closing the browser and
  opening it again.
- The tab was ready (server worker started, database open) 1.2 s after opening
  on a later visit in Chromium, 2.1 s in Firefox; a first visit, with its one
  reload and every migration, about 4.4 s.
- The server was 6.9 MB of JavaScript, 2.0 MB gzipped, unminified. Minified
  since c1116: 5.3 MB, 1.47 MB gzipped, beside the 11 MB client the
  self-hosted build already serves.

## What the proof found, and what is still open

Found and handled in the proof:

1. **A first visit is not controlled by the service worker** until it loads
   again, so `boot.js` reloads once.
2. **SvelteKit's client must wait for the server.** Its shell starts the client
   from an inline script; the adapter turns that script into a function
   `boot.js` calls once the server worker is ready, keeping the script element
   it looks itself up by. The adapter refuses to build if the shell ever stops
   matching, rather than ship a page that never starts.
3. **A plain form post is a navigation.** The service worker answers
   navigations with the shell, so a POST navigation goes to the server through
   the page that sent it (still open while it is pending). Its answer must be
   a redirect; an action that answers with a page is sent back to the page's
   address, its result lost. Ten POST forms in seven files posted without
   `use:enhance`; since c1116 all of them use it ("Forms", above).
4. **The relay's own files are static.** `/boot.js` handed to the page it is
   meant to start would wait for ever.

What is still open is in [`PARITY.md`](PARITY.md), feature by feature. Two facts
under it:

- **Processes.** `child_process` (ffmpeg, OCR, starting the engine) has no
  browser equivalent; an episode is kept with mediabunny instead of ffmpeg
  ([`ANIME.md`](ANIME.md), "Downloading"), and a clip, of a kept episode or,
  online, of a stream, is its packets copied by mediabunny from the key frame
  before MARK IN, where a computer's ffmpeg cuts on the frame
  ([`HIGHLIGHTS.md`](HIGHLIGHTS.md), "In a tab"); the engine and the novel plugins run in the tab
  ([`NOVELS.md`](NOVELS.md), "The browser host").
- **No server-rendered HTML.** Every page is the shell, then its data. Layout
  is CSS media queries, so the first paint is still right for the device.

## The thin path, and what is not there yet

**The thin path works** (2026-11-26, c1116–c1123), in Chromium and Firefox,
with no server anywhere: the app opens in a tab, keeps its library in the
browser, installs an extension from a repository through the fetcher, browses
and searches a source through the engine in CheerpJ, opens a series, reads a
chapter online to its end, and adds the series to the library, where it is
after a reload with CONTINUE. After that first ADD the browser is asked to
keep the library (Firefox by the `Keep-Ask` band, Chrome and Edge silently;
`src/lib/components/web/KeepAsk.svelte`). `web/tests/read.e2e.ts` walks the
whole of it in both browsers against a made-up site ("Testing").

**What the web build does not do yet is [`PARITY.md`](PARITY.md)'s table**, one row a
feature, each gap with its reason and its card.

## Measuring

Where the web edition's time goes is measured, not guessed (c1134). An opt-in
log, `web/timing.js`, is off unless the browser's `localStorage` has
`tsundoku-timing` set to `"1"`; it then keeps, in the leading tab, as
`window.__tsundokuTimings`:

| kind      | what                                                                                                                                               | from                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `request` | an app request, service worker to server and back; `waited`, a picture held in the server worker                                                   | `web/boot.js`                                  |
| `call`    | a call into the engine: `waited` (queued), `ran`, and where `ran` went: `java`, `fetching` and `fetches`, `scripting` and `scripts`, `jar` (below) | `web/engine-queue.js`, `web/engine-profile.js` |
| `start`   | the engine's start: `runtime`, `library`, `started` (ms since its worker began), `state`, `jar`, the reads during it, and `cold`                   | `web/engine-worker.js`                         |
| `site`    | one of the engine's fetches through the fetcher                                                                                                    | `web/engine-start.js`                          |

**Where a call's `ran` goes** (`web/engine-profile.js`, kept in the engine's
worker). Java waits in one of two natives whenever it leaves CheerpJ:
`fetchNative`, a request through the tab and the fetcher, and
`evaluateNative`, an extension's script in the sandbox. The worker sees each
begin and end, so a call's record says:

- `fetching`: ms with at least one fetch outstanding, and `fetches`, how many
  the call began. Fetches at once are one wait (the union of their times, not
  the sum), since an extension can fetch on several Java threads at once.
- `scripting`: ms with a script outstanding and no fetch, and `scripts`. A
  script run while a fetch waits counts as the fetch's, so the three parts add
  up to `ran`.
- `java`: `ran − fetching − scripting`, never below 0. That is everything
  else, all together: the extension's own code, Jsoup, regular expressions,
  JSON (kotlinx.serialization, Gson), OkHttp's plumbing above the transport,
  and class loading's CPU. JavaScript cannot divide it further: from
  the worker, a call into Java is one wait between the call and its answer,
  broken only by the natives. A sampling profile of the engine's worker can,
  or timers on the Java side (below).
- `jar`: `{ reads, bytes, ms }`, the jar's range reads the call began, from the
  worker's Resource Timing: class loading's input, which is inside `java`. A
  call whose classes are all loaded reads nothing.

A native carries no call's id, so the split rests on one call into Java at a
time, which is what the queue does. A call that overlapped another (once the
queue sends several, above) is recorded with `concurrent: true` and no split,
rather than with a number that is wrong. The `start` record's `cold` is true
when the tab, before it first asked for the jar, found none kept by the
service worker, so this is the first engine started in this browser, or since
its kept jars were cleared. It is decided in the tab (`web/engine-start.js`),
before its own check that the build has a jar, since that check asks for a
range and the service worker keeps the whole jar the moment it is asked for; a
later start in the same tab is warm. The tab cannot name the serving build's
cache, so a jar kept by any build counts: a new build's first start reads as
warm while the old build's jar is still kept. Converted extensions, kept under
`/files/engine`, are not part of the test either. Whether the browser's cache
held CheerpJ's runtime is not known: the CDN's answers carry no sizes to a
page. The log is off by default, and off, the worker wraps nothing, observes
nothing and posts nothing.

Paths only, never a query (a search or a token can be private), and nothing
leaves the browser. To take one by hand, in the console:

```js
localStorage.setItem('tsundoku-timing', '1');
location.reload();
// … browse, open, read …
copy(JSON.stringify(__tsundokuTimings));
```

**What it found on 2026-11-26** (Chromium and Firefox, a warm visit, Weeb
Central; the whole write-up is on c1134):

- Java in CheerpJ is the floor: about 5 s for every page of a site an
  extension parses (a POPULAR page, a series and its chapter list), the same
  in both browsers. Covers are cheap (about 100–200 ms each through the
  engine). The engine starts again on every visit, about 8 s after the app.
- READ from a source took minutes on a long series (3.5 min for 1,199
  chapters): `rememberAtSource` wrote each chapter in its own commit, and in
  the tab every commit is a write to OPFS (about 30 ms each). One transaction
  made it 0.17 s, and READ to the first page 7.8 s. Other loops that write
  outside a transaction cost the same way; see c1134.

**Where a call's time goes (c1387): not measured yet.** The split above is
built, and the numbers are still to take: the box it was built on has no
engine jar, so nothing in it ran Java in CheerpJ. Two steps fill it, each in
Chromium and Firefox, cold and warm:

1. **The walk**, `web/tests/engine-profile.e2e.ts`, with the jar
   (`TSUNDOKU_ENGINE_JAR`, "Testing"): a source's POPULAR, a series and its
   chapter list, a chapter's pages and its first page, against the made-up
   site, twice. Cold: after the extension is installed, the service worker's
   kept jar is deleted, so the walk's engine is the build's first start in
   that browser, fetching and keeping the jar again, while the converted
   extension (`/files/engine`) and CheerpJ's runtime in the browser's HTTP
   cache stay warm. Warm: the next visit, everything kept. So the two compare
   a reader's first visit after installing an extension with every visit after
   it; a browser's very first start is not in the walk (it is the run's first
   document, before the install, whose log the walk does not read), nor is an
   extension's conversion. It attaches every record and a table per browser
   and visit (one row a call: the step, `waited`, `ran`, `java`, `fetching`
   and `fetches`, `scripting` and `scripts`, the jar's reads, bytes and ms;
   and the start's steps and reads), and **time to first page**, from the
   press on ▶ READ to the first page's image decoded: the number a change to
   the engine's speed is measured by, before and after.
2. **By hand, on Weeb Central**, with the console snippet above: the same
   path on a real source, which the made-up site's small pages cannot stand
   for. Name the source, never a series' title, id or page: this repository is
   public.

The table goes here, beside the 2026-11-26 numbers: per browser, cold and
warm, per step, the median `java`, `fetching`, `scripting` and jar reads, and
the start's `runtime`, `library` and `started`.

**What `java` is made of** needs a sampling profile of the engine's worker, by
hand, in each browser: Chromium's DevTools (Performance, with the worker's
thread) or the Firefox Profiler, recording one chapter's page list warm. It
must answer, in this order:

- Do CheerpJ's compiled functions carry Java's class and method names in the
  profile? Nothing written says so; it is to be seen. If they do not, the
  library split needs timers on the Java side, which are tsundoku-engine's.
- Of `java`, what share is under `org.jsoup`, `java.util.regex`,
  `kotlinx.serialization` or Gson, `okhttp3` and `okio`, the extension's own
  package, and CheerpJ itself (its class loader, compiling a method on first
  use)?
- Does the share change between cold and warm, that is, how much of a cold
  call is loading and compiling classes rather than running them?

**Handing the hot library calls to the browser** (the card's second step) is
tsundoku-engine's work, and waits on that profile naming a library. CheerpJ's
`natives` option implements Java methods declared `native` ("In Java, native
methods are marked by the `native` keyword in their declaration", and the
function is named `Java_<fully-qualified-class-name>_<method-name>`:
cheerpj.com/docs/guides/implementing-native-methods, read 2026-12-17); nothing
there says it can replace a method that is not. So each replacement is:

- **A Java class that declares the native and routes the library's entry point
  to it**: for Jsoup, a `Jsoup.parse` (or `Parser`) whose body calls a
  `static native String parseNative(String html, String baseUri)` that the
  engine's worker answers with the browser's `DOMParser`, the tree crossing
  back as text Jsoup can build its `Document` from; for regular expressions,
  `java.util.regex.Pattern` and `Matcher` methods that call a native on the
  browser's `RegExp`, only for patterns that mean the same in both.
- **In the slim jar in the library's place**, the way the browser target's
  `ConnectInterceptor` and `QuickJs` replace OkHttp's and AndroidCompat's: its
  inputs are read with that module's classes first, and the first copy of a
  name wins (tsundoku-engine's `doc/FORK.md`, "The slim jar").
- **A parity spec against the JVM**: the same pages from the test repository's
  extensions parsed by the desktop engine and by the replacement, the answers
  compared whole, before any extension sees it.
- **For regular expressions, the semantic gaps first.** What Java's `Pattern`
  has that `RegExp` does not, or means otherwise (docs.oracle.com, Java 21's
  `Pattern`, and MDN's regular expression cheatsheet, both read 2026-12-17):
  possessive quantifiers (`X*+`) and atomic groups (`(?>X)`); `\G`, the end of
  the previous match; `\Q…\E` quoting; class union (`[a-d[m-p]]`) and
  intersection (`[a-z&&[def]]`); `\p{Alpha}` and the other POSIX classes, which
  are US-ASCII only, and `\p{javaLowerCase}`; embedded flags such as `(?i)`
  anywhere in a pattern, taking effect where they stand (`RegExp` has only
  `(?ims:…)` around a group); `$`, which in Java also matches before a final
  line terminator; `.`, whose line terminators in Java include `\u0085`; and
  `\R`, `\X`, `\h`, `\v`, `\N{name}`, `\x{h…h}`. Still to read from the
  `Matcher` and `String` documentation before any pattern goes over:
  lookbehind's limits on each side, `Matcher.region`, `lookingAt` and
  `hitEnd`, and the replacement string's syntax (`$1`, `${name}`). A pattern
  that uses any of these stays in Java.

The Java half would be written down in tsundoku-engine's `doc/FORK.md`, "The
browser target", beside the two natives it already has.

**Keeping what survives a visit** (the card's third step) waits on the
profile too. Each lever, and what the numbers must show for it to be worth it:

- **The jar** is already kept whole by the service worker, which cuts each
  range from it ("Its jar", above). If a warm start's `jar.ms` is still large,
  the cost is CheerpJ reading and opening the jar, not the network, and the
  lever is a smaller jar (tsundoku-engine's slim jar), not another cache.
- **Converted extensions** are already kept under `/files/engine`. A cold first
  call to an extension carries its conversion; skipping it is tsundoku-engine's
  prebuilt extension jars (its `doc/FORK.md`, "Not done yet").
- **CheerpJ's runtime** comes from its CDN, as the Community licence requires
  ("Serving the CheerpJ runtime from anywhere other than the CheerpJ CDN counts
  as self-hosting", cheerpj.com/docs/licensing, read 2026-12-17). Worth asking
  about only if a warm start's `runtime` step is mostly fetching it; keeping it
  in the app's own cache could count as self-hosting, which is the owner's
  decision, not code. `cheerpjInit`'s `preloadResources` (a list of the
  runtime's files, taken with `cjGetRuntimeResources()`, fetched early from
  the CDN and kept by the browser's cache) stays within the licence, and is
  worth trying if the `runtime` step waits on many small fetches.
- **The engine's warm state** (classes loaded and compiled, `initApplication`
  done): CheerpJ 5.0's documentation offers no way to keep it. The 25 options
  `cheerpjInit` documents (read 2026-12-17) have none that snapshots the JVM or
  its compiled code; the only thing kept across visits is the runtime's files,
  in the browser's cache. So the `library` and `started` steps are paid on
  every visit, whatever the profile says, until CheerpJ offers one.

**Commits, then (c1148).** What a write costs in the tab is the number of
commits, so a loop writes in one transaction. Found with a probe over the
whole unit suite that recorded every write made outside a transaction by its
call site; the loops it found (a source series' chapters, AniList's batch of
comics' relations, a series' progress queued per season) are one transaction
each now, and a browser's check-in, on every page, is one commit instead of
two. `tests/commits-db.spec.ts` holds it with `tests/helpers/commits.ts`,
which counts commits: opening or adding a series from a source commits as
often for 400 chapters as for 10 (without the fix: 402 against 12).

The journal mode was measured too, in a Chromium and a Firefox worker on the
same OPFS pool: WAL is refused (SQLite keeps DELETE), a commit on a small
database costs 5–10 ms in Chromium and 2–3 ms in Firefox, and TRUNCATE or
PERSIST made no difference beyond the noise over three runs. MEMORY was
faster, and is ruled out: a tab closed mid-commit could leave the library
corrupt. So the setting stays, and the count is what is watched.

## Deploying

The edition is served at **https://tsundoku.lt** from the VPS, as static files:
the app's server runs in each visitor's own tab, so the host only hands out
the build (card c1199, 2026-11-30).

**A deploy is the owner's call, every time.** `.github/workflows/web.yml` runs
only when dispatched (`gh workflow run web.yml`, or Actions › web › Run
workflow), never on a push: it publishes to everyone who opens tsundoku.lt.
It:

1. builds tsundoku-engine's slim browser jar from the ref asked for
   (`-f engine_ref=<sha>`, `main` by default) with that repository's own
   `scripts/test.sh :browser:slimJar` and JDK 21 container, since the
   engine's CI keeps the jar only as an expiring artifact another repository
   can't read;
2. builds `yarn run build:web` with `TSUNDOKU_ENGINE_JAR` pointing at it
   (and `TSUNDOKU_TOKEN` / `TSUNDOKU_LOGIN` set, to prove the build ignores
   them), and checks the shell, `boot.js`, the service worker and the jar
   are there; the run's summary names both commits. The cloud services'
   public OAuth values come from the repository's variables
   (`vars.TSUNDOKU_GOOGLE_CLIENT_ID` and the other four; a service whose
   variables aren't set isn't offered, [`WEB-CLOUD.md`](WEB-CLOUD.md),
   "Configuration");
3. rsyncs `build-web/` to `public/` with `--delete-delay --delay-updates`, so
   a visitor mid-deploy gets one build or the other, and reads
   https://tsundoku.lt/boot.js back.

Removing the old build's files at the end is safe: an open tab keeps the
build it runs in its own cache until it moves ("A new build").

**The server's side** is in the homelab repository on the VPS
(`caddy/Caddyfile`, `caddy/README.md`):

- **The key.** `WEB_DEPLOY_KEY` (a repository secret) is used for nothing
  else, and `~/.ssh/authorized_keys` forces it through
  `rrsync -wo /home/masshiro/sites/tsundoku-web`: it writes that folder and
  can't open a shell or read anything. The destination is always `public/`,
  never a bare `host:`. It is the website's server, so the host key, the
  target and the port are the website's secrets (`doc/WEBSITE.md`, "Deploy").
- **The site block.** `tsundoku.lt` serves `/srv/sites/tsundoku-web/public`
  (the folder mounted read-only), `_app/immutable/` cached for a year and
  everything else revalidated (`index.html`, `boot.js`, the workers, the
  engine jar and `_app/version.json` are how a tab learns of a new build),
  a deep link answered with `index.html` (`try_files`), and
  `www.tsundoku.lt` redirected. It is not the website's `static_site`
  snippet: that CSP would stop the edition, which runs WebAssembly, workers
  (one from a `data:` URL, `web/script-sandbox.js`) and CheerpJ from its CDN.
  Its own policy is below; **tsundoku.lt does not send it yet** (card c1202
  waits on the owner's change to the site block).

### The Content-Security-Policy

Three policies, fitted to what the edition loads and measured against it (card
c1202): **the page's**, sent with every file but two; **the engine
worker's**, sent with `/engine-worker.js` alone; and **the plugin box's**, sent
with `/plugin-frame.html` alone, where novel plugins run
([`NOVELS.md`](NOVELS.md), "The browser host"). Those two are the places that
need `eval`. A worker takes the policy its own script was answered
with, and one made from a `blob:` its maker's, so the split holds: the shell,
the service worker and the server worker run without `eval`, and CheerpJ and
the plugins run with it. They live in
`web/tests/csp-server.ts` (`CSP`, `ENGINE_CSP`, `FRAME_CSP`), which the tests send, and
`web/tests/csp.e2e.ts` checks that this section quotes them exactly.

**What tsundoku.lt is to send**, in the site block (`caddy/Caddyfile` in the
homelab repository), beside its two headers:

```
	@engine path /engine-worker.js
	header @engine Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' https://cjrtnc.leaningtech.com; connect-src 'self' https://cjrtnc.leaningtech.com; worker-src data:"
	@plugins path /plugin-frame.html
	header @plugins Content-Security-Policy "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; frame-ancestors 'self'"
	@page not path /engine-worker.js /plugin-frame.html
	header @page Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://apis.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; font-src 'self' data:; connect-src 'self' https: data:; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' https://docs.google.com; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
```

**No `X-Frame-Options: DENY`** may be sent with `/plugin-frame.html`, by these
lines or by the block's own two headers: the app frames that page itself, and
with it every novel source fails with `The page novel sources run in did not
open`. `frame-ancestors` above says who may.

The three matchers exclude each other, so no header depends on the order
Caddy runs them in, and `not path` reaches a deep link that `try_files`
answers with the shell.

**The page's policy, source by source:**

| Directive         | Allows                      | Because                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-src`     | `'self'`                    | Anything not named below comes from tsundoku.lt or not at all.                                                                                                                                                                                                                                                                                                                                                         |
| `script-src`      | `'self'`                    | The shell's `boot.js`, the app's chunks, the service worker and the server worker.                                                                                                                                                                                                                                                                                                                                     |
|                   | `'unsafe-inline'`           | The shell's five inline scripts: the theme and the starting screen's (`web/start.js`), SvelteKit's start, and two of `src/app.html`'s. Two change with every build (the build's version, SvelteKit's start), so no hash in a host's fixed header can name them (below, "What it does not cover").                                                                                                                      |
|                   | `'wasm-unsafe-eval'`        | SQLite's WebAssembly in the server worker.                                                                                                                                                                                                                                                                                                                                                                             |
|                   | `https://apis.google.com`   | Google's picker (`apis.google.com/js/api.js`, and the modules it loads from there), for Google Drive ([`WEB-CLOUD.md`](WEB-CLOUD.md)).                                                                                                                                                                                                                                                                                 |
| `style-src`       | `'self' 'unsafe-inline'`    | The app's stylesheets; the starting screen's `<style>` and the `style` attributes Svelte writes.                                                                                                                                                                                                                                                                                                                       |
| `img-src`         | `'self' blob: data: https:` | Covers, pages and icons from the in-tab server; pictures handed over as blobs; small pictures inlined; and catalogues' pictures drawn straight from their hosts: AniList's covers on the links screen (`src/routes/links/+page.svelte`, `coverUrl`), and TMDB's backdrop on a film's stage once a TMDB key is set. Not a list, for `connect-src`'s reason: it would miss the next catalogue; a picture runs no script. |
| `font-src`        | `'self' data:`              | Plex from the app; the build inlines IBM Plex Sans JP's subsets into the stylesheet as `data:` fonts.                                                                                                                                                                                                                                                                                                                  |
| `connect-src`     | `'self' https: data:`       | The server worker reads another site straight from the browser when no fetcher answers ("Other sites", `web/site-fetch.js`): any repository, a catalogue (AniList), Google Drive, Dropbox, OneDrive and their download addresses. It cannot be a list. It also fetches `data:` addresses.                                                                                                                              |
| `media-src`       | `'self' blob:`              | An episode. Its video, sound and subtitles all come from the in-tab server, never from a host; hls.js plays a playlist by attaching a `blob:` the page made.                                                                                                                                                                                                                                                           |
| `worker-src`      | `'self' blob:`              | The service worker, the server worker and the engine worker; `boot.js` asks whether module workers are understood with an empty `blob:` worker. Without `blob:` the start still works (the browser reads the option before it refuses), but Chromium refuses and logs it on every start, which would bury real refusals while the policy is report-only.                                                               |
| `frame-src`       | `'self'`                    | The box novel plugins run in (`/plugin-frame.html`), which has a policy of its own.                                                                                                                                                                                                                                                                                                                                    |
|                   | `https://docs.google.com`   | Google's picker draws in its frame.                                                                                                                                                                                                                                                                                                                                                                                    |
| `manifest-src`    | `'self'`                    | The web app manifest.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `object-src`      | `'none'`                    | Nothing embeds a plugin.                                                                                                                                                                                                                                                                                                                                                                                               |
| `base-uri`        | `'none'`                    | No `<base>`.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `form-action`     | `'self'`                    | Every form posts to the in-tab server.                                                                                                                                                                                                                                                                                                                                                                                 |
| `frame-ancestors` | `'none'`                    | Nobody frames the edition.                                                                                                                                                                                                                                                                                                                                                                                             |

**The engine worker's**: `script-src` `'self'`, CheerpJ's CDN
(`https://cjrtnc.leaningtech.com`, its loader by `importScripts`),
`'wasm-unsafe-eval'` and `'unsafe-eval'`, for two reasons: CheerpJ compiles
the engine's Java to JavaScript as it runs (`new Function`, measured in
`cj3.js`), and the script sandbox (`web/script-sandbox.js`) runs an
extension's script with `eval` in a `data:` worker the engine worker makes,
which takes this policy. `connect-src` `'self'` (the jar) and the CDN (its
runtime); `worker-src data:` for the sandbox. The sandbox keeps its opaque
origin (`self.origin` is `null`), so the extension's script still reaches
nothing of tsundoku.lt's.

**The plugin box's**: `default-src 'none'`, so nothing made in it may connect
anywhere, whatever it tries (`fetch`, a socket, `import()`, a worker of its
own); `script-src` `'unsafe-inline'` for the page's one script, `blob:` for the
worker it makes, and `'unsafe-eval'`, with which that worker compiles the
plugin; `worker-src blob:`; and `frame-ancestors 'self'`. The page carries the
same rules, but the last, in a `<meta>` of its own, and that is what holds
today, on every host: this header only says who may frame it. It needs a line
of its own because the page's policy would refuse it twice, with
`frame-ancestors 'none'` and with no `'unsafe-eval'`.

**A policy reaches a returning tab with the next build.** The service worker
answers every screen with its own copy of the shell, kept with the headers it
was fetched with, and fetches the shell again only for a new build ("A new
build"). So a header added, changed or taken back reaches a first visit at
once, and a returning visitor with the next deploy of the edition; a bad
policy is not undone by taking the header off alone. That is why it goes
report-only first.

**What the owner does** (card c1202, `Action needed`):

1. Put the six lines above in the site block with
   `Content-Security-Policy-Report-Only` in place of each
   `Content-Security-Policy`, and `docker compose up -d --build` in
   `~/projects/caddy`, as for c1199.
2. Deploy the edition (`gh workflow run web.yml`), so returning tabs fetch the
   shell with it, and use it: open it in Chrome and Firefox, browse and read a
   source, open a cloud service. Each browser's console names every report
   ("[Report Only] Refused to …").
3. With nothing reported, change the three to `Content-Security-Policy`, reload
   Caddy, deploy the edition once more, and check `curl -sI
https://tsundoku.lt/ | grep -i content-security` and the same for
   `/engine-worker.js`.

**How the policy was fitted.** `web/tests/csp-server.ts` serves `build-web/`
as `web/serve.js` does, with a policy on every answer, and keeps every report
the browsers post (`report-uri`). The whole web suite was run against it, the
engine's jar in the build and the development fetcher built, so install,
browse and read went through CheerpJ from its CDN:

```
node web/tests/csp-server.ts --port 4185 --mode report-only --log reports.jsonl &
PLAYWRIGHT_NO_SERVER=1 TSUNDOKU_ENGINE_JAR=<the jar> yarn run test:web
```

The first run sent a strict policy, report-only (no inline code, no `eval`,
no `blob:` worker, no data fonts, connections to the app and CheerpJ only).
Every source above that is not in it, but `img-src`'s `https:` (below), came from a report of that run: the
five inline scripts, the inline style and attribute, the `blob:` worker, the
`data:` fonts, `new Function` in `cj3.js` in the engine worker (17,303 reports
in Firefox), the server worker's straight reads (AniList, Drive, Dropbox,
OneDrive, `data:`), and Google's picker script.

**Chromium posts fewer reports than it refuses.** It posted none for a worker,
and none from a page the service worker controls, which after a first visit's
first moments is every page (measured with a picture from a host the policy
does not name: Chromium refused it and fired the page's
`securitypolicyviolation` event, and posted nothing; Firefox did all three).
So the workers' needs are Firefox's reports, and Chromium's say is that the
suite passes under the enforced policies. On tsundoku.lt the console is where
Chromium's refusals show, report-only or not.

Then the same suite ran with these two policies, report-only and then
enforced, in Chromium and Firefox: report-only, three reports, all Firefox's
server worker reading the test's own repository over plain `http://127.0.0.1`
(the no-fetcher fallback, which tsundoku.lt, on `https:`, refuses as mixed
content anyway); enforced, none, and install, browse and read, the cloud
services and the rest passed in both browsers.

**Read from the code, not measured: the links screen and a film's stage.** No
web spec visits `/links`, so the runs above never drew AniList's covers there,
and the first policy refused them (review, round 1); `https:` in `img-src` was
added by reading what the screens draw, with a sweep of every `<img>`,
`new Image()` and CSS `url()` that takes an address from a variable
(`src/routes`, `src/lib/components`): only `/links`' covers and the film
stage's TMDB backdrop come straight from another host; OPDS covers, a move's
candidates, pages and thumbnails go through `/api/…`, and the player's
pictures go through the in-tab server too. `web/tests/csp.e2e.ts` draws a picture from
each of the two hosts under the policy.

**Not measured here**, and so the first thing to read in the reports once the
site block sends it: **what Google, Dropbox and Microsoft load in fact.** The
cloud specs stand in for them under their real host names, but they cannot
know what Google's real picker script loads after `api.js` (the
`apis.google.com` and `docs.google.com` sources follow Google's own picker),
and OneDrive's download addresses are made up there (they are `https:`, which
the policy allows whatever their host). `web/tests/new-build.e2e.ts` serves
its own two builds and runs without a policy.

**What it does not cover:**

- **`'unsafe-inline'` scripts.** The shell's inline scripts could become
  files, or the build could write their hashes where the host reads them;
  either is a change to the adapter (`web/adapter.js`), not to the host, and
  its own card.
- **`connect-src` is open to `https:`.** A list would break the server
  worker's straight reads of a repository or a catalogue nobody listed.
- **Answers the in-tab server gives a navigation** (a form posted without
  script, an `/api/` address opened as a file) are made in the tab, not by
  the host, and carry no policy.

## Starting, and when it cannot

What a tab shows from the first byte until the app opens, and in place of the
app when it cannot start (handoff `web-edition-start`, its Start-, Fail- and
Takeover boards; built in card c1128). The pieces:

- **`web/start.js`**: the screen's markup and CSS (Tsumiko's included,
  "Tsumiko" below), the two scripts the shell runs before its first paint, and
  the rules (where a start is, what a failure was). The adapter puts the
  screen into `index.html` (`paintTheStart`, after `holdTheStart`); `boot.js`
  imports the rest, and the build bundles it into `boot.js`.
- **`web/boot.js`** moves the screen on as each step really finishes, draws a
  failure in its place, and takes it away once the app has drawn.
- **`web/worker.js`** says when the server's code has loaded and when the
  library is open, and what it lacks if it cannot open it.

The screen is plain HTML and CSS: none of the app's code has loaded when it
is painted. It reads the app's own tokens, which are there before the first
paint because the shell links the app's stylesheets, and it draws the
library's own frame, so the app opens over it with nothing moving: the
desktop's sidebar and its wordmark at 17px, or the top bar's left cell with
the wordmark (no 積ん読 on a phone, as the library), the header's height
(`--header-h`), the section label, and the header's rule exactly as
`NavLine` draws it. No spinner.

### The starting screen

**The theme is set before anything is drawn.** The shell's first script
(`themeBeforePaint`) reads the app's own record of it, `tsundoku.theme` in
localStorage, else the `tsundoku_theme` cookie, and sets `data-theme` on
`<html>`.

**So is the language** ([`I18N.md`](I18N.md), "Which language a device
reads"). The screens' words are messages like every other word
(`web_start_*` in `messages/`). The adapter reads every language's file at
build time (`startWordsOf`) and the shell carries them as one inert
`<script type="application/json" id="web-start-words">` in `<head>`. The
script after the markup picks the tab's language before the first paint,
with its own copy of `tabLocale`'s rule (`startLocale`: the `tsundoku_lang`
cookie that SETTINGS › DEVICES writes, then the first of
`navigator.languages` that is one of ours, its whole tag then its base, then
English), sets `<html lang>`, puts the markup's words into that language
(`relabelStart`: the prose, the steps, Tsumiko's lines) and hands
`drawStart` the same words. `boot.js` asks the real `tabLocale` and hands its
pick's words to `drawStart`, `failScreen` and `drawFailure`, so the copy and
the rule meet in one place; `tests/web/start.spec.ts` runs both over one
table of cookies and languages. A could-not-start screen is therefore in the
tab's language too, but for the unknown failure's report (`At: …`, the
error, the browser, the build), which stays English in every language: it is
the text to send with a bug report, beside the browser's own English error.
Its label, WHAT IT SAID, is translated. The parts a browser too old lacks
keep the web platform's names (`MISSING · WEB LOCKS`, `FALTANDO · WEB
LOCKS`), and every READ MORE link leads to this document, in English.
Without words (a shell painted with `{ build }` alone), the screen stays in
the English it is built in (`START_WORDS`, `FAIL_WORDS`), which the unit
spec holds equal to `messages/en.json`.

**The rule fills one step at a time**, a quarter for each, as each really
finishes. It is never animated or guessed:

| Step                   | Finished when                                                         | Told by                                    |
| ---------------------- | --------------------------------------------------------------------- | ------------------------------------------ |
| 01 GETTING READY       | the service worker is active (before the first visit's reload)        | `boot.js`                                  |
| 02 STARTING            | the server worker's code has loaded (its module runs at all)          | the server worker, `tsundoku-step` server  |
| 03 OPENING THE LIBRARY | SQLite has loaded and its OPFS pool is open                           | the server worker, `tsundoku-step` library |
| 04 SETTING IT UP       | the server has started, which on a first visit climbs every migration | the server worker, `tsundoku-ready`        |

A tab that does not lead (another tab's server answers it) has nothing more
of its own to start once step 1 is done, and fills the rule at once.

**A later visit** shows only the bar and `00 — STARTING · OPENING THE
LIBRARY`, whatever the step; it is over in a second or two.

**A first visit** is one where the library has never opened in this browser:
`tsundoku.web.opened` in localStorage, set when the app opens, is missing.
It lives beside the library's storage, so clearing the site's data clears
both and the next visit is a first visit again. A first visit:

- says `00 — FIRST VISIT` from the first paint, with the step under way on
  the right (`GETTING READY`);
- after 1.5 s adds "A library that lives in this browser.", the line under
  it, and the four steps, each marked DONE, NOW or not yet, and the right
  side becomes `2 OF 4 · STARTING`. A start that ends sooner never shows them;
- **carries the same picture over its reload.** The step reached and when the
  start began are kept in sessionStorage (`tsundoku.web.start`); the shell's
  second script (`startView` and `drawStart`, inlined after the screen's
  markup) draws from them before the page after the reload is painted, so the
  rule, the label and the steps are where they were, and the 1.5 s counts
  from the first page. The reload is not a step. There is not always one:
  the service worker claims the tab when it activates, and when that happens
  before `boot.js` looks, the tab is already controlled.

The session record is dropped when the app opens or a start fails, so a later
reload starts afresh.

**The app opens in place.** The screen is a fixed layer over the page, and
the app mounts under it as before (its client's start is held until
`boot.js` calls it). Once the app has drawn its first screen, `boot.js`
removes the layer in the next frame, so the first frame without it is the
app's. The test checks that the wordmark is where the screen had it, on a
desktop and on a phone. An error before the app draws anything is a failure
to start, shown like any other.

`data-web-boot` on `<html>` keeps its values (`registering`, `reloading`,
`starting the server`, `ready`, `failed`), which the browser tests wait on.
The screen itself, `#web-start`, carries `data-step` (steps done),
`data-first`, `data-revealed` and, once a start fails, `data-failed` (the
kind).

### Could not start

One screen per reason, drawn in place of the starting line under the same
bar, with no rule (nothing is under way): what happened, what to do, one
primary action, one way to read more (the sections below), and the reason in
mono at the foot. `classify` in `web/start.js` tells them apart from what
actually failed:

| Reason               | Told by                                                                                                                                                                          | Foot                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| A plain-http address | `isSecureContext` false (any address but https or localhost), checked first                                                                                                      | `PLAIN HTTP · NOT A SECURE ADDRESS`             |
| A private window     | Firefox with no `navigator.serviceWorker`                                                                                                                                        | `FIREFOX · PRIVATE WINDOW · NO SERVICE WORKERS` |
| Storage turned off   | a `SecurityError` or `NotAllowedError` from OPFS (`navigator.storage.getDirectory()`, tried first), from registering the service worker, or from the server worker's SQLite pool | `SITE DATA BLOCKED`                             |
| A browser too old    | a part missing, found before starting (service workers outside Firefox, module workers, Web Locks, OPFS) or by the server worker (synchronous file access)                       | `MISSING · ` and each part                      |
| Something else       | anything else                                                                                                                                                                    | `NOTHING IN THE LIBRARY WAS CHANGED`            |

The server worker posts the error's name and what it lacks beside its text,
so a refusal inside it is told apart as well as one in the page. The last
screen carries the error's text, selectable, under WHAT IT SAID with COPY:
where the start was (`At: starting the server`), the error as the browser
printed it, and the browser, its system and the build (`Firefox 133 · Linux ·
tsundoku 2026.11.25`). TRY AGAIN reloads the page.

COPY and COPY THE ADDRESS copy as every COPY in the app does (`copyText`,
`src/lib/clipboard.ts`, which `web/boot.js` imports): on a plain-http address,
where `navigator.clipboard` is undefined, through a hidden text area and
`execCommand('copy')`, and they say COPIED only for a copy that took (a
refused `execCommand` says nothing).

A plain-http address other than localhost is no secure context, and a browser
gives service workers, Web Locks and its storage only to a secure one, so a
tab there has none of the three. Before it had a screen of its own, that fell
through to the other screens' rules, and was measured so (2027-01-01,
`http://plain.tsundoku.test`, a made-up name on loopback, `isSecureContext`
false in both): Chromium's browser too old (`MISSING · SERVICE WORKERS · WEB
LOCKS · PRIVATE FILE STORAGE`) and Firefox's private window, each wrong about
why. So `classify` reads the context before
anything else, and the page's probe (`web/boot.js`) counts a browser that does
not say as secure. `web/tests/start.e2e.ts` opens that address in a browser of
its own for the plain-http screen (the other cases run on localhost, a secure
context, where no service worker still draws the private window and the browser
too old), and takes the clipboard away on localhost to press COPY through the
text area, once with a copy that takes and once with one the browser refuses.

The sections below are where each screen's second button leads, so they are
written for the person reading that screen.

#### A plain-http address

A browser gives what tsundoku needs (the service worker through which the page
reaches the app's server in the tab, Web Locks, and its storage for the site)
only to a secure address: one that starts with `https://`, or `localhost` on
the computer itself. This address is plain `http://`, so nothing can start
here, in any browser.

Open the same site over https: the screen names `https://` and this address,
which works where the host serves https there too. On the computer that serves
it, open `http://localhost:` and its port instead. A host served only over
plain http needs https for its name (a certificate) before a tab on another
device can start there. COPY THE ADDRESS copies this address as it is.

#### A private window

Firefox turns off service workers in a private window, and tsundoku cannot
run without one: the app's server runs in the tab, and the service worker is
how the page reaches it. A private window would also throw the library away
when it closes. Open the same address in a normal window; COPY THE ADDRESS
puts it on the clipboard.

#### Storage turned off

tsundoku keeps the library in this browser's storage for the site, and the
browser refused it: site data is blocked, for this site or for every site.
The setting is in the browser's site settings for this address (the icon at
the left of the address bar), or in its settings for cookies and site data:
in Firefox, Settings › Privacy & Security › Cookies and Site Data › Manage
Exceptions. Allow the site to keep data, then TRY AGAIN.

#### A browser too old

tsundoku runs inside the browser and needs these parts of it: service
workers, module workers (`new Worker(url, { type: 'module' })`), Web Locks,
the origin private file system (OPFS) and its synchronous file access from a
worker. The screen names the ones missing. Any current Chrome, Edge or
Firefox has them all.

#### Something else

Anything that is none of the above. Trying again usually works. If it keeps
happening, COPY the text under WHAT IT SAID and send it with a report: it
says where the start stopped, what the browser said, and which browser and
build it was.

### Tsumiko

**Tsumiko (積子)** is the starting screens' own character, from handoff
`starting-mascot` in the design repository (card c1137): the library's
keeper, who bought every book in her stack and read none of them, and a
tsundere about it. She is drawn flat in the system's ink, with a bookmark
ribbon in her hair as her only colour, which takes `--accent` only once all
four steps are done. She is an original character, nobody's lookalike; the
handoff's `Sheet.dc.html` says what she was steered away from. Her seven
lines are messages (`web_start_she_*`), drawn in the tab's language; in
Portuguese she keeps her voice, short and dry and denying she did anything
for you (`Pronto. Não que eu tenha feito isso por você.`).

**Where she shows.** In a closed block under the steps (inside `.ws-main`,
after `.ws-fail`), on these screens and no others:

| Screen                                      | Tsumiko                                   | Face and line |
| ------------------------------------------- | ----------------------------------------- | ------------- |
| A first visit, before the reveal (1.5 s)    | not drawn                                 |               |
| A first visit, revealed, 0 or 1 steps done  | drawn                                     | waiting       |
| A first visit, revealed, 2 or 3 steps done  | drawn                                     | peeking       |
| A first visit, revealed, all 4 done         | drawn, ribbon in `--accent`               | pleased       |
| A later visit                               | not drawn (it is never revealed)          |               |
| Could not start: a private window           | drawn, a later visit's included           | flustered     |
| Could not start: storage turned off         | drawn, a later visit's included           | cross         |
| Could not start: a browser too old          | drawn, a later visit's included           | weary         |
| Could not start: something else             | drawn, a later visit's included           | sorry         |
| Could not start: a plain-http address       | not drawn: she has no face or line for it |               |
| Any of these, under 520 px tall             | not drawn                                 |               |
| The app's own screens (the reader included) | never: she leaves with the starting layer |               |

A failure after the reveal shows the failure's face, not the step's: every
step's rule carries `:not([data-failed])`. Why not on a later visit: it is
over in a second or two, and a face seen for one second reads as a flicker,
not a welcome. Why not on a plain-http address: that screen came after her
handoff, which gives her no face or line for it, and drawn without them she is
an empty frame. One rule in `START_STYLE` keeps her off it (`.ws.ws[data-failed=insecure]`:
placed before `TSUMIKO_STYLE`, which must end the sheet, and with the class
doubled so it outweighs her `.ws[data-failed] .ws-she`) until the design draws
them; her lines stay seven. Why not under 520 px tall (a phone held sideways): her block
would push the four steps below the fold. That rule is the last in the
screen's CSS and `!important`, so nothing later can draw her back. Without
her the steps still did not fit at 844 × 390 (the last one ended at 495 px),
so the same window draws the frame tighter, spacing only (`START_STYLE`'s
`max-height:519px` block: the label's padding, the body's gap, the steps'
height): the last step ends at 368 px, and the test asks it to be wholly in
view, not only drawn. She never
replaces an instruction: on a could-not-start screen she comes after its own
words and buttons.

**How she is built.** Inline SVG and CSS in `web/start.js`, three plain
string constants (`TSUMIKO_SVG`, `TSUMIKO_BLOCK`, `TSUMIKO_STYLE`) pasted
from the handoff's `build/`, interpolated into `START_MARKUP` and
`START_STYLE`. No script of hers and no file (the shell's first script only
puts her lines' words into the tab's language, as it does the rest of the
screen's): her face and line are picked by
CSS from the attributes the screen already sets (`data-step`,
`data-revealed`, `data-failed`), so `drawStart`, `drawFailure`, `classify`
and `failScreen` did not change, nothing moves or loops, and there is nothing
for the service worker to keep. Her palette is aliases onto the system's
tokens (`--tk-face` and the rest, on `.tk`), set again under
`[data-theme=light]`, which the shell's first script puts on `<html>` before
the first paint.

**She ships once, in `index.html`.** The bundled `boot.js` imports only the
rules, and drops her only because `START_MARKUP` and `START_STYLE` are built
in calls marked `/* @__PURE__ */`: a bare template literal whose
interpolations call something (`STEPS.map`) or name another constant is kept
by the bundler for their sake, so her block and her CSS were in `boot.js` as
well (the first build of this work: `grep -c TSUMIKO build-web/boot.js` gave
1). The same rule took the steps' row markup out of `boot.js`, which had
carried it since the screen was built. The browser spec fetches both files
and checks it.

**Her weight**, measured by the unit spec (`gzipSync`): the drawing 5,359
bytes (budget 8 KB), and the drawing, her CSS (3,570 bytes, split one rule
per line like the rest of the screen's) and her block's own markup (793
bytes) 2,844 bytes gzipped together (budget 3 KB). The handoff measured
2,811 with its CSS on one line.

**English only, as built**, like the rest of the screens (they draw before
the app's language loads; "What it does not do yet"). Her Portuguese lines,
from the handoff's sheet, for when the screens are translated:

| Line      | English                                                  | Portuguese                                                |
| --------- | -------------------------------------------------------- | --------------------------------------------------------- |
| `wait`    | I wasn’t waiting for you. I just happened to be here.    | Não estava te esperando. Só calhei de estar aqui.         |
| `peek`    | Don’t stare at me. Watch the steps.                      | Não fica me olhando. Olha os passos.                      |
| `pleased` | There. Not that I did it for you.                        | Pronto. Não que eu tenha feito por você.                  |
| `private` | A private window? Everything I keep would be thrown out. | Janela privada? Tudo que eu guardar vai pro lixo.         |
| `storage` | No storage, no shelves. Take it up with your browser.    | Sem armazenamento, sem estantes. Reclama com o navegador. |
| `old`     | This browser is older than half my stack.                | Esse navegador é mais velho que metade da minha pilha.    |
| `unknown` | That wasn’t supposed to happen. Try again. Please.       | Isso não era pra acontecer. Tenta de novo. Por favor.     |

### A private window in Chrome: not built, waiting on the owner

Chrome's incognito runs the web edition, and throws the library away when the
window closes. The card asked for a standing band saying so, told apart by the
storage quota, the one known signal (Chrome offers no incognito flag): an
incognito window's storage was kept in memory with a quota of a few hundred
MB at most, a normal window's a share of the disk. **The signal is gone, so
the band is not built:** a band current Chrome never shows would be dead code
that looks like a feature. What to do instead (no band, or a line said to
every Chrome visitor somewhere) is the owner's decision, on the card.

Measured on the workstation on 2026-11-25 with Playwright, on a page served
over `http://localhost`, `navigator.storage.estimate()`:

| Browser                                       | Window                                                  | Quota reported          |
| --------------------------------------------- | ------------------------------------------------------- | ----------------------- |
| Chrome 153.0.8010.36 (`google-chrome-stable`) | Playwright's `newContext()` (an off-the-record profile) | 10,737,418,240 (10 GiB) |
| Chrome 153.0.8010.36                          | a persistent profile (`launchPersistentContext`)        | 10 GiB                  |
| Chrome 153.0.8010.36                          | started by hand with `--incognito`, read over CDP       | 10 GiB                  |
| Chromium (Playwright's), headless and headed  | the same three                                          | 10 GiB                  |
| Firefox (Playwright's)                        | `newContext()` / a persistent profile                   | 3,365 MB / 10 GiB       |

`webkitTemporaryStorage.queryUsageAndQuota` answers the same, and writing
1 MB to OPFS raised the quota by the same 1 MB in both windows: Chrome 153
reports the usage plus a fixed 10 GiB to every site, normal or incognito,
precisely so that incognito cannot be told apart this way. Edge is not
installed on the workstation and was not measured. Firefox needs no band: its
private windows cannot start at all ("A private window", above).

### Where a sentence says the server is

About fifty sentences of the app name the workstation: what did not answer, what
must be reachable, where a thing is kept. None of them is true here, where the server
is in the browser, so each has its own answer for a tab and for THIS PHONE (c1155):

- **They live in `src/lib/web/words.ts`**, a function a sentence, which takes the
  edition (`editionHere()` in a page, `edition()` on the server). The self-hosted
  answer is the sentence the app always had (a message for two: `allScope`, whose
  ALL DEVICES names no machine, and `rescanReads`, RESCAN's first line, a message
  already when it moved here); the others are messages. The engine's are in
  `src/lib/waiting.ts` and downloading's in `src/lib/library/downloads.ts`.
- **A write nobody answered is not denied.** A tab can close after its server made a
  change and before it said so ("Taking over", below), so here the line is `DELETE NOT
CONFIRMED · TSUNDOKU DID NOT ANSWER`, where a computer's app says `NOT DELETED`.
- **What needs the server is never "offline" here** ([`OFFLINE.md`](OFFLINE.md), "Two
  questions"): those sentences are not drawn at all (`SERVER_OUT`).
- **A site's check** (`THE SOURCE IS CHECKING …`) is of this browser or this device. In
  a tab nothing passes one, so the engine never says one is under way and the line
  is not reached: it is there so that it would be true.

`tests/web/words.spec.ts` holds each in the three editions, and sweeps `src/` and
`messages/`: a new sentence that says "workstation" anywhere else is red until it has
an answer here or a reason in the spec's list. `web/tests/words.e2e.ts` walks the
screens with the network off and reads every word they draw.

### Taking over

When the leading tab closes with a write in hand, the write is lost with its
server ("One tab leads", above). The relay answers a lost form action
(`use:enhance`'s POST, marked `x-sveltekit-action`) as SvelteKit's own
refusal, an ActionResult of type `failure`, status 503, whose data is
`{ lost: 'takeover', action }` (`src/lib/web/takeover.ts`). `use:enhance`
then keeps the screen and puts the answer in `page.form`, as for any refused
action.

The layout draws it, since it can come from any screen: the system's band
(`Band`), `NOTHING CHANGED · NEW SHELF` (the action's name in words) over
`THE TAB RUNNING TSUNDOKU CLOSED AS IT WAS SENT · THIS TAB RUNS IT NOW`,
with TRY AGAIN and ✕. It lives in the form answer, like the screens' own
refusals: ✕ remembers that answer, and the next answer is a new band. TRY
AGAIN submits the same form again, with the same button, from the tab that
took over; the layout keeps the last form sent for each action's name, and
offers TRY AGAIN only while that form is still on the screen.

**A form that reads its own answer checks for the loss first.** Where a
screen reads the ActionResult itself instead of leaving it to `page.form`,
a lost write is told from a refusal by `takenOver(result.data)`, and the
screen says the change is not confirmed (`notDone` or `unsure` in
`src/lib/web/words.ts`), never that it did not happen: GROUP's sheet, the
end page's UNHIDE, + ADD TO LIBRARY and DELETE (`THE CHANGE IS NOT CONFIRMED
· …`, since the row's line may name none of the page's controls), the
search's selection bar and its UNDO, and the series screen's shelf chips,
KIND's CHANGE and a Work's UNDO. So do these:

- a library file's **UNDO THIS OPEN** (its sheet stays, says UNDO NOT
  CONFIRMED · …, and the page under it is read again) and **INSTALL** (a lost
  package is counted apart from one that did not install, and the drawers say
  `THE CHANGE IS NOT CONFIRMED · …` instead of IT DID NOT INSTALL);
- the edit page's **KIND** plan and its UNDO, whose band reads as the series
  screen's (its SAVE already held: a lost answer has no `kind`, so it says
  `noChange`);
- a folder's and a cloud service's **scan** (`scanFolder`, `scanCloud`):
  `started` stays false and the message is `notDone`, and every caller draws
  it where it was pressed, as it draws a refused scan's own words: OPEN A
  FOLDER (in GET STARTED under its press; in SETTINGS under the folder's rows,
  since that press goes with its row once the folder is read again),
  SETTINGS' RESCAN and CHANGE, the folder band's CHOOSE IT AGAIN and a copy
  kept (the folder's own band, with ✕), and the cloud's sidebar rows, SETTINGS
  and the service's screen. A scan that started says nothing new, and one
  answered `type: 'error'` says nothing;
- a **folder chosen** (`choose`, `src/lib/web/folder.ts`: OPEN A FOLDER,
  CHANGE, CHOOSE IT AGAIN, a copy kept) and a folder's or a cloud service's
  **REMOVE** (`removeFolder`, `removeCloud`) post to `/api/folder` and
  `/api/cloud`, not to an action, so a lost one gets the relay's plain 503,
  and `nobodyAnswered` tells it from a refusal. A choice nobody confirmed
  says `THE CHANGE IS NOT CONFIRMED · …` where it was pressed, starts no
  scan, and `/api/folder` is read again, which shows one that landed; a
  refused one says
  `THE FOLDER COULDN’T BE READ · THE LIBRARY REFUSED THE FOLDER (<status>)`.
  REMOVE's sheet closes on a REMOVE the library confirmed, and on one that
  landed and whose answer was lost, since the library's next answer no longer
  has the folder or service (its row goes, and the sheet closes with it); one
  lost before it landed stays open with `notDone`, and a refusal with
  `refusedIt`, under its question. The server worker forgets the folder or
  the service whatever came back, since the reader asked for it and the
  library's next answer says what it still reads;
- a catalogue's **sign-in coming back**: the way back sends
  `?signin=unsure`, and SETTINGS' band names the service with `unsure` over
  `noAnswer`, never SIGN-IN FAILED.

Each of these is held by a case that goes red with its check removed, but
for three: UNDO THIS OPEN, the way back from a catalogue and the edit page's
KIND UNDO have none (below).
`takenOver` reads only the answer's shape, so most are self-hosted e2e cases
that answer the post with `lostAnswer(…)` through `page.route`, `{ times: 1 }`
(the service worker leaves a self-hosted POST alone), and the post never
reaches the server: the end page's + ADD TO LIBRARY
(`tests/browse-player-preview.e2e.ts`), the series screen's shelf chips
(`tests/series-add-shelf.e2e.ts`), KIND's CHANGE (`tests/film-screen.e2e.ts`)
and a Work's UNDO (`tests/other-forms-flow.e2e.ts`), the search's UNDO
(`tests/search-bulk-flow.e2e.ts`), the edit page's KIND
(`tests/series-kind-flow.e2e.ts`) and SETTINGS' band
(`tests/tracking-flow.e2e.ts`). There the words are the workstation's
(`NOTHING CHANGED · THE WORKSTATION DID NOT ANSWER`); `tests/web/words.spec.ts`
holds each edition's. UNHIDE, DELETE and the search's selection bar are lost in
a tab by `web/tests/web-edition.e2e.ts`, whose posts go to its own service
worker, out of `page.route`'s sight; so are a folder's choice, its scans and
its REMOVE by `web/tests/folder.e2e.ts`, in Chromium's kept folder, with a
scan refused in the library's own shape beside them: GET STARTED's and
SETTINGS' OPEN A FOLDER, SETTINGS' RESCAN, the moved band's CHOOSE IT AGAIN and
REMOVE's sheet, lost both before the write landed and after (the sheet closing
then). The cloud's REMOVE sheet, closed the same way, has no such e2e case
(`web/tests/cloud.e2e.ts` presses only a confirmed one). The two scans, a folder's choice, the copy kept, both REMOVEs
and INSTALL are unit cases (`tests/web/folder.spec.ts`,
`tests/web/cloud-page.spec.ts`, `tests/web/takeover.spec.ts`), where the page
is the tab's (`editionHere` mocked to `web`). UNDO THIS OPEN and the way
back from a catalogue have none: their only e2e paths are the web suite's
library open and a real catalogue's redirect. Nor has the edit page's KIND
UNDO: `tests/series-kind-flow.e2e.ts` loses the plan's own post
(`?/switchKind`), and presses UNDO only where it was answered.

Anything else that was lost (a screen's data, an endpoint) is still answered
503 with "the tab that ran the server closed; try again".

### Where it departs from the handoff

| Where                              | Departs because                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Padding on a desktop               | The handoff's desktop board pads the label and the content 32px; the screen uses `--pad` (24px), which is what the library under it uses, so the app opens without the label moving.                                                                                                                                                                                                          |
| The top bar's left cell on a phone | The handoff pads it 24px and shows 積ん読; the library pads it `--pad` (16px) and hides 積ん読 on a phone, and the screen does what the library does, so the wordmark does not move when the app opens.                                                                                                                                                                                       |
| Where the band sits                | The handoff draws the takeover band under the screen's bar. A takeover can come from any screen, so the layout draws it, and the layout's bands sit above the screen's bar (where incognito's is).                                                                                                                                                                                            |
| The action's name                  | "NEW SHELF" is the form action's own name in words (`newShelf`), not a label written for it, and stays English in the Portuguese app.                                                                                                                                                                                                                                                         |
| The site's name                    | The handoff writes tsundoku.lt; the screens say the address they are on (`location.host`).                                                                                                                                                                                                                                                                                                    |
| COPY and COPY THE ADDRESS          | Say COPIED for 2 s after copying; the handoff draws no answer.                                                                                                                                                                                                                                                                                                                                |
| "Read more" buttons                | The handoff gives them no destination; they open the sections of this document above, in the public repository.                                                                                                                                                                                                                                                                               |
| The unknown failure's error line   | The handoff's `Error: [TEXT]`; the error is printed as the browser prints it, its name first (`TypeError: …`), so a server worker's `Error: …` is not doubled.                                                                                                                                                                                                                                |
| A failure's title on a desktop     | Not drawn; the tablet's 28px.                                                                                                                                                                                                                                                                                                                                                                 |
| Tsumiko's per-state check          | The handoff asks a unit check that each step and failure shows one face and one line. The unit runner (Node, no DOM) has no CSS engine, so that check is in the browser spec, with real CSS in both browsers; the unit spec checks her markup, her CSS's presence and order, and her weight.                                                                                                  |
| Tsumiko in both themes             | The handoff asks a light run compared against a dark run. Each theme has a run of its own, started in it (`web/tests/start.e2e.ts`, "is drawn in the … theme"), but the colours are compared within one run: the other theme is put on the same screen by setting `data-theme`, and her face, accent and ribbon must change with it. A light run's colours are never set beside a dark run's. |
| Tsumiko's CSS                      | Split one rule per line, like the rest of `START_STYLE`; no value changed. 3,570 bytes rather than the handoff's 3,526, 2,844 gzipped with the rest of her rather than 2,811.                                                                                                                                                                                                                 |
| Wide layouts                       | The handoff's landscape board (text beside the steps, 48px apart, steps 460px) applies from 1024px wide; its desktop board (56px, 440px) where the app has its desktop layout (a fine pointer as well).                                                                                                                                                                                       |

### What it does not do yet

- **The screens are in English only.** They are drawn by the shell before
  any of the app has loaded; the app's own takeover band is translated.
  `boot.js` now decides the tab's language before the app starts (`tabLocale`,
  [`I18N.md`](I18N.md)), so they could be given it; that is not done yet.
- **A first visit's first paint can change font.** Plex Mono is not cached
  before the first visit, so the screen's text may be drawn in the fallback
  face for a moment (the positions hold; the widths change). Preloading the
  mono face from the shell would avoid it.
- **A lost read is an error page.** Only form actions get the refusal band.
- **A screen that handles its form's result itself** without calling
  `update()` never puts the lost answer in `page.form`, so it shows no band.
- **TRY AGAIN needs the form still on screen.** A write sent from a sheet that
  has since closed gets the band with ✕ only.
- **No private-window band in Chrome** (above): waiting on the owner.
- **The TV's bar** has a safe top margin the starting screen does not draw.
- `web/boot.js` is not type-checked (no spec imports it, since importing it
  starts a tab); `web/start.js` is, through its spec.
- **Seen while testing, not this screen's:** the library's GET STARTED poll
  (`invalidate` every 5 s) can land while a form's redirect is still loading
  on a busy machine and take the page back to the address it was on. The
  write is done; only the address is wrong.

## Testing

- `tests/web-edition.spec.ts`, in the unit suite: the SQLite stand-in against
  better-sqlite3 (and opening the pool again after a takeover), the path
  module against Node's, the stand-in plugin, the shell's held start.
- `tests/web/relay.spec.ts`, in the unit suite: the relay's half in the
  service worker, with fake windows: a request reaching the leader, waiting
  for one, finding one after the worker forgot, and a takeover's lost requests, and the
  `destination` it passes on.
- `tests/web/request-lanes.spec.ts`, in the unit suite: which lane a request
  goes in and the lanes' order ("Pages before pictures").
- `tests/web/start.spec.ts`, in the unit suite: the starting screen's rules
  (`web/start.js`): where a start is and what it carries over a reload, what
  the screen says at each step (drawn on stand-in elements, from the
  function's own text as the shell inlines it), what each failure was, the
  could-not-start screens' words, the shell's painting, and Tsumiko's markup,
  CSS and weight. `tests/web/takeover.spec.ts`: a lost write's answer, and the
  band's words for it.
- **`yarn run test:web`**: the web build in Chromium and Firefox
  (`playwright.web.config.ts`, specs in `web/tests/`). It builds `build-web/`
  (under the same build lock as the main suite's build), serves it on 4185,
  and opens it as a first visit in each test: the empty library from the
  in-tab server, a write through a real form kept across a reload, a second
  tab using the first one's server and taking over when it closes, and static
  files passing the server by. `web/tests/start.e2e.ts` opens the web edition
  as "Starting, and when it cannot" describes: the steps' marks and the rule,
  FIRST VISIT and its reload, a later visit, the app opening without its
  wordmark moving (desktop and phone), the screen's measurements, each failure
  it can force (a plain-http address, opened by a made-up name on loopback in
  a browser the case launches, no service workers, no Web Locks, storage
  refused by the page or by the server worker's pool, a missing part found by
  the server worker, anything else; COPY through the text area, taken and
  refused), Tsumiko (one face and one line per step and per failure but the
  plain-http one, where she is not drawn, her
  line on each real failure, not before the reveal nor on a later visit nor
  under 520 px tall, where all four steps are in view, both themes and the ribbon, and that she is in the served
  `index.html` and not in `boot.js`), and a write lost in a takeover.
  `web/tests/start-locale.e2e.ts` opens it in a Portuguese browser:
  `<html lang>` and every word of GET STARTED's open step, its two ways and
  the sidebar in one language, the tab's and its server's, whatever the
  browser's `Accept-Language` says, and in English under the cookie a choice
  of English leaves ([`I18N.md`](I18N.md), "Tests"); the rest of the suite
  runs in `en-US`, pinned in the config. `web/tests/csp.e2e.ts` runs the build
  under its Content-Security-Policy, from a host of its own
  (`web/tests/csp-server.ts`): the start, a write and a reload with nothing
  refused, the three policies on what ran, the script sandbox under the engine
  worker's policy and refused under the page's, the plugin box under its own
  on a later visit, an HLS episode playing, and this document quoting the
  three ("The Content-Security-Policy"). `web/tests/novels.e2e.ts` runs novel
  plugins, a hostile one among them, with no policy from the host and under
  these ([`NOVELS.md`](NOVELS.md), "Its tests"). `web/tests/anime.e2e.ts`
  plays an episode, HLS and MP4, from a source and an engine stood in for
  ([`ANIME.md`](ANIME.md), "In a tab and on THIS PHONE"), and keeps one of
  each and plays it with the network off ("Downloading").
  `web/tests/engine-profile.e2e.ts`, with the engine's jar, walks to a
  chapter's first page with the timing log on, once with the jar just
  forgotten by the service worker and once with everything kept, holds the
  shape of each call's split and the start's record, and attaches the records,
  a table and time to first page ("Where a call's time goes").
  `web/tests/folder.e2e.ts` reads a folder of the reader's own
  ([`WEB-FOLDER.md`](WEB-FOLDER.md), "Testing"), `web/tests/import.e2e.ts`
  imports a Mihon backup ([`IMPORT-BACKUP.md`](IMPORT-BACKUP.md), "In the web
  edition"), `web/tests/duplicates.e2e.ts` finds the same book twice in a
  picked folder ([`DUPLICATE-BOOKS.md`](DUPLICATE-BOOKS.md), "In the web
  edition"), and `web/tests/cloud.e2e.ts` the reader's cloud storage, every
  service stood in for ([`WEB-CLOUD.md`](WEB-CLOUD.md), "Testing").
  `web/tests/downloads.e2e.ts` downloads a manga's chapters and a novel's into
  the tab and reads them with the network off, and
  `web/tests/phone-downloads.e2e.ts` does it in LOCAL with the app stood in for
  ([`DOWNLOADS.md`](DOWNLOADS.md), "Where each edition downloads"). In the
  first, the end page's DELETE says nothing of files before any download of the
  series, and that its files are erased once one of its chapters is downloaded
  ([`DELETING.md`](DELETING.md)).
  `web/tests/opds.e2e.ts` adds a server of the reader's own through the
  fetcher and reads a book from it page by page ([`OPDS.md`](OPDS.md),
  "Tests"), and `web/tests/web-edition.e2e.ts` holds three of the edition's
  rules where they are used: no OCR row and `?/ocr` refused, the end page's
  DELETE saying nothing of files the tab never downloaded, and SAVE CLIP a
  plain link to the clip as kept. doc/TESTING.md, "The web edition".
  A spec that needs the fetcher opens its browser with `fetcherBrowser`
  (`web/tests/extension.ts`), which gives Chromium a short `TMPDIR` of its own
  under `/tmp`: Chromium keeps a persistent profile's lock there as a unix
  socket, whose path holds 107 bytes, and with the run's `TMPDIR` deep in a
  worktree it aborted at launch with "Socket path too long". The folder holds
  that socket and is removed with the browser; the profile itself stays in
  `test-results/`.
- `yarn run build:web` refuses to build, before Vite starts, while `static/dict`
  lacks any of kuromoji's twelve files, and names the command that copies them: a
  site built without them looks fine and every Japanese look-up fails. An install
  fills the folder, and `yarn run test:web` fills it again before its build.
- `tests/web/cloud-offered.spec.ts`, in the unit suite: GET STARTED in a build
  that offers no cloud service, one, or all. The web suite has one build, and it
  carries every service's id, so the folder alone and a row with no SIGN IN →
  are drawn nowhere else. The spec renders the two components as the server
  does, with the ids each case names; a second web build would double the
  suite's build to read the same HTML.
- `tests/web/fs.spec.ts`, `kept-files.spec.ts` and `phone-files.spec.ts`, in the
  unit suite: the files, against Node's own; the large ones beside the table; and
  the phone app's folder ("Files").
