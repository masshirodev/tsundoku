# The fetcher's store listings

Text to paste into the Chrome Web Store and Firefox Add-ons (AMO) for the
tsundoku fetcher, version 0.1.0 (card c1201; the owner's half is c1200). Each
claim is held to what the fetcher does (`doc/WEB-EDITION.md`, "The fetcher"):
change one with the other. The privacy policy is
https://tsundoku.masshiro.pro/fetcher/privacy/ (`doc/WEBSITE.md`).

The files to upload are built, not kept here: `yarn run build:fetcher`, then
zip `build-fetcher/store/` (Chrome) and `build-fetcher/store-firefox/`
(Firefox) from inside each folder. AMO's source archive is the files listed in
`BUILD.md` beside this one, with it at the root; a clean extract rebuilt both
folders byte for byte on 2026-11-30.

## Both stores

**Name:** tsundoku fetcher

**Summary** (Chrome's limit is 132 characters):

```
Makes network requests for the tsundoku web app at tsundoku.lt, with your browser's own cookies. Answers tsundoku's pages only.
```

**Description:**

```
The tsundoku fetcher is the network for tsundoku's web edition (https://tsundoku.lt), a reading library for manga, comics and novels that runs entirely in your browser, with nothing to install and no server.

A web page can't read other sites or send their cookies, so the web edition can't reach the sources you add to it on its own. The fetcher makes those requests for it: a URL, a method, headers and a body in; the status, headers and bytes out. It knows nothing about any source.

It answers tsundoku's own pages at https://tsundoku.lt and nothing else: no other page or site can use it. It sends the cookies your browser already keeps for the site being requested, as the browser itself would, and keeps nothing but the hosts on your own network you allowed. Before it reaches an address on your own network (a NAS, a router), it asks you in a window of its own.

Its toolbar button opens tsundoku, or brings its tab forward if it is already open.

No analytics, no tracking, no ads, and nothing sent anywhere but the sites the tsundoku tab asks for.

Privacy policy: https://tsundoku.masshiro.pro/fetcher/privacy/
```

**Category:** Chrome: Tools. Firefox: Other (or "Download Management" if a
reviewer prefers; the fetcher downloads nothing to disk itself).

**Icon:** `fetcher/icons/icon-128.png` (the store asks for 128 × 128).

**Homepage / support:** https://tsundoku.masshiro.pro/

## Chrome Web Store: Privacy practices tab

**Single purpose:**

```
Carry the network requests of the tsundoku web edition at https://tsundoku.lt, a reading library that runs in the browser, to the sites named by the sources the reader installed, with the browser's own cookies for those sites.
```

**Permission justifications:**

| Permission                            | Justification to paste                                                                                                                                                                                                                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host permission `<all_urls>`          | `The sources are chosen by the reader: each is a site they add an extension for in tsundoku, so the hosts can't be listed in advance. The fetcher only requests URLs that tsundoku's own page at https://tsundoku.lt asks for, and answers no other page.`                                                      |
| `cookies`                             | `To send the cookies the browser already keeps for the site being requested, including the ones a site keeps in its own partition (such as Cloudflare's clearance cookie), which a request made by an extension leaves out. It reads them only to build that request's Cookie header and copies none anywhere.` |
| `declarativeNetRequestWithHostAccess` | `To set the User-Agent, Referer and Origin a source requires on one request at a time, through a session rule scoped to that request and removed when it ends. fetch() can't set those headers itself.`                                                                                                         |
| `webRequest`                          | `To observe only the fetcher's own requests (tabId -1, never the reader's browsing): which address each one connected to, so it refuses one that lands on the reader's own network without their permission.`                                                                                                   |
| `storage`                             | `To keep the list of hosts on the reader's own network they allowed, on this device, which they can review and remove on the options page.`                                                                                                                                                                     |

**Remote code:** No, I am not using remote code. (Everything runs from the
package; it fetches data, never code.)

**Data usage** (what to tick, and why): tick **Authentication information**
(it handles the requested site's cookies to make each request) and **Website
content** (it carries the sites' responses back to the tsundoku page). Both
stay between the browser, the site and the tsundoku tab; none of it reaches
the developer. Then certify all three: not sold or transferred to third
parties, not used for purposes unrelated to the single purpose, not used for
creditworthiness or lending.

**Privacy policy URL:** https://tsundoku.masshiro.pro/fetcher/privacy/

**Trader status (EU):** Non-trader (não negociante). Free, no purchases, no
ads, published by an individual. Choosing trader would publish a business
address, phone and email on the listing.

## Firefox Add-ons (AMO)

**Upload:** `tsundoku-fetcher-firefox-0.1.0.zip`, listed ("On this site").
The manifest's add-on ID is `fetcher@tsundoku.lt`.

**Source code:** Yes, the files are generated. Upload
`tsundoku-fetcher-source-0.1.0.zip`.

**Notes to reviewer:**

```
The fetcher is the network for tsundoku's web edition (https://tsundoku.lt), a library app that runs entirely in the browser. It fetches only what that page asks for (content script matches https://tsundoku.lt/* only; the background answers only its own content script, in a top-level tab on that origin).

Build: see BUILD.md in the source archive (Node 24.16.0, Yarn 1.22.22, `yarn install --frozen-lockfile --ignore-scripts`, `yarn run build:fetcher`); build-fetcher/store-firefox/ matches the uploaded package byte for byte. The bundles are not minified.

Permissions: <all_urls> because the sources are sites the reader chooses; cookies to send the browser's own cookies for the requested site, including partitioned ones; declarativeNetRequestWithHostAccess to set User-Agent/Referer/Origin per request through session rules; webRequest and webRequestBlocking on the fetcher's own requests only (tabId -1) together with dns, to look a host up before sending and refuse one on the reader's own network unless they allowed it in the fetcher's own confirmation window; storage for that list of allowed hosts.

data_collection_permissions: none. Nothing is sent anywhere but the requested sites.
```

**License:** tsundoku's own, PolyForm Noncommercial 1.0.0 (`LICENSE`,
copyright masshirodev). AMO's list doesn't include it: choose "Other" /
"Custom License" and paste the text of `LICENSE`.

**Privacy policy:** paste the URL, or the policy's text if AMO wants it inline.
