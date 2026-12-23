import { error, redirect, type Handle, type ServerInit } from '@sveltejs/kit';
import { building } from '$app/environment';
import { getDb } from '$lib/server/db';
import { closeDeadJobs } from '$lib/server/import/write';
import { startRelationsFill } from '$lib/server/relations-fill';
import { startTmdbFill } from '$lib/server/tmdb-fill';
import { startKeepLane } from '$lib/server/opds/keep';
import { sweepPartials } from '$lib/server/partials';
import { sequence } from '@sveltejs/kit/hooks';
import { defineCustomServerStrategy } from '$lib/paraglide/runtime';
import { paraglideMiddleware } from '$lib/paraglide/server';
import {
	LANGUAGES_HEADER,
	languagesFromHeader,
	localeFromCookieHeader,
	tabLocale
} from '$lib/i18n/locale';
import {
	SESSION_COOKIE,
	authMode,
	currentLogin,
	friendAuthed,
	friendLogin,
	isValidSession
} from '$lib/server/auth';
import { foreignHost, loopbackRedirect } from '$lib/server/bind';
import { friendPaired, pairedBy, readPaired, tailnetDoor } from '$lib/server/pairing';
import { lanHosts, viaLan } from '$lib/server/wifi';
import { isRevealed, themeOf } from '$lib/server/prefs';

const PUBLIC_PATHS = new Set(['/login', '/setup']);
/** A phone's camera opens /pair/<code> before it's signed in (doc/WIFI.md). */
const isPublic = (path: string) => PUBLIC_PATHS.has(path) || path.startsWith('/pair/');

/**
 * Every route is behind the shared token except the login form itself; on a
 * friend's install, behind their password, or none (doc/SIGN-IN.md), and
 * SET UP until they've chosen.
 *
 * Binding to the tailnet address is done by scripts/serve.ts; this is the
 * second lock.
 */
const guard: Handle = async ({ event, resolve }) => {
	// A friend's install answers on localhost only (scripts/serve.ts, local mode).
	// Over Wi-Fi only through serve.ts's listeners (doc/WIFI.md), which say so.
	const lan = viaLan(event.request.headers);
	event.locals.via = lan ? 'lan' : 'local';
	const localOrigin = process.env.TSUNDOKU_ORIGIN ?? process.env.ORIGIN;
	if (process.env.TSUNDOKU_SERVE === 'local' && localOrigin) {
		const host = event.request.headers.get('host');
		if (lan) {
			// The address the phone was given, and nothing else (DNS rebinding).
			if (!host || !lanHosts().includes(host)) error(403, 'not this app');
		} else {
			const to = loopbackRedirect(host, localOrigin);
			if (to) redirect(308, `http://${to}${event.url.pathname}${event.url.search}`);
			// Another site's name pointed at this computer (bind.ts, foreignHost).
			if (foreignHost(host, localOrigin)) error(403, 'not this app');
		}
	}

	const path = event.url.pathname;
	let authed: boolean;
	event.locals.paired = null;
	if (friendLogin()) {
		// A friend's install (doc/SIGN-IN.md): SET UP until a password, or none, is chosen.
		const login = currentLogin();
		// A phone paired over Wi-Fi signs in with its own cookie (doc/WIFI.md),
		// named for this origin (readPaired moves one paired before it).
		const paired = readPaired(event.cookies, event.url, (t) => friendPaired(lan, t));
		event.locals.paired = paired;
		authed = !!paired || friendAuthed(login, event.cookies.get(SESSION_COOKIE), lan);
		if (!login) {
			// Set up on the computer itself; Wi-Fi can't be on before that anyway.
			if (lan) error(403, 'tsundoku is not set up yet');
			if (path !== '/setup') {
				if (path.startsWith('/api/')) error(401, 'not set up');
				redirect(303, '/setup');
			}
		}
	} else {
		const mode = authMode();
		if (!mode.configured && !mode.devBypass) {
			error(503, 'TSUNDOKU_TOKEN is not configured');
		}
		// A TV that paired on the tailnet signs in with its own cookie
		// (doc/SIGN-IN.md). Only a request that names the instance's own public host
		// gets that way in: in https mode the app is on 127.0.0.1 behind tailscale
		// serve, so every request -- tailnet ones included -- comes from loopback and
		// the address cannot tell them apart. No origin known, no way in: the cookie
		// signs nothing in (tailnetDoor). The cookie is this origin's, and readPaired
		// moves one paired before it.
		const paired = tailnetDoor(process.env.ORIGIN, event.request.headers.get('host'))
			? readPaired(event.cookies, event.url, (t) => pairedBy(t))
			: null;
		event.locals.paired = paired;
		authed =
			!!paired ||
			(mode.configured ? isValidSession(event.cookies.get(SESSION_COOKIE)) : mode.devBypass);
	}

	event.locals.authed = authed;

	if (!authed && !isPublic(path)) {
		if (path.startsWith('/api/')) error(401, 'unauthorized');
		redirect(303, `/login?next=${encodeURIComponent(path + event.url.search)}`);
	}

	// The theme is on <html> in the first byte, so light mode never flashes dark.
	const theme = themeOf(event.cookies);
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('<html ', `<html data-theme="${theme}" `)
	});
	const page = preloadsInHead(response);
	// Anything rendered while reveal is on may show hidden titles: no copy of
	// it is kept anywhere, the service worker's offline screens included
	// (doc/OFFLINE.md).
	if (isRevealed(event.cookies)) {
		try {
			page.headers.set('cache-control', 'no-store');
		} catch {
			// An immutable response (a fetch passed through): nothing of ours to store.
		}
	}
	return page;
};

