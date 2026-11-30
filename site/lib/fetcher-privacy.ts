// The fetcher's privacy policy, at /fetcher/privacy/ (doc/WEBSITE.md, "The
// fetcher's privacy policy"). Both extension stores ask for one at a public
// address. What it says is held to what the fetcher does
// (doc/WEB-EDITION.md, "The fetcher"): change one with the other.

import { esc } from './data.ts';
import { head, wordmark } from './page.ts';

export type PrivacyInput = {
	/** Root-relative, since the page sits two folders down. */
	assets: { css: string; favicon: string };
	fonts: string;
	/** The day the text last changed, YYYY-MM-DD. */
	updated: string;
};

export function renderFetcherPrivacy(input: PrivacyInput): string {
	const u = esc(input.updated);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>tsundoku fetcher · privacy</title>
<meta name="description" content="What the tsundoku fetcher browser extension handles, keeps and sends.">
<meta name="color-scheme" content="dark light">
<link rel="icon" href="/${esc(input.assets.favicon)}" sizes="32x32">
${input.fonts}
<link rel="stylesheet" href="/${esc(input.assets.css)}">
</head>
<body>
<header class="bar">
${wordmark('a', ' href="/" aria-label="tsundoku, the website"')}
<span class="bar-fill"></span>
</header>
<main>
<section id="privacy" class="sec sec-first">
${head('THE FETCHER — PRIVACY', `UPDATED ${u}`)}
<h1>What the tsundoku fetcher handles, keeps and sends.</h1>
<p class="lead">The fetcher is a browser extension for tsundoku’s web edition at https://tsundoku.lt, which runs entirely in your browser. A web page can’t read other sites or send their cookies, so the fetcher makes those requests for it. That is all it does.</p>
</section>
<section class="sec">
${head('01 — WHAT IT HANDLES', 'REQUESTS · COOKIES · YOUR NETWORK')}
<p><strong>Requests.</strong> Only the ones tsundoku’s own pages at https://tsundoku.lt ask for, to the sites named by the sources you installed. It answers no other page, and nothing in another tab or site can use it.</p>
<p><strong>Cookies.</strong> When it makes a request to a site, it sends the cookies your browser already keeps for that site, as the browser itself would, and cookies the site sets in reply stay in your browser. It reads them only to make that one request and copies none anywhere.</p>
<p><strong>Your own network.</strong> Before it reaches an address on your own network, such as a NAS or a router, it asks you in a window of its own, which no web page can press. In Firefox it looks the host up in DNS first, to tell whether it is on your own network.</p>
</section>
<section class="sec">
${head('02 — WHAT IT KEEPS', 'ON THIS DEVICE ONLY')}
<p>The hosts on your own network you allowed, in the extension’s storage on this device, with when you allowed them. You can see and remove them on its options page. It keeps nothing else: no history, no browsing data, no identifiers.</p>
</section>
<section class="sec">
${head('03 — WHAT IT SENDS', 'NOTHING OF YOURS')}
<p>Nothing to tsundoku or to anyone else: no analytics, no telemetry, no ads, no tracking. A request goes only to the site it is addressed to, and its answer only back to the tsundoku tab that asked. It runs no code from outside the extension.</p>
<p>Nothing it handles is sold, shared or used for anything but the request you made.</p>
</section>
<section class="sec">
${head('04 — CONTACT', 'THE STORE LISTING')}
<p>Write to the developer at the contact address on the fetcher’s store listing.</p>
</section>
</main>
</body>
</html>
`;
}
