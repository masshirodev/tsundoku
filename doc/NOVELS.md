# Novels from LNReader plugins

Light and web novels, found, downloaded and read inside tsundoku on
[LNReader](https://github.com/LNReader/lnreader)'s plugins
([lnreader-plugins](https://github.com/LNReader/lnreader-plugins), MIT), as
manga runs on Mihon's extensions ([`DOWNLOADS.md`](DOWNLOADS.md)): a
sandboxed host for the plugins, their repositories in EXTENSIONS, browsing and
adding a novel, downloading its chapters into an EPUB the importer reads,
FOLLOW, and a way past a site's bot check.

LNReader's own repository is
`https://raw.githubusercontent.com/LNReader/lnreader-plugins/plugins/v3.0.0/.dist/plugins.min.json`
(328 plugins, 187 English, when it was first added). It's added on the
repositories screen like any other; tsundoku ships none
([`BROWSE.md`](BROWSE.md)).

## What a plugin is

A CommonJS file whose `exports.default` is an object (or a class) with:

| Method                                               | Gives                                                                                                            |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `popularNovels(page, { showLatestNovels, filters })` | `[{ name, path, cover }]`: POPULAR, or LATEST with `showLatestNovels`                                            |
| `searchNovels(term, page)`                           | the same, for a search                                                                                           |
| `parseNovel(path)`                                   | `{ name, path, cover, author, status, genres, summary, chapters: [{ name, path, releaseTime, chapterNumber }] }` |
| `parsePage(path, page)`                              | more chapters, for a plugin that pages them (`totalPages` in parseNovel)                                         |
| `parseChapter(path)`                                 | the chapter, as HTML                                                                                             |

and `id`, `name`, `site`, `version`, `filters` (five types: `Text`, `Picker`,
`Checkbox`, `Switch`, `XCheckbox`). What plugins require, counted over 167 of
LNReader's 328: `@libs/fetch` (all of them), `cheerio` (133),
`@libs/novelStatus` (120), `@libs/defaultCover` (103), `@libs/filterInputs`
(94), `dayjs` (20), `@libs/storage` (17), `htmlparser2` (7),
`@libs/isAbsoluteUrl` (3), `@libs/aes` (2), and `@libs/pluginError`, which
LNReader added in late 2026 so its plugins fail one way (`PluginError`'s codes,
`checkResponse`, `httpError`, `assertNoChallenge`): a plugin rebuilt since then
requires it, and without it does not load. The libraries are pinned to the
ranges lnreader-plugins builds against (`cheerio` ^1, `dayjs` ^1.11,
`htmlparser2` ^9, `@noble/ciphers` ^2, `protobufjs` ^7).

## The plugin host

Plugin code is downloaded from the internet, so it never runs in the app. There
are two hosts behind one interface (`PluginHost`, `src/lib/server/novels/host.ts`):
a child process on a computer, below, and a browser worker where there is no
process to start, in the web edition and on THIS PHONE ("The browser host").
`novelHost()` (`novels/plugins.ts`) takes the browser's when the server worker
has set one on `globalThis`, as the picked folder's bridge is, and nothing else
in the app knows which it has.

The self-hosted app's (`src/lib/server/novels/`):

- **A child process of its own** (`plugin-host.cjs`, started by `host.ts` on
  the first call and again after it dies), **under Node's permission model**:
  it may read only itself, the address guard (`src/lib/server/net-guard.ts`,
  and `public-ip.ts`, which it imports which addresses are public from), the
  project's `node_modules` and the plugin store (each also through every link
  on the way to its real path, and at it, as a worktree's linked
  `node_modules` needs), and may not write, spawn processes, start workers or
  load addons. A link further up, in a folder above the project or the store,
  is resolved by the app before it starts the host, never given to it: that
  would open the whole folder. So a `node_modules` link whose target is itself
  written through such a folder is still refused. Its **environment is empty**, so
  nothing in `.env` is there to read.
- **A vm context per plugin**, whose `require` gives only LNReader's shims
  (`@libs/*`, written from their documented behaviour) and the libraries
  above. `require('fs')` is refused. Its globals are made inside the context
  (timers that answer numbers, its own `console`, `module`, `require` and an
  async `fetch`), and the host's function constructors are replaced by ones
  that refuse, so the well-known way out, a host object's `.constructor`
  chain up to the host's `Function`, ends in an error ("What it doesn't
  stop", below, for what that is worth). A plugin's own code has **5 s** to
  load (`vm.runInContext`'s timeout); the libraries it names are read from disk
  before that starts, since a cold install's first read of cheerio can outlast
  it on Windows (an installed copy under Program Files).
- **A fetch that stays on the internet**: every request, and every hop of a
  redirect (followed by hand, since an automatic one would skip the check),
  is refused unless every address its host resolves to is a global one:
  loopback, private, link-local, carrier-grade NAT (where a tailnet lives),
  unique-local, multicast, documentation and reserved space are all refused,
  and an IPv6 address carrying an IPv4 one (`::ffff:127.0.0.1`, NAT64, 6to4)
  is judged by the IPv4 address inside. The rule is the app's own
  (`net-guard.ts`, from `public-ip.ts`, which the web edition's fetcher shares
  too), which the host requires rather than copies. The check
  runs twice: on the URL first, and again in the connection pool's lookup,
  on the addresses the socket actually connects to, so a name can't answer
  a public address to the check and a private one to the connection. The
  process's global fetch uses the same pool. The host's first check
  (`checkUrl` in `plugin-host.cjs`) looks the name up itself, and gives it the
  app's own **5 s** (`LOOKUP_MS` in `net-guard.ts`): a name whose resolver
  stalls is refused then, as `refused: <host> did not resolve in time`, rather
  than holding the call until the app's 120 s limit on it. Tests open a loopback port through
  the parent's own message; nothing else can.
- **A site's browser check is the app's to solve.** The host can't reach a
  solver, since a solver is one of the local addresses it refuses, so a 403 or
  503 carrying Cloudflare's markers makes it ask the **parent** over IPC,
  naming only the URL. The app checks the address is on the internet and asks
  FlareSolverr (`novels/solver.ts`); what comes back is that host's clearance
  cookies and user agent, never the solver's address and never another host's
  cookie. The host keeps a **jar per host**, applies it to that host only, and
  retries **once**; a jar with any secure cookie in it goes over https only. A
  host whose retry is still a check is in **page mode** for ten minutes: that
  request and every later one to it is a page the app fetches through the
  solver's browser, with no request of the host's own and no solve ("A check
  bound to the browser", below). A plain 403 with no marker stays the site's
  own answer ("answered 403"), as does one whose check it couldn't pass.
- **Calls over IPC with a timeout**: two minutes for every call a plugin
  makes — a list, a search, a preview, a chapter — since its first request may
  meet a site's check the app solves (20–45 s) before the host retries with
  the clearance; the host's own default is a minute, which only `info` uses. A
  plugin stuck in a loop gets the host restarted, and its failure is the
  caller's error, not a crash. A host replaced while the one it replaces is
  still exiting answers its own calls: the dying process's exit can't fail its
  successor's. Each request the host makes has 30 s, redirects included, and
  the retry after a clearance a fresh 30 s: a redirect chain can't outlive the
  two minutes a novel call is allowed.

**What it doesn't stop.** A vm context is not a security boundary, and the
host doesn't pretend otherwise. The constructor chain is shut and the stack
trace hook is locked in both realms (`tests/novel-sandbox.spec.ts` tries
eighteen ways), but host objects still reach plugins (a `Response`, a cheerio
selection, the web classes) and, through them, the host realm's prototypes,
which a plugin can change for every other plugin in the process. An escape
nobody has published yet would still work. What such code then finds is the
process: an empty environment, no file outside the host's own, no writes and
no child processes (the same spec runs code under exactly the host's flags).
What it would also find is the network. Node 24 has no `--allow-net`, and the
plugins need the network, so code out of the context could open a raw socket
past the guard to a port on the workstation or the tailnet.

### What the plugin host can't stop

That raw socket is the gap. Most of what listens on the workstation asks for
a token or a session, which the host has neither of: the app, the engine
(`ENGINE_TOKEN`, sent only to the engine's own address). **FlareSolverr does
not.** It is upstream software with no authentication, listening on loopback,
and anything that reaches it can have its browser fetch any address, the
tailnet included (only a public one, for the development solver: below). A
token in front of it would not help: the port behind the token would still be
open to the same loopback.

Closing it takes isolation of the host's network at the operating system:
a network namespace (`bwrap --unshare-net` with a filtered proxy,
`systemd-run -p IPAddressDeny=`), or a container with its own network. Those
exist on Linux, differently on each distribution, and not at all on the
Windows machines a release also runs on, so the app does not do it. On a
workstation where plugins from an untrusted repository are installed, not
running FlareSolverr (or running it in a container with no route to the host's
network) is what keeps that way in shut.

**The development solver's own network does not close this gap**, and is not
meant to. `ops/engine/compose.yml` now runs FlareSolverr in a namespace with no
route to the workstation (below), but it is still published on the host's
loopback with no authentication: a plugin's raw socket from outside the vm
context still reaches it at `127.0.0.1:8193` (`127.0.0.1:8191` in a release)
and can still have it fetch any **public** address. What changed is only that
its browser can no longer be sent home. A release's solver changed not at all.

**And a solve is the app's, not the plugin's.** A plugin can ask for any host
on the internet, so it can make the app solve a check for any public site it
names; that is the feature. What it can't do is name a private or loopback
address (refused before the solver hears of it), read the solver's address
(the host's environment is empty and the answer carries only cookies), or
receive a cookie for a host other than the one it asked about. Page mode
hands a plugin more than a cookie, the page itself, so the app checks the
address the solver's browser **ended on** as well as the one asked, and a
page whose last hop is a local address is not read back. What neither half
can stop is the solver's own browser: it runs the page's scripts on the
workstation, and a page a plugin names could have them reach a local address
from inside that browser and send what they find to the internet themselves.
A solve is the same visit, so page mode does not widen this; a solver in a
container with no route to the host's network is what closes it.

**The development solver is in such a container now; a release's is not.**
`ops/engine/compose.yml` runs FlareSolverr in the network namespace of a small
holder container, `solver-net`, which writes rules into it before the solver
may start: new connections may go to the internet and to the namespace's own
loopback, and to no private, loopback, link-local, tailnet or other non-public
range (the same list `public-ip.ts` refuses), and IPv6 is off
([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "The solver"). Measured with
`scripts/probes/solver-reach.ts` (below): a page served to the solver asked the
host by its LAN address, its tailnet address, the solver network's gateway and
the address of every other Docker bridge that was up, asked the LAN's router,
and asked `http://127.0.0.1:42143/`. With the compose file as it was before, the host saw
connections on all six of its IPv4 addresses and the router answered (seven
targets reached); with `solver-net`, three runs saw no connection on any of
them, every request failed within about 25 ms, and the page's public control
(`https://example.com/`) was answered each time. `127.0.0.1` there is the
solver's own loopback, not the host's, so that one was never an answer, before
or after: the routes home were the host's other addresses.

**A release's FlareSolverr is not covered.** The launcher
(`ops/release/launcher/plan.ts`) runs it as a plain process on `127.0.0.1:8191`,
with the workstation's whole network in reach, and the workstation's live
library is a release ([`SERVING.md`](SERVING.md)). So on the workstation this
hole is as open as it was: what is isolated is the solver a development checkout
starts by hand.

`tests/novel-host.spec.ts`: a plugin answers each method through the host
(filters' starting values included), and a hostile one fails to require `fs`,
fails to get out of the vm context, and can't fetch a loopback address
directly or by redirect, after which the host still answers.
`tests/novel-sandbox.spec.ts` tries the well-known escapes one by one, and
runs code under the host's own flags to show what the process refuses. And a
site that answers with a check: the app is asked by URL only, the retry
carries that host's cookies and user agent, the jar is kept per host and to no
other, a retry that is still a check is reported and the host put in page
mode, a secure clearance is not sent over http, and a plain 403 stays the
site's own answer — Cloudflare's headers or not. Page mode's own cases are
listed with it below.

## The browser host

A tab and the phone app's own library run the server in a browser worker
([`WEB-EDITION.md`](WEB-EDITION.md), [`ANDROID-EDITION.md`](ANDROID-EDITION.md)),
which has no child process. There a plugin runs in a worker of its own:

| Part                                        | Where it runs                       | What it does                                                                                       |
| ------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `web/plugin-host.js`                        | the server worker                   | Reads the plugin's file from the store, sends the calls, keeps the clocks, and makes every request |
| `openPluginBox` in `web/boot.js`            | the tab that leads                  | Makes the frame and hands it a port, nothing else                                                  |
| `web/plugin-frame.html`                     | a sandboxed frame, "the box"        | Starts and ends workers; its policy lets nothing out                                               |
| `web/plugin-worker.js`, handed over as text | a worker in the box, one per plugin | LNReader's shims, the libraries, and the plugin's code                                             |

**Two things make the box, and both are needed.**

- **`sandbox="allow-scripts"`, never `allow-same-origin`.** The frame's origin
  is nobody's (`self.origin` is `null`), so OPFS, IndexedDB, caches, locks,
  cookies and BroadcastChannels of tsundoku's are not there to open. The app's
  native bridge isn't either: it is given to LOCAL's origin, main frame only.
- **A policy that allows no connection**, in a `<meta>` first in the page. The
  worker is made from a `blob:` and takes its maker's policy. A worker with no
  origin but no policy still reaches the network: measured in Chromium 153 and
  Firefox 155, one made from a `data:` URL got `fetch`, `XMLHttpRequest`,
  `importScripts` and `import()` through to `127.0.0.1`. The answer can't always
  be read, but the request arrives at the router or the NAS, and `import()` is
  syntax, so deleting names from the worker's global would not stop it.

The policy is in the page since no host has to send one; the header
[`WEB-EDITION.md`](WEB-EDITION.md) gives for it ("The Content-Security-Policy")
adds who may frame it. The box is a file rather than a `srcdoc`, which would take
the page's own policy too, and that has no `'unsafe-eval'`: the plugin is compiled
with `new Function`, and `protobufjs` (`fetchProto`) compiles with it as well. It
is fetched from the host on each visit while a tab may still run an older build,
so it knows nothing of either: it starts the text it is sent.

**Why not a second WebView**, the other way
[`ANDROID-EDITION.md`](ANDROID-EDITION.md) named: it would serve the phone
alone, and the tab would need a second host beside it. This one is the same
code in both, so it is tested in a browser.

**A worker's word is its plugin's word.** The plugin shares its worker with the
shims and can forge anything they say. So nothing it says is believed: each
worker speaks on a port of its own, which is how the host knows which plugin it
is; an answer counts only for the call that is running; a message is text, of
48 MB at most; and one that sends a hundred messages that answer nothing is
ended. The rules below are all kept outside it.

### What each host keeps

| The Node host                                                        | The browser host                                                                                                                                                                         |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A process with an empty environment, and no file but its own         | **Kept another way.** No environment and no files exist there; the library is out of reach by the origin                                                                                 |
| No writes, child processes or addons                                 | **Kept.** Storage is refused, and there are none of the others. A plugin may make workers: they take the same policy and end with it                                                     |
| `require` gives LNReader's shims and the libraries, nothing else     | **Kept**, in the same words. cheerio is its browser build, without what reads files and streams                                                                                          |
| The host's function constructors are shut                            | **Not kept, not needed.** They guard the process around the vm context; here nothing around the plugin is worth reaching                                                                 |
| One process for every plugin, whose prototypes one can change        | **Better.** A worker each, so a plugin can change nothing of another's, and a stuck one takes only itself down                                                                           |
| Only global addresses, on every redirect hop                         | **Kept another way** ("Its requests")                                                                                                                                                    |
| The check repeated on the address each connection uses               | On the phone, **kept**. In a tab, the fetcher's: Firefox refuses before sending; **Chromium sends one request first** ([`WEB-EDITION.md`](WEB-EDITION.md), "The reader's own network")   |
| 5 s for a plugin's own code to load, the libraries read before it    | **Kept.** Counted from the runtime's word that it is up, which has 30 s                                                                                                                  |
| 60 s a call by default, 120 s for a plugin's methods, 30 s a request | **Kept**, the worker ended from outside. One call at a time per plugin, its clock started when it is sent: a browser has no `AsyncLocalStorage` to tell two calls' failed requests apart |
| A phone's User-Agent always                                          | On the phone, **kept**. In a tab only when the plugin names one: a site's clearance is bound to the browser's own                                                                        |
| A check passed by the solver, and page mode                          | **Not kept.** There is no solver ("A site's check there"); `forgetRefused` answers 0 and `pageHosts` nothing                                                                             |
| The reader's cookies never sent                                      | On the phone, **kept** (a client of the plugins' own). In a tab **not kept** (below)                                                                                                     |
| `@libs/storage` kept while the process lives                         | **For less long.** A worker with nothing to do for a minute is ended, and past eight the one that rested longest goes: each holds its own copy of the libraries                          |

### Its requests

A plugin's `fetch` is a message to `web/plugin-host.js`, which sends it through
`fetchForPlugin` (`web/site-fetch.js`), never through the server worker's own
`fetch`: that one gives the app's origin to the app, which is the whole library,
and the engine's name to the engine. `fetchForPlugin`:

- refuses this origin, every `.invalid` name (the engine's, and LOCAL's own),
  and what `checkPublic` refuses in a tab: an address that isn't global, a name
  that can only be local, a scheme that isn't http(s). Nothing is sent;
- refuses a line break in a method or a header, since the frame it writes is
  text split on lines, and drops a plugin's own `X-Tsundoku-…`;
- goes to the fetcher, or on the phone to the app's client, or fails. With no
  fetcher it never falls back to the browser's fetch, which would follow a
  redirect with nobody checking the hops;
- checks the address a redirect ended at by the same rule, and hands it over as
  `res.url`, which a chapter's pictures are relative to; takes `Set-Cookie` out;
  and refuses an answer over 32 MB.

Eight requests of a plugin are out at once (four on the phone, whose app answers
the engine and every site with eight threads), and 256 more may wait. A request
past the waiting line is refused and counts as a stray, as does any message of
the plugin's that answers nothing; past 100 strays the plugin is ended
(`strays`, `web/plugin-host.js`), so a plugin that asks in a loop cannot hold its
worker's thread, and every other plugin's answers, until its call's own limit.

**On the phone** the app's client follows the redirects itself, so each request
is marked (`X-Tsundoku-Public`) and the app checks every hop and every address
it connects to ([`ANDROID.md`](ANDROID.md), "What a novel plugin may reach").

### A site's check there

A response is a check by the same rule as in "Past a site's bot check": a 403 or
a 503 with Cloudflare's marker. With no solver, the source's page says what the
reader can do: `<host> asks for a browser check: open it in a tab, pass it, then
try again`, which works because the fetcher sends the browser's own cookies. On
the phone: `… which can't be passed on this phone yet`. That sentence is the
answer even when the plugin words the check itself. It never contains "its check
could not be passed", which the source page reads as a check its TRY AGAIN
solves afresh.

### What the browser host doesn't stop

- **The reader's own cookies, in a tab.** The fetcher sends the browser's
  cookies for a site, as it does for an extension, so a plugin can read a page
  as the signed-in reader, of any site it names.
- **One request to the reader's own network, in Chromium**, when a public name
  is pointed at a private address: the fetcher throws the answer away, but the
  request has arrived. And an address the reader allowed in the fetcher's
  options is reached by any public name that leads there.
- **Memory and the processor.** A plugin can use as much as a browser gives a
  worker until its clock runs out; a tab that runs out of memory is the tab's.
- **What it sends to the internet.** It can send any public site what it knows:
  what it was asked, and what it fetched.

### A preview whose plugin fails

A plugin marked failed refuses its novel's preview at once, sooner than the page
can be there to take the refusal, and while a tab starts, a refusal nobody takes
is a broken start, which ends the library's worker (`handOver`, `web/boot.js`).
So where the server runs in the browser, the preview's load answers a source's
failure, an extension's included, as a value (`{ failed: true }`,
`downloads/source/[id]/+page.server.ts`), and the page draws the line it draws
for a refusal on a computer. The reason is in the log.

### A plugin installed before there was a host

INSTALL in an earlier build of the web edition kept the plugin as failed, with
the stand-in's own words (`node:child_process.fork is not in the web edition`),
and a failed plugin is never asked again. Where there is a host now, that one
mark is taken off as the plugins are read (`forgetNoHostYet`,
`novels/plugins.ts`). Any other failure is the plugin's own and stays.

### Its tests

- `tests/web/plugin-host.spec.ts`: one plugin through both hosts and the answers
  compared (each library's names, `pluginError`'s codes and messages, the fetch
  shims, the filters' defaults, what is refused and in which words), and the two
  copies of the shims held to one text; then the clocks, the idle and the most
  kept, forged and flooding messages, and a site's check. The runtime is the
  build's bundle, in a real worker that is really ended.
- `tests/web/site-fetch.spec.ts`, "a novel plugin fetching a site": each address
  refused, with `https://tsundoku.lt` as the origin, since a test build's own is
  refused as local and would hide that rule.
- `web/tests/novels.e2e.ts`, in Chromium and Firefox: a hostile plugin tries
  every way out and reports each try, while servers of the test's own count what
  arrives, with no policy from the host and under the enforced ones; then a
  reader's walk with an honest one, a plugin that fails as it loads (its preview
  loaded whole, after which the same page must still get answers), a site's check, a tab with no fetcher, and
  the phone with its app stood in for.

## Past a site's bot check

The self-hosted app's. Some novel sites answer a non-browser request with a Cloudflare check. The
engine passes one for a Mihon extension through FlareSolverr; a novel
plugin's goes through the app, without giving the host a way to a local
address.

- **Detection first.** A response is a check only when it is a 403 or a 503
  _and_ carries a marker of one: `cf-mitigated: challenge`, `__cf_chl` or
  `/cdn-cgi/challenge-platform/` in its body. `cf-ray` and
  `server: cloudflare` are not markers — Cloudflare sends both on every
  response it proxies, so a members-only 403 and a maintenance 503 carry them
  too. Anything else is the site's own answer, so "Could not reach site (403:
  Forbidden)" still happens for a site that means it, and a plain 403 is never
  sent to a solver.
- **The host asks the parent**, since a solver is a local address it refuses:
  `{ op: 'challenge', id, url }` over IPC, the URL and nothing else. The
  parent checks the address is on the internet (`checkPublic` in
  `net-guard.ts`; a name whose lookup has not answered in **5 s** counts as
  not on the internet, `<host> did not resolve in time`) before the solver
  hears of it, asks FlareSolverr, and
  answers `{ op: 'challenge-result', id, ok, value }` with that host's
  clearance cookies and its user agent. Never the solver's address, never
  `.env`, never a cookie for another host, and none from a redirect's host. A
  refusal is an answer with nothing, not a crash.
- **The jar is per host.** The host keeps each host's clearance and sends it
  only to that host (`withJar`); a redirect to another host carries nothing of
  the first. A jar holding any secure cookie is sent over https only: a
  clearance in clear text is the one thing it must never be, so `http:` stays
  reachable but gets no clearance. It retries **once** per request: a response
  that is still a check is noted as
  `"<host> answered 403 (its check could not be passed)"`, which the source
  page bands. A plugin asking in a loop waits on the solve already underway
  instead of queueing another — the host dedupes by host, and so does the app
  (`novels/solver.ts`) — since a first solve takes 20–45 s.
- **A refusal is remembered for ten minutes, where it is seen.** The host
  remembers the one that matters for a site whose check it cannot pass even
  with a clearance (NovelFull and Scribble Hub, "Measured live" below): when
  the retry is still a check, that host is in page mode for ten minutes (next
  section), so each later page or chapter is **one page through the solver**,
  with no request of the host's own (it would be a challenge), no solve and no
  retry. That is what keeps a 148-chapter download from performing 148 solves.
  The app keeps its own memo for the other failure: a solve that answered `ok`
  but left no usable clearance — a page the solver's browser was refused (a
  `solution.status` of 400 or more) or an answer with no cookies and no user
  agent — is not asked again for ten minutes. A solve that **failed** is not
  remembered: FlareSolverr reports its own `status: 'error'` as an HTTP 500, a
  200 that is not an `ok` answer at all (Byparr's error, a proxy's HTML page)
  is the solver's trouble too, and the app's 60 s budget can abort before an
  answer arrives at all, so the next call asks again. That is deliberate — a
  solver's failure says nothing about the host, and a solver started after the
  app would otherwise be ignored for ten minutes. TRY AGAIN on the source page
  is the lever, where the band shows a check that could not be passed: it says
  "TRY AGAIN SOLVES THE CHECK AFRESH", and the link carries `again`, on which
  the page forgets both memos for the plugin's site (`forgetSiteCheck` in
  `novels/source.ts`: the app's own, and the host's through its `forget` op)
  and redirects to its own URL without it. The next call pays one solve and
  one retry, and is remembered again if the site still refuses. A download has
  no such lever: a fresh one inside the ten minutes still answers at once.
- **BROWSE names it.** The app writes the host into `site_checks` when a solve
  succeeds, and `checkingSince` answers for a novel by its plugin's site
  (`novel_plugins.site`), so the live band on the source page and in SEARCH
  THE SOURCES, and "FIRST VISIT WAITS FOR THE SITE'S CHECK" in BROWSE, are
  there for a novel as for an extension ([`BROWSE.md`](BROWSE.md), "A site's
  check"). The app's solver address is `NOVEL_SOLVER_URL`, deliberately not
  `ENGINE_SOLVER_URL` ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "The
  solver").

`tests/novel-solver.spec.ts` is the app's half: a loopback or private address
refused before the solver hears of it, only the asked host's cookies and its
user agent in the answer, a secure cookie making the clearance https-only, one
solve per host at a time, the live line while it runs, `site_checks` on
success, a page the solver's own browser was refused treated as no clearance,
a solve that answered without a usable clearance remembered and not asked
again, a solver's own failure (an HTTP 500, a 200 that is not an `ok` answer,
or one it could not reach) asked again next call, and which address the app
uses. `tests/novel-host.spec.ts`'s check block is the host's half — a
clearance the site refused remembered so the next call is one request, and
forgotten when TRY AGAIN asks, a secure clearance kept off http — and
`tests/engine-browse-db.spec.ts` pins the join BROWSE's live line needs: a
novel's `checkingSince` answers while the app's own solve runs, with the
engine not answering at all, and is null once it settles.
`tests/novel-plugins-db.spec.ts` pins the wiring: the host the app builds
solves with `solveChallenge`.

## A check bound to the browser: pages through the solver

Some sites (NovelFull and Scribble Hub among them) hand a solve a clearance
and then refuse it to any client but the browser that solved it. For such a
host the only way past is the page itself, fetched by the solver's browser, so
the host asks the app for **a URL's page** instead of a cookie jar
(`src/lib/server/novels/plugin-host.cjs`, `fetchPage` in
`novels/solver.ts`).

- **When a host is in page mode.** It enters at one moment only: a request
  was a check, the app solved it, and the one retry with that clearance was
  still a check. That same request is then asked as a page, so the call that
  taught the host is answered too. A host whose clearance passes (Royal Road),
  one the app wouldn't or couldn't solve, a plain 403 and a Cloudflare site's
  own 403 never enter. It stays for **ten minutes from that refusal**, not
  extended by use: every request to the host (every hop of a redirect to it
  included) goes as a page, with no request of the host's own, no solve and no
  retry. It leaves when the ten minutes are up, after which the next request
  is the host's own again and pays a solve and a retry (and re-enters if the
  site still refuses); when TRY AGAIN forgets the site (`forget`); or when the
  host process restarts. A page that is still a check, or doesn't come, leaves
  the mode as it is: the ten minutes are what keep a download from paying a
  solve and a retry per chapter. The window is the refused memo's ("Past a
  site's bot check"); one memo, read two ways.
- **The protocol.** The host sends `{ op: 'page', id, url, method, postData? }`
  and the app answers `{ op: 'page-result', id, ok: true, value: { url,
status, contentType, body } }` or `{ op: 'page-result', id, ok: false,
error, fixed? }`, a sentence, marked `fixed` when no new solve can change it
  (below). `{ op: 'modes' }` answers the hosts in page mode and until when
  (`NovelHost.pageHosts()`).
- **`checkPublic` first, in the app, every time**, before the solver hears of
  the URL, and again on the address the browser **ended on**: a page whose
  last hop is a local address is not read back. There is no exception for a
  local address, so the spec's loopback sites never reach the real
  `fetchPage`; the host's own rule (its `allow` list for tests) also holds for
  a page's URL and its last address, so page mode widens nothing.
- **The base URL.** The plugin gets a `Response` whose `url` is where the
  browser ended after its redirects (and `redirected` when that isn't the URL
  asked), as a Node fetch's last hop gives it: a plugin resolving links against
  `res.url` resolves them against the page it read.
- **What the solver hands back is a rendered page**, and the shim says what
  each shape becomes:
  - HTML: the browser's DOM after its scripts ran, with the browser's status.
    A page that is still a check is reported as one ("answered 403 (its check
    could not be passed)"); any other 400 or more is the site's own ("answered
    404").
  - JSON or plain text: Chromium shows it as a page holding one `<pre>`, so
    the app unwraps it, unescaped, as `application/json` (when it parses) or
    `text/plain`, and `res.json()` works.
  - POST: FlareSolverr's `request.post` sends a url-encoded `postData` and
    nothing else, so a `URLSearchParams`, a `FormData` whose entries are all
    strings (sent url-encoded), or a string body without a type or typed
    `application/x-www-form-urlencoded` goes; a JSON or binary body, or a
    `FormData` holding a file or `Blob` ("a file can't go in one"), is refused
    with a sentence, as is any method but GET and POST (a HEAD goes as a GET).
    Scribble Hub's chapter list is a `FormData` of strings
    (`plugins/english/scribblehub.ts`, `wi_getreleases_pagination`), so it
    goes as a url-encoded form. The plugin's headers are dropped (next), so a
    POST whose server _needs_ one of them cannot be carried ("Limits").
  - A picture or a file is not a page: `fetchFile` (and so `fetchProto`'s
    binary body) is refused with a sentence before anything is asked, and a
    `fetchApi` that turns out to be Chromium's image page is refused by the
    app. Covers and a chapter's pictures don't come through the host anyway:
    the server fetches them (`net-guard.ts`), and a site that checks those too
    would leave them out, as any picture that doesn't come is.
  - The plugin's own headers and cookies are not sent: the browser sends its
    own.
- **When it doesn't come**, the call's trouble is one of four sentences.
  What page mode won't send at all (a method but GET or POST, a JSON or binary
  body, a `FormData` holding a file, a `fetchFile`) is refused before anything
  is asked, as `"<host>'s page can't come through the solver: <why>"`. An
  address this app could not look up — a DNS failure, not the site's answer —
  lands there too (`the address could not be checked (getaddrinfo EAI_AGAIN
…)`, marked `unsent`): the browser was never asked, and asking again asks the
  lookup again rather than paying a solve for a hiccup. The plugin's call
  looks the name up itself first (the host's own check, above): a name whose
  resolver stalls there is refused after 5 s, as
  `refused: <host> did not resolve in time`, and neither the app nor the
  browser is asked. When the host's lookup has answered and the app's own
  then stalls, the app refuses the name after 5 s in the same words, marked
  `fixed` (below). The
  app checks the address the browser ended at before anything else does, so
  a stall there is refused after 5 s too, marked `fixed` and worded
  `the solver's browser ended at <host>, which is not on the internet`. A
  lookup of the address the browser **ended on** that fails, after it
  already answered, is neither: the browser was asked, so not `unsent`, and
  a retry may succeed, so not `fixed`.
  It is marked `unchecked` and has a sentence of its own, `"<host>'s page was
fetched and not used: <why>"`, which claims no check, since none failed: the
  lookup was this app's. TRY AGAIN asks the page again, forgets no memo and
  pays no solve, and the address is never called permanently off the
  internet. The tap reaches the server as a full document load
  (`data-sveltekit-reload` on the band's link, whichever sentence drew it): a
  TRY AGAIN with no `again=1` is the page's own URL, which SvelteKit would not
  load again on a client navigation, and a hover preloads none of them
  (`tests/browse-try-again.e2e.ts`). What no new solve can change is
  `"<host>'s page can't come through the solver, and no solve changes that:
<why>"`: an address `checkPublic` refuses (`refused: …`), one the browser was
  redirected to off the internet (`the solver's browser ended at …, which is
not on the internet`), a document that is Chromium's image page (`… sent a
picture, not a page`), or a request that isn't an address at all. The app
  marks those `fixed` in its answer (`{ error, fixed: true }`), since another
  solve ends the same way. Neither of those sentences claims a check, and the
  source page's TRY AGAIN for either does not forget the memo (no `again=1`),
  so it pays no new solve: the host stays in page mode and the next call is
  one page again. Everything else is `"<host>'s page did not come through the
solver (its check could not be passed): <why>"`, which the source page bands
  with TRY AGAIN and says that it solves the check afresh — its `again=1`
  forgets both memos: the solver's own failure (`the solver answered 500
(…)`), a timeout (`the solver did not answer in 60 s`), an unreachable
  solver, or the browser dying under load ("invalid session id … browser has
  closed the connection", about every 25 s): that one is **asked once more**,
  inside the same 60 s, since it is the solver's browser and not the site, and
  reported as `the solver's browser closed twice (…)` if it dies again.
  Nothing is retried beyond that; the download queue's tries and backoff are
  the next attempt.
- **One page per host at a time, in the app.** A plugin firing ten requests
  must not start ten browsers: they wait their turn, and the same request
  asked twice while the first is underway is answered once. Two hosts run
  together. The cost is the solver's: a page takes seconds, so a list or a
  chapter is slower than a Node fetch, and a plugin that asks many pages in
  one call (a long `parseNovel`) can reach the two minutes a call is allowed.
- **BROWSE.** A page the browser fetched with a status under 400 writes the
  host into `site_checks`, as a solve does, so BROWSE's past-tense line holds.
  A page is not a first visit's wait, so it doesn't light the live line
  (`solvingSince`).

`tests/novel-solver.spec.ts`, "a page through the solver's browser", is the
app's half against a stubbed FlareSolverr that answers as 3.4.6 does: the page
after a redirect and the URL it ended on, JSON and text in Chromium's `<pre>`,
a form POST and a refused PUT, a picture's image page, a site's own 403, the
solver's 500, a browser that dies once and twice, a timeout, an unreachable
solver, a local address refused before the solver hears of it and again when
a name moves inside, a redirect ending on a local address not read back, a
lookup of the address the browser ended on failing, and one page per host at
a time with the same request answered once and two hosts at once.
`tests/novel-host.spec.ts`, "a check bound to the browser that solved it: page
mode", is the host's half, with a site that refuses the host's clearance and
passes only the stub browser's cookie: entering on the refused retry and
answering that call, staying out for every other check, no request of its own
and no solve after, two calls entering once, JSON and a form, the bodies
refused unasked, each failure's sentence with the mode kept, a refusal no new
solve can change worded without a failed check, a chapter's own page address
after a redirect and one that ended where it asked, a page that is still a
check, the host's own rule holding for a page and its last address, the ten
minutes, leaving by TRY AGAIN, by a restart and by time (not extended by use),
and a host with no page to ask answering with a sentence.
`tests/novel-plugins-db.spec.ts` pins the wiring: the app's host fetches pages
with `fetchPage`.

### Measured live

Sites change their checks and plugins drift from their sites, so these are
measurements, not guarantees. The table and the bullets under it were taken
against FlareSolverr 3.4.6 with the plugin files LNReader's repository
publishes at v3.0.0, each asked POPULAR, a preview and a first chapter
through the real host, except where a bullet says how it was taken:

| Plugin         | Version | How it gets through                    | POPULAR                     | Preview                 | First chapter                |
| -------------- | ------- | -------------------------------------- | --------------------------- | ----------------------- | ---------------------------- |
| Wuxia World    | 0.5.1   | no check                               | 50 in 0.9 s                 | 357 chapters            | 8,351 bytes                  |
| Royal Road     | 2.3.4   | the solve's clearance; never a page    | 20 in 14.8 s (solve 13.3 s) | 109 chapters in 0.8 s   | 54,606 bytes in 0.9 s        |
| NovelFull      | 2.3.4   | page mode                              | 20 in 6.8 s (solve 2.2 s)   | 3,956 chapters in 5.8 s | 18,839 bytes in 3.7 s        |
| Scribble Hub   | 1.0.2   | page mode                              | 25 in 8.7 s (solve 4.1 s)   | 1 chapter in 17.6 s     | 18,157 bytes in 13.8 s       |
| Free Web Novel | 2.3.10  | page mode                              | 20 in 8.4 s (solve 4.3 s)   | 3,237 chapters in 7.5 s | no answer in 60 s ("Limits") |
| Novel Bin      | 3.0.0   | none: its API answers the site's shell | fails                       | —                       | —                            |

- **Page mode costs one solve per plugin.** NovelFull asked the browser for
  four pages, Scribble Hub four, Royal Road none: its clearance passes as a
  Node fetch. Royal Road's solve is for the deep URL the plugin asks
  (`/fictions/search?...`), not only the home page; a first solve can time out
  inside FlareSolverr and a retry succeed, which the host reports as a check it
  could not pass, not a plain 403.
- **NovelFull and Scribble Hub refuse a Node request with the solver's
  cookie.** NovelFull's solve answers with only the site's own `nt_csrf`,
  Scribble Hub's with a `cf_clearance`; neither makes a Node fetch pass, so the
  check is bound to the browser that solved it, and both read through page
  mode.
- **Scribble Hub's chapter list carries its `FormData`**: page mode's
  url-encoded form reaches `/wp-admin/admin-ajax.php` as a `POST` and answers
  `200`.
- **The archive's two branches.** NovelFull's and Free Web Novel's
  `readnovelfull` template asks its chapter archive as a plain `GET` when the
  novel page exposes no chapter count, and POSTs it with
  `X-Requested-With: XMLHttpRequest` when it does (`y` truthy). novelfull.com
  took the GET branch on every novel tried; freewebnovel.com takes the POST
  branch (`api/chapterlist.php`), page mode sends it without the header, and
  the list comes back whole, so that host does not need it.
- **Every chapter's request ended where the plugin asked it to**, so the page
  a chapter's pictures resolve against is the one the downloader computed: none
  of these hosts redirected a chapter.
- **Free Web Novel's chapter is a check to the host's own fetch, so page
  mode is not what costs it** (measured 2026-12-17 without a solver or the
  host, unlike the table: Node 24's `fetch` and `https.get`, and curl, one
  chapter request at a time, two minutes apart). With the host's user agent,
  a chapter answers `403` with `cf-mitigated: challenge`, and so does a
  desktop Chrome's user agent in full (`Chrome/140.0.0.0`). curl, sending the
  same user agent and the same headers from the same address, reads the
  chapter over HTTP/1.1 and HTTP/2 alike, and so does Node with a desktop
  user agent that names `Chrome/140`, with no `.0.0.0`. So what the check
  answers is Node's own connection (its TLS handshake, as far as these
  requests can tell) under a user agent that claims Chrome in full, not the
  address, the headers or the protocol: taking a page-mode host's chapters
  off the browser would meet the same check. About ten requests inside a
  minute put every client, curl included, behind the check for a few
  minutes. Why the solver's browser does not come back from the chapter is
  still not measured ("Limits").
- **Novel Bin is not a bot-check question.** Its API
  (`api/cdn/lists/web_popular.json`) answers the site's own SPA shell,
  `200 text/html`, where the plugin expects JSON, so the plugin throws
  "Unexpected token '<'": the site and the plugin have drifted apart. No solve
  is attempted.

Two probes reproduce this from the commit. `scripts/probes/novel-live.ts` drives
POPULAR, a preview and a first chapter through the real host for each plugin,
and prints every solve it performed beside its timing, every page page mode
fetched, and the address a chapter's own request ended at.
`scripts/probes/novel-archive.ts` walks the first N novels of a plugin and prints
which archive branch each took. The store holds one file per plugin, named by
its id: each is the `url` LNReader's `.dist/plugins.min.json` publishes for
it, so a run names the plugin version it measured. Run them against a
development solver, never a live one:

```sh
NOVEL_SOLVER_URL=http://127.0.0.1:8193/v1 \
  node --experimental-strip-types scripts/probes/novel-live.ts \
    temp/plugins royalroad wuxiaworld novelfull scribblehub novelbin
```

A row that no longer matches is a measurement that has moved, not a bug: run
the probe again before trusting it.

Free Web Novel's chapter against the host's own fetch needs no solver: one
request from Node with the host's user agent (`USER_AGENT` in
`plugin-host.cjs`) and one from curl with the same, two minutes apart, where
`<chapter>` is a chapter's address on the site. A `403` with
`cf-mitigated: challenge` from Node and a `200` from curl is the measurement above.

```sh
UA="<the host's USER_AGENT>"
node -e 'fetch(process.argv[1], { headers: { "user-agent": process.argv[2] } })
  .then((r) => console.log(r.status, r.headers.get("cf-mitigated")))' '<chapter>' "$UA"
sleep 120
curl -s -o /dev/null -w '%{http_code}\n' -A "$UA" '<chapter>'
```

`scripts/probes/solver-reach.ts` measures what the solver's own browser can
reach of the workstation's network ("And a solve is the app's", above). It
serves a page on the solver namespace's loopback, the attacker's best case for
Chromium's local-network rules, has the solver load it, and counts the TCP
connections the host saw on listeners of its own on each of its addresses (a
LAN device and `127.0.0.1`, which it can't watch, are judged by what the page
recorded). It exits 1 when anything was reached:

```sh
NOVEL_SOLVER_URL=http://127.0.0.1:8193/v1 \
  node --experimental-strip-types scripts/probes/solver-reach.ts --repeat 3
```

## Repositories and plugins

On EXTENSIONS ([`BROWSE.md`](BROWSE.md), "Extensions and repositories"), beside
Mihon's, in their own tables (migration 44: `novel_repos`, `novel_listings`,
`novel_plugins`; `src/lib/server/novels/plugins.ts`,
`src/lib/library/lnreader-index.ts`):

- **REPOSITORIES** takes an LNReader address (one ending `plugins.min.json`)
  as it takes a Mihon one: asked first ("FOUND · LNReader · 328 NOVEL
  PLUGINS"), then added, listed with its count, checked by CHECK NOW, kept
  ruled when it stops answering, removed through the sheet when plugins came
  from it. Its name is the GitHub owner it's served from, or its host: an
  LNReader index names nothing.
- **AVAILABLE** has a NOVELS tab: every repository's plugins, in BROWSE's
  languages unless ALL (LNReader names languages in their own words; the index
  reader maps all seventeen in LNReader's repository to codes), searched by
  name.
- **INSTALLED** lists plugins in the same three sections as extensions: NEEDS
  A HAND (failed to load in the host, with TRY AGAIN; or OBSOLETE), UPDATES,
  INSTALLED; UPDATE, UPDATE ALL and BACK TO for a week; REMOVE through the
  sheet. A plugin is `ln:<id>` in the page's forms and its icon's route.
- **Two repositories, one plugin.** A plugin's id is its source, so two
  repositories listing one id list the same plugin, as an extension's
  package is listed twice. An installed plugin updates only from the
  repository it was installed from (`novel_plugins.repo_id`,
  `novelListingToInstall`), and UPDATES offers what that one lists: still that
  one when it stops answering (its listings are kept), and UPDATE says
  `<REPOSITORY> NO LONGER LISTS <ID>` when only another does (neither obsolete
  nor updatable). Once the reader removes that repository, the first that
  lists it serves. AVAILABLE draws one row from the first repository
  (`novelListings`), and REPOSITORY (`n<id>`) finds the plugin under any
  repository that lists it. There is no shared-source refusal for plugins, as
  there is for extensions: series are `lnreader:<id>:…` and `novel_plugins.id`
  is the key, so two plugins cannot hold one source.
- **Trust.** LNReader signs nothing. A repository is trusted by its address
  over https, and a plugin's file is pinned by its SHA-256 when it's installed:
  what runs is what was fetched then, never a file changed under it. A plugin
  must load in the host to count as installed; one that won't is kept and
  says so, as an extension that fails to load is.
- **No adult flag.** LNReader's index marks nothing adult, so AVAILABLE can't
  hold any back while reveal is off. Its plugins are novel sites; covers in
  BROWSE follow the same hidden rules as manga's ("Browsing and adding").

`tests/novel-plugins-db.spec.ts` (an index read, languages, versions, a
repository added and kept when it stops answering, a plugin installed,
updated, taken back, failing to load, removed; two repositories listing one
plugin: updates from its own, a failed one included, its own no longer
listing it, its own removed, REPOSITORY under either) and the novels test in
`tests/browse-extensions.e2e.ts` (an LNReader repository asked and added, a
plugin installed and loaded in the real host, removed).

## Browsing and adding

A plugin is a source like any other in BROWSE ([`BROWSE.md`](BROWSE.md)),
under **NOVELS**, as `ln:<plugin>`; a novel in it is `ln:<plugin>~<its path,
base64url>`, as a Mihon source's manga is `<source>~<url>`
(`src/lib/server/novels/source.ts`).

- **Its page** has POPULAR (`popularNovels`), LATEST (the same with
  `showLatestNovels`: every plugin is asked, one without a latest list answers
  its popular one), and the filter panel. LNReader has no last page: a page
  with anything on it means there may be more, so the list ends at the first
  empty one. Its SETTINGS cell opens a page with only tsundoku's own
  switches for the source ([`BROWSE.md`](BROWSE.md), "A source's own
  switches"): a plugin keeps no preferences here.
- **Its filters** are drawn by the same panel as an extension's
  (`src/lib/library/lnreader-filters.ts`): Picker a select, Switch a checkbox,
  Checkbox a group of checkboxes, XCheckbox a group of tri-states, Text a
  text field. The way back goes by position, so option values survive the
  URL. A search inside the source is `searchNovels`, which takes no filters:
  the box says "/ search Royal Road", not "with its filters".
- **SEARCH THE SOURCES** asks the plugins the library reads from or BROWSE
  lists, as it asks extensions ([`DOWNLOADS.md`](DOWNLOADS.md)). IN
  LIBRARY and SAME TITLE match by `lnreader:<plugin>:<path>` and by title,
  across manga and novels; hidden series and mostly-hidden plugins follow the
  same rules as manga's.
- **Covers** are fetched by the server and sent as the library's 400px WebP
  (`/api/browse/novel-cover/<token>`): the browser never asks a novel site. A
  token stands for an address a plugin gave, kept in memory (one from before a
  restart is no cover), and the fetch stays on the internet, every redirect
  included (`src/lib/server/net-guard.ts`). LNReader's own "no cover" picture
  shows as tsundoku's blank. The library's cover pass applies the same rule to
  every site cover ([`COVERS.md`](COVERS.md)).
- **The preview** (`/downloads/source/<id>`) is `parseNovel`, plus every page
  of chapters for a plugin that pages them (`parsePage`, up to 200), a chapter
  listed twice kept once. Numbers are the plugin's, or read from the names as
  Mihon's are (`chapter-number.ts`; an unnumbered side story after Ch. 3 is
  3.5). Kept ten minutes, so ADD doesn't ask a hundred pages again.
- **ADD TO LIBRARY** writes a novel series through the importers' one writer
  (`src/lib/import/novel-plan.ts`): keyed `lnreader:<plugin>:<path>`, source
  `lnreader`, its genres, author and source as tags, every chapter an entry
  NOT DOWNLOADED known by its path at the source. It goes into the `Library`
  root, the one the EPUB importer shares across devices, so the EPUB the
  downloader writes under `devices/tsundoku/Library/` lands in the same
  series. UNDO works as for manga. Its DOWNLOAD row is the next section's.
- **When a call comes back empty**, the host says why: LNReader's `fetchText`
  answers `''` on any failure, as LNReader's runtime does, so a plugin whose
  site refused it would list nothing. The host notes the first request it
  refused or that failed during each call, and an empty answer becomes that
  error ("www.scribblehub.com answered 403", or "… answered 403 (its check
  could not be passed)" when it was a bot check, or "…'s page did not come
  through the solver (its check could not be passed): …" in page mode); an
  answer with anything in it is kept. The source page bands it with TRY AGAIN.

`tests/lnreader-filters.spec.ts` (the five types both ways and through the
URL), `tests/novel-source-db.spec.ts` (BROWSE's NOVELS rows, pages until an
empty one, covers and the blank, LATEST, filters and search as LNReader takes
them, a paged preview, ADD and its entries and tags, IN LIBRARY and hidden,
SEARCH THE SOURCES), `tests/net-guard.spec.ts` (with a lookup that stalls:
refused at 5 s, not before, its timer unref'd and cleared, a late answer
ignored), `tests/novel-host.spec.ts`
(an empty answer explained), and the novels test in
`tests/browse-extensions.e2e.ts` (the plugin under NOVELS, its page without
SETTINGS, and its loopback site refused on the page).

## Downloading

A novel downloads as manga does, through the same screens and the same queue,
into **one EPUB per novel in tsundoku's device folder**, which the EPUB
importer reads as it reads any book ([`IMPORT-EPUB.md`](IMPORT-EPUB.md)) and
the text reader reads as any book ([`TEXT-READER.md`](TEXT-READER.md)). **The
importer stays the one place a file becomes an entry**, as it is for
downloaded manga ([`DOWNLOADS.md`](DOWNLOADS.md), "tsundoku is a device"): text
entries in a table of their own would be a second writer and a second reader
path.

- **The series screen** draws a novel's DOWNLOAD row and chapter states as a
  manga's ([`DOWNLOADS.md`](DOWNLOADS.md)): FIRST/NEXT 10, ALL, a tap on
  a row, QUEUED, DOWNLOADING, IMPORTING, FAILED · N TRIES, and the FILE line's
  counts, and FOLLOW ("FOLLOW", below). A novel whose plugin was removed
  draws no row.
- **The queue is the one queue** (`download_queue`), so PAUSE, the queue
  screen, RETRY, ✕ and ↑ TO THE TOP are the same. Two workers take from it:
  the engine's takes a Mihon source's chapters and the novel worker
  (`src/lib/server/novels/downloader.ts`) a plugin's, each leaving the other's
  alone, so an engine that stopped answering doesn't hold novels up. The
  worker starts beside the engine's (`engine/run.ts`): everything that queues a
  novel is behind the engine being set up anyway.
- **A chapter** is the plugin's `parseChapter(path)`, through the host, with
  the address its own request ended at: a page that redirected moves the base
  its pictures are relative to, in either fetch mode. Its HTML is rebuilt from
  an allowlist into XHTML (`src/lib/server/novels/chapter-html.ts`): the
  reader's own list on the way in, so nothing of the site's page (a script, a
  style, an ad's frame, a link) is kept, and the file is well formed for any
  reader. Its pictures are fetched by the server, internet only, every
  redirect too (`net-guard.ts`), up to 40 of 10 MB each, and kept in the book;
  one that doesn't come, or isn't JPEG, PNG, GIF or WebP, is left out, never
  left pointing at the site. A chapter with no words in it (a site's empty
  shell) is a failed try, as is a plugin's error.
- **Batches.** A plugin's chapters come one at a time with a second between
  them; up to ten of one series are fetched, then the book is written once,
  and they leave the queue. Two plugins download at once. Each chapter counts
  its own try (three, with the queue's backoff); if the book can't be written,
  the whole batch does. PAUSE stops a batch between chapters, and what came is
  still written.
- **A novel's volumes grouped into one series** (GROUP of two novels,
  [`BOOKS.md`](BOOKS.md), "Where a book's origin lives") have no key of their
  own: each volume's chapters keep their novel's key (`entry_origins`), and
  every reader asks a chapter's own (`chapterNovelKey`, `entryOriginSql`). So
  the series' row is still the novel downloader's (its books' one family,
  `seriesFamily` in `src/lib/server/downloads.ts`), each chapter reads online
  from its own volume's plugin, a batch is one volume's (one key, one plugin,
  one book), and ADD on a volume finds the group (`seriesHolding`). FOLLOW is
  not offered, as for a group of one-offs: there is no one novel to ask. Each
  volume is **still its own book** (below): the file its chapters already
  name, else a new `<Volume title>.epub` beside the other novels (never
  another series' book, and never a file whose manifest names another novel),
  holding that volume's chapters and key, so the import finds the group by it
  and puts them back.

### The book

`$LIBRARY_ROOT/devices/tsundoku/Library/Novels/<Source>/<Title>.epub`, its
place fixed at the first download (`novel_series`, migration 45) as a manga's
folder is (`engine_series.title`): the book is rewritten in place, and a
rename in tsundoku moves nothing. A second novel of the same title gets
`<Title> (2)`. A volume in a series of volumes has no `novel_series` row (the
table holds one book per series): its place is the file its chapters name once
the import has attached it, and until then the one its own manifest claims.

- **It holds the chapters downloaded so far**, in reading order, an EPUB 3 with
  a navigation document and an NCX (`src/lib/import/novel-book.ts`). A
  chapter's document is named from its path at the source
  (`OEBPS/Text/c-<hash>.xhtml`), so a chapter the source inserts later moves
  no other, and its locator never changes.
- **And a manifest of every chapter the series has**,
  `META-INF/tsundoku-novel.json`: the plugin and the novel's path (so the
  series' key), and each chapter's path, place, label and title as tsundoku
  has them, with its document or null. That is what makes the file this
  series' own: the importer folds it onto the `lnreader:<plugin>:<path>`
  series ADD made, each entry found by its path, as Mihon's backup folds a
  download folder. A chapter the manifest names and the book doesn't hold
  stays NOT DOWNLOADED. Should the database ever lose the series, the book
  alone brings it back, every chapter included. The title, synopsis and status
  in it are **ours, not the plugin's**, whatever was set here included: read
  back, they name a series the book makes and fill what is empty, and never
  count as what the source says ([`SERIES.md`](SERIES.md), "Who speaks for the
  source").
- **Not stub documents.** A stub per chapter not downloaded, in the book's
  contents, doesn't hold: an entry's text runs up to the next entry of its
  file (`entryDocs`), so a stub between two downloaded chapters would read as
  the end of the first, and an EPUB's contents may only point into its reading
  order. The manifest says the same without either.
- **Rewritten whole**, from what it held plus the new chapters, written beside
  its place and renamed, so the reader never meets half a book. Its version
  (size and time) changes with each, so a tablet that kept the book fetches it
  again ([`TEXT-READER.md`](TEXT-READER.md)). A 591-chapter web novel is 2–5
  MB; the batches keep a long ALL to one write per ten chapters.
- **A batch attaches as the book is written**
  ([`DOWNLOADS.md`](DOWNLOADS.md), "Attaching"). Until then, or when a scan
  has to step in, the chapters are IMPORTING (`novel_chapters`, migration 45),
  and the import is the app's own: twenty seconds after the last arrival, and
  at startup for anything a restart left.

### Reading it

**A chapter with no file reads online** when the novel's plugin is installed
([`READING-ONLINE.md`](READING-ONLINE.md), "Novels online"): what follows is how reading
behaves where it can't (no plugin, or a book read offline).

The text reader reads the book as any other. A novel downloaded so far has
chapters with no file, so **reading stops at the first one**: the next chapter
isn't offered at the end of a page, and turning past the last page shows END ·
LAST AVAILABLE with "CH. 3 IS NOT DOWNLOADED"; the contents list doesn't jump
to one, and opening one directly says the same instead of looking for a file.

**A chapter read offline in a tab** comes from the book, a row of the server
worker's files table (`web/fs-store.js`), through the tab's server and its
service worker. Reading it is quick: the book's list, the chapter's files, its
XHTML through `DOMParser` and its words took under 0.35 s in every shape
measured, 250,000 words included. The time is the layout of the chapter in
columns, and it is done once ([`TEXT-READER.md`](TEXT-READER.md), "Opening"):
the reading face is loaded first, and the page goes back to its top before the
text is in. Before, the face arrived after the first layout (`font-display:
swap`) and the reset after the text laid it out before `measure` did, so a
chapter was laid out three times. Click to the first paragraph in
`web/tests/downloads.e2e.ts`' novel case (headless, Playwright's persistent
context, other repositories' runs on the box, load average about 5):

| Chapter                                   | Chromium (`chromium-1243`), before → after   | Firefox (`firefox-1543`), before → after |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------- |
| 250,000 words in one paragraph (the case) | 25.9 and 26.3 s, once past 30 s → 9.7–10.1 s | 3.6–6.8 s → 1.6–1.7 s                    |
| 250,000 words in 100-word paragraphs      | 3.6 s → 0.9 s                                | 3.9 s → 1.7 s                            |
| 5,000 words in 100-word paragraphs        | 0.21 s → 0.15 s                              | 0.35 s → 0.28 s                          |

The case's row is three runs a side. The others are one run each, made by
changing the case's plugin, and Chromium's were taken with its CPU profiler
sampling every millisecond, before and after alike, which slows it. A single
1.75 MB paragraph is the worst Chromium has: its one layout is most of the
open (8.6 s of 9.3 s in a traced run), where the same words in paragraphs lay out in a quarter of a second.
Firefox lays either out in about half a second.

`tests/novel-book.spec.ts` (the book, the manifest, the importer's plan, the
chapter allowlist and its pictures), `tests/novel-download-db.spec.ts` (the
queue shared and kept apart, a batch into the book, IMPORTING, the import onto
the series without a second one, a rewrite keeping what it held, a rename,
failures, PAUSE, recovery, and a chapter's pictures resolved against the page
it came from rather than the plugin's site) and `tests/browse-novels.e2e.ts`
(a plugin through the real host, `tests/fixtures/lnreader/shelf.js`: added
from BROWSE, two of three chapters downloaded and imported, read up to the
third).

## FOLLOW

As for a manga ([`DOWNLOADS.md`](DOWNLOADS.md)): FOLLOW on a novel's
DOWNLOAD row, FOLLOWING ✓ to stop (`src/lib/server/novels/follow.ts`).

- **Its plugin is asked** at once when it's turned on, then every six hours by
  FOLLOW's ten-minute step, beside the engine's followed manga and whatever
  the engine is doing (`followNew` in `server/downloads.ts`). The ask is
  `parseNovel` with every page of a paged plugin's, never the preview's kept
  answer: what's new is the question. When it was last asked is
  `novel_checks` (migration 46), the row's CHECKED … AGO. A plugin that fails
  isn't recorded as asked, so the next step asks again.

**REFRESH** is the look beside FOLLOW: `checkNovel` with `queue: false`
through `refreshSeries` (`src/lib/server/refresh.ts`), so a new chapter
becomes an entry and nothing downloads. A novel doesn't need to be followed to
be asked ([`DOWNLOADS.md`](DOWNLOADS.md), "REFRESH").

- **A chapter it lists that no entry is becomes one**, with ADD's own plan
  (`planNovel`) through the one writer, so it's numbered as ADD would have
  numbered it; nothing set on the series moves, a deleted chapter stays
  deleted (its tombstone), and the series' cover is left alone.
- **It's queued** unless read, fifty a series a run at most, oldest first, so
  the next ones to read come first (`followQueue`, as for manga).
- **Places.** A chapter's place is its number, or for an unnumbered one its
  place after the last numbered (an interlude after Ch. 7 is 7.5; a second
  one inserted before it makes them 7.001 and 7.002). So a chapter the
  source inserts can move another, and FOLLOW moves it. The book names every
  chapter's place, and a rescan applies the book's, so when one moved, the
  book's manifest is written again with the new places
  ([`IMPORT-EPUB.md`](IMPORT-EPUB.md), "tsundoku's own novels"). The rewrite
  follows the book, not the move: a check that moves nothing still writes the
  book again when its manifest names a chapter at a place the chapter's row no
  longer has. So a rewrite refused for want of room, which leaves the rows at
  their new places, the book at its old ones and the check recorded, is made
  at the next check (six hours later, at REFRESH, or sooner with the next
  chapter's own write), not only when a chapter moves again. A check queues
  what it found before it touches the book, so a refused rewrite never keeps
  a new chapter out of the queue. A catch-up rewrite (nothing moved this
  time) that is refused again fails nothing: FOLLOW and REFRESH still say
  what was added, and the next check tries again. A rewrite refused on a
  check that did move a chapter is still that check's failure, after its
  queueing. Only the book's
  manifest is read for it, not its chapters' documents. A chapter the book
  doesn't name yet is no difference: it is named at the book's next write. A
  book with no manifest to read is written again only on a move, as before.

Measured live through the real host on a 1,619-chapter and a 375-chapter
novel, each with its newest two chapters taken out of the library: FOLLOW
found them again in under a second, queued both, and the worker downloaded
them. Some sites (Wuxia World among them) keep chapters for paying readers:
what a plugin answers for one may be the site's teaser, and nothing in
tsundoku can tell.

`tests/novel-download-db.spec.ts` ("following a novel": asked at once and every
six hours, new chapters made entries and queued oldest first and never twice,
a moved interlude written into the book and kept by a rescan, a failing plugin
asked again, an unfollowed novel left alone),
`tests/novel-download-tab-db.spec.ts` ("FOLLOW rewriting a book that does not
hold its rows’ places": a rewrite refused for room made at the next check, in a
tab and on THIS PHONE, and a check that finds the book in step leaving it byte
for byte) and the FOLLOW cell in `tests/browse-novels.e2e.ts`.

## Limits

- The book carries no cover of its own (tsundoku's tiles have theirs).
- Without the engine set up there's no BROWSE, so no novels either, though
  nothing in the novel worker needs it.
- A plugin's own settings (`pluginSettings`, a few have them) aren't offered.
- Page mode sends no request headers (`PageRequest` is
  `{ url, method?, postData? }`), so a site whose POST needs one, such as
  `X-Requested-With`, cannot be read through it.
- Free Web Novel's chapter pages don't come through page mode: the solver's
  browser does not return from navigating to a chapter within its timeout,
  though it does for the novel page. A plain request gets the chapter, but
  the host's own fetch does not: it is a check to Node's fetch under a
  browser's user agent ("Measured live"), so page mode is, with its current
  user agent, the only way the host has to it. Why the browser does not return is not known.
- Covers and a chapter's pictures are fetched by the server, not through the
  solver, so a site that checks those too leaves them out.
