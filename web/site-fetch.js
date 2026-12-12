// Fetching another site from the web edition's server (doc/WEB-EDITION.md,
// "Other sites"). Server code fetches sites as it does on a computer: a
// repository's index, an extension, a catalogue's API. In a browser that
// fetch is held to the browser's cross-site rules, which most sites refuse,
// and it carries none of the site's cookies. So, in the server worker:
//
//   this origin      → the browser's own fetch (the app's static files)
//   anything else    → the leading tab's fetcher extension, with the
//                      browser's cookies, through web/boot.js
//   no fetcher       → the browser's own fetch after all: a site that allows
//                      cross-site reads (a repository on GitHub's raw files
//                      does) still answers; one that does not fails as a
//                      network error, as it would for the self-hosted app
//                      with no network.
//
// The tab answers in the same text frame as the engine (web/engine-frame.js).
//
// A novel plugin's requests take another door, `fetchForPlugin` (below): the
// app's own server code may reach the app's origin, and fall back to the
// browser's fetch, and a plugin may do neither.
import { ipVersion, isLocalName, isPublicIp } from '../src/lib/server/public-ip.ts';
import { decodeAnswer, encodeHead, toBase64 } from './engine-frame.js';
import { boundedRange } from './engine-port.js';

/** What the tab answers when it has no fetcher to send a request through. */
export const NO_FETCHER = 'ERR no fetcher';

/** A request a plugin may not make, refused before anything is sent, or an answer it may not see. */
export class RefusedRequest extends Error {}

/** The most of an answer a plugin is given: a page or a picture, never a video. Held whole, as base64. */
export const PLUGIN_ANSWER_BYTES = 32 * 1024 * 1024;

/** Asks the app's own HTTP client to refuse private addresses (NativeFetch.kt): its other callers may reach them. */
export const PUBLIC_ONLY = 'X-Tsundoku-Public';

const FINAL_URL = 'x-tsundoku-final-url';
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * [address] as a plugin may ask for it: http(s), on the internet, and not
 * tsundoku itself. The rule for an address is `checkPublic`'s in the web
 * edition (src/lib/server/net-guard.ts), from the same definitions; where a
 * name leads is the fetcher's and the app's to check, since a tab can't
 * resolve one. Two more hosts are refused: this origin's, whose requests are
 * the library itself, and every `.invalid` name, which is where this edition
 * keeps its engine and the phone its library.
 * @param {string} address
 * @param {string} own this origin
 */