/**
 * A rendered page's modulepreloads, moved from its `link` header into its
 * `<head>`. SvelteKit writes them into the head only for a prerendered page;
 * a rendered one carries them in the header alone, which grows with every
 * message module a screen shares (Paraglide's message modules) and outgrew
 * the 16 KB a Node client reads, and the 4 to 8 KB a proxy buffers. As tags
 * they are the same preloads, read as the head is parsed. The body is passed
 * through as a stream, so a page that streams still does: the tags go in
 * before the first `</head>`. The header's style preloads are dropped with
 * it: their stylesheets are `<link>`s in the head already.
 */
export function preloadsInHead(response: Response): Response {
	const link = response.headers.get('link');
	const html = response.headers.get('content-type')?.startsWith('text/html') ?? false;
	if (!link || !html || !response.body) return response;
	const tags = modulepreloadTags(link);
	const headers = new Headers(response.headers);
	headers.delete('link');
	// The body grows by the tags; whatever counted it no longer does.
	headers.delete('content-length');
	return new Response(tags ? intoHead(response.body, tags) : response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

/** The `<link rel="modulepreload">` tags a `link` header's modulepreload entries say. */
export function modulepreloadTags(link: string): string {
	const tags: string[] = [];
	for (const entry of link.split(/,\s*(?=<)/)) {
		const at = /^<([^>]*)>(.*)$/.exec(entry.trim());
		if (!at || !/;\s*rel="?modulepreload"?/.test(at[2])) continue;
		const href = at[1].replace(/&/g, '&amp;').replace(/"/g, '&quot;');
		tags.push(`<link rel="modulepreload" href="${href}">`);
	}
	return tags.join('\n\t\t');
}

/** [body] with [tags] before its first `</head>`, read as it arrives. */
function intoHead(body: ReadableStream<Uint8Array>, tags: string): ReadableStream<Uint8Array> {
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	let held = '';
	let placed = false;
	return body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, out) {
				// Every chunk goes through the one decoder, after the head too: it
				// holds a character split across chunks, and a chunk passed raw
				// after it would lose that character's first bytes.
				const text = decoder.decode(chunk, { stream: true });
				if (placed) {
					if (text) out.enqueue(encoder.encode(text));
					return;
				}
				held += text;
				const at = held.indexOf('</head>');
				if (at < 0) return;
				out.enqueue(encoder.encode(held.slice(0, at) + tags + '\n\t' + held.slice(at)));
				held = '';
				placed = true;
			},
			flush(out) {
				// What the decoder still holds; and a page with no head, as it came.
				held += decoder.decode();
				if (held) out.enqueue(encoder.encode(held));
			}
		})
	);
}

// The device's own choice of language, then the browser's (doc/I18N.md). The
// web edition's shell is built once, so its tab decides before the app starts
// (web/boot.js); its server decides the same way from the same cookie and the
// tab's languages, and never reads Accept-Language, which each browser's
// service worker relays its own way.
defineCustomServerStrategy('custom-choice', {
	getLocale: (request) => {
		const cookie = request?.headers.get('cookie') ?? null;
		if (!__WEB_EDITION__) return localeFromCookieHeader(cookie);
		const languages =
			languagesFromHeader(request?.headers.get(LANGUAGES_HEADER)) ??
			globalThis.navigator?.languages;
		return tabLocale(cookie, languages);
	}
});

/**
 * The language first, so a refusal or a redirect above is in it too. The
 * client reads <html lang> rather than deciding again (hooks.client.ts).
 */
const language: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ request, locale }) => {
		event.request = request;
		return resolve(event, {
			transformPageChunk: ({ html }) => html.replace('%lang%', locale)
		});
	});

export const handle = sequence(language, guard);

/**
 * An import runs inside the served app (startScan), so a job still open when
 * the app starts belongs to a process that is gone (doc/IMPORT-MIHON.md).
 *
 * The relation cache fills from here (doc/LINKS.md, "How the cache fills"), on
 * every install, a friend's included, and so do TMDB's links (`tmdb-fill.ts`). Never while building: SvelteKit runs
 * this hook for a prerender, where there is nothing to fill for.
 *
 * A server's books kept offline download from here too (doc/OPDS.md, "Kept
 * offline"): their lane needs no engine, so it starts with the server, and a
 * book a restart left half-way goes back to the queue at once.
 */
export const init: ServerInit = () => {
	const closed = closeDeadJobs(getDb());
	if (closed > 0) console.log(`[import] closed ${closed} import left unfinished by the last run`);
	if (!building) {
		// Before any writer starts: what a stopped process was writing (doc/DOWNLOADS.md).
		// Never the reason the server doesn't start: what it leaves, the next start takes.
		try {
			const swept = sweepPartials().length;
			if (swept > 0)
				console.log(
					`[downloads] took ${swept} file${swept === 1 ? '' : 's'} left half-written by the last run`
				);
		} catch (e) {
			console.error(`[downloads] the start-up sweep failed: ${(e as Error).message}`);
		}
		startRelationsFill();
		// Films and shows: no key, no request; the first tick after one is the backfill.
		startTmdbFill();
		startKeepLane();
	}
};