export function pluginAddress(address, own) {
	let url;
	try {
		url = new URL(address);
	} catch {
		throw new RefusedRequest('refused: not an address');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:')
		throw new RefusedRequest(`refused: ${url.protocol}`);
	const named = (/** @type {string} */ host) => host.toLowerCase().replace(/\.$/, '');
	const host = named(url.hostname.replace(/^\[|\]$/g, ''));
	const local = ipVersion(host) ? !isPublicIp(host) : isLocalName(host);
	if (local || host.endsWith('.invalid') || host === named(new URL(own).hostname))
		throw new RefusedRequest(`refused: ${url.hostname} is not on the internet`);
	return url;
}

/** What a `Request` made in a browser drops without a word, and a video's host checks. */
const DROPPED = new Set(['referer', 'origin', 'cookie']);

/**
 * The headers of `given` that the `Request` made from it has not `kept`. Their
 * values were checked when it was made, less the space around them.
 * @param {HeadersInit | undefined} given
 * @param {Headers} kept
 * @returns {[string, string][]}
 */
function droppedHeaders(given, kept) {
	if (!given || given instanceof Headers) return [];
	const pairs = Array.isArray(given) ? given : Object.entries(given);
	return pairs
		.map(([k, v]) => /** @type {[string, string]} */ ([k.toLowerCase(), String(v).trim()]))
		.filter(([k]) => DROPPED.has(k) && !kept.has(k));
}

/**
 * @param {{
 *   native: typeof fetch,
 *   origin: string,
 *   post: (message: { type: 'tsundoku-site-fetch', id: number, head: string, body: string }) => void,
 *   local?: boolean
 * }} deps `origin` is this worker's own; `post` reaches the leading tab;
 *   `local` when the app's HTTP client answers it rather than a fetcher
 */
export function siteFetch({ native, origin, post, local = false }) {
	/** @type {Map<number, (answer: string) => void>} */
	const pending = new Map();
	let next = 1;

	/** The tab's answer to a request (`tsundoku-site-fetched`). @param {{ id: number, answer: string }} data */
	function answered(data) {
		const settle = pending.get(data.id);
		pending.delete(data.id);
		settle?.(String(data.answer));
	}

	/** Asks the leading tab. @param {string} head @param {string} body @returns {Promise<string>} */
	const ask = (head, body) =>
		new Promise((resolve) => {
			const id = next++;
			pending.set(id, resolve);
			post({ type: 'tsundoku-site-fetch', id, head, body });
		});

	/**
	 * The app's own server code fetching a site. A video's open range is asked
	 * a slice at a time, as the engine's is (web/engine-port.js): the fetcher
	 * holds an answer whole.
	 * @param {RequestInfo | URL} input
	 * @param {RequestInit} [init]
	 * @returns {Promise<Response>}
	 */
	async function fetchSite(input, init) {
		const request = new Request(input, init);
		if (new URL(request.url).origin === origin) return native(request);
		const body =
			request.method === 'GET' || request.method === 'HEAD'
				? ''
				: toBase64(new Uint8Array(await request.clone().arrayBuffer()));
		const headers = [...request.headers, ...droppedHeaders(init?.headers, request.headers)].map(
			([k, v]) => /** @type {[string, string]} */ ([k, k === 'range' ? boundedRange(v) : v])
		);
		const answer = await ask(encodeHead(request.method, request.url, headers), body);
		if (answer === NO_FETCHER) return native(request);
		const r = decodeAnswer(answer);
		// What fetch throws when the network fails: the server code already
		// says "the site did not answer" for it.
		if ('error' in r) throw new TypeError(`fetch failed: ${r.error}`);
		const empty = r.status === 204 || r.status === 205 || r.status === 304;
		return new Response(empty ? null : r.body, { status: r.status, headers: r.headers });
	}

	/**
	 * A novel plugin's request (web/plugin-host.js). Everything in it is the
	 * plugin's word, so it is checked here, outside the box the plugin runs in:
	 * the address before anything is sent and again where a redirect ended, and
	 * the method and headers for a line break, which would add lines of its own
	 * to the frame. It goes to the tab or nowhere: the browser's own fetch
	 * would follow a redirect with nobody looking at the hops. Headers stay
	 * pairs, since a `Request` made here would drop the Referer, the Origin and
	 * the Cookie without a word.
	 * @param {{ method: unknown, url: unknown, headers: unknown, body: unknown }} asked `body` in base64
	 * @returns {Promise<{ status: number, headers: [string, string][], body: Uint8Array<ArrayBuffer>, url: string }>}
	 */
	async function fetchForPlugin({ method, url: address, headers, body }) {
		const url = pluginAddress(String(address), origin).href;
		if (typeof method !== 'string' || !TOKEN.test(method) || typeof body !== 'string')
			throw new RefusedRequest('refused: not a request');
		/** @type {[string, string][]} */
		const sent = [];
		for (const pair of Array.isArray(headers) ? headers : []) {
			const [name, value] = Array.isArray(pair) ? pair.map(String) : [];
			if (!TOKEN.test(name ?? '') || /[\r\n\0]/.test(value ?? ''))
				throw new RefusedRequest('refused: not a header');
			// Ours between the page and what sends its requests, never a site's.
			if (!name.toLowerCase().startsWith('x-tsundoku-')) sent.push([name, value ?? '']);
		}
		if (local) sent.push([PUBLIC_ONLY, '1']);
		const answer = await ask(encodeHead(method, url, sent), body);
		if (answer === NO_FETCHER)
			throw new RefusedRequest(
				'a novel source is read through the tsundoku fetcher, and this browser has none'
			);
		if (answer.length > (PLUGIN_ANSWER_BYTES * 4) / 3)
			throw new RefusedRequest(`refused: more than ${PLUGIN_ANSWER_BYTES / 1024 / 1024} MB`);
		const r = decodeAnswer(answer);
		if ('error' in r) {
			if (r.error.startsWith('refused: ')) throw new RefusedRequest(r.error);
			throw new TypeError(r.error);
		}
		// A site can send this header too: each is checked, and the last is the
		// one added on the way here.
		const ends = r.headers.filter(([k]) => k.toLowerCase() === FINAL_URL).map(([, v]) => v);
		for (const end of ends) pluginAddress(end, origin);
		return {
			status: r.status,
			headers: r.headers.filter(([k]) => !/^(set-cookie2?|x-tsundoku-.*)$/i.test(k)),
			body: r.body,
			url: ends.at(-1) ?? url
		};
	}

	return { fetch: fetchSite, fetchForPlugin, answered };
}

/**
 * @template F
 * @typedef {{ state: string, fetcher?: F, late?: Promise<Link<F> | null> }} Link
 */

/**
 * The leading tab's one connection to the fetcher, shared by the engine and
 * the server's site requests. A missing fetcher is remembered until `retry()`
 * (the tab calls it on focus), so a page of site requests does not wait for
 * the fetcher's hello once per request; but one whose hello came after the
 * wait (`late`, src/lib/web/fetcher-client.ts) is used from then on, with no
 * focus needed.
 * @template {{ close?: () => void }} F
 * @param {() => Promise<Link<F>>} connect
 */
export function fetcherConnection(connect) {
	/** @type {Promise<Link<F>> | null} */
	let connection = null;

	function open() {
		const mine = connect();
		connection = mine;
		void mine.then(
			(first) =>
				first.late?.then((hello) => {
					if (!hello) return;
					// Asked again meanwhile: that connection has its own hello.
					if (connection === mine) connection = Promise.resolve(hello);
					else hello.fetcher?.close?.();
				}),
			() => {}
		);
		return mine;
	}

	return {
		get() {
			return connection ?? open();
		},
		/** Ask again on the next `get()`, unless one is ready already. */
		async retry() {
			const asked = connection;
			const now = await asked;
			// Unless a late hello, or another retry, has replaced it meanwhile.
			if (now?.state !== 'ready' && connection === asked) connection = null;
		}
	};
}
