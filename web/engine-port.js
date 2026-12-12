// The engine, as the server code sees it (doc/WEB-EDITION.md, "The engine").
// tsundoku's engine client (src/lib/server/engine/client.ts) talks to the
// extension engine over HTTP at ENGINE_URL. In the web edition the engine runs
// in a worker of the leading tab, so ENGINE_URL names an origin that exists
// nowhere (ENGINE_ORIGIN), and this replaces the server worker's fetch for
// that origin with a message to the engine's worker, over a MessagePort the
// tab hands over. Every other fetch is the browser's own.
//
// The engine is `off` (no fetcher, or no engine in this build), `starting`
// (about 7 to 20 s on a visit), `ready`, or `failed`. Off and failed fail a
// call at once, as an engine that is down does for the self-hosted app, so its
// screens say what they already say; starting holds the call until it is
// ready, so a source's page fills in instead of failing in the first seconds.
// The app's questions about the engine itself (STATUS) are not held: each is
// asked with a second or so to answer, and its asker reads a failure as
// nothing to say. Held, BROWSE, which asks one, waited for the whole start.
// The call's own signal is not read: the time it allows a source would run
// out while the engine starts, and the source would be blamed for it.
import { decodeAnswer, encodeHead, toBase64 } from './engine-frame.js';

export const ENGINE_ORIGIN = 'http://engine.tsundoku.invalid';

/** The engine's own state, asked by screens that draw without it. */
const STATUS = new Set(['/challenges', '/capabilities', '/webview']);

/** How long a call waits for an engine that is starting. */
export const STARTING_WAIT_MS = 120_000;

/**
 * The most of a video one call asks for (doc/ANIME.md, "How a video travels
 * in a tab and on the phone", has the measurements). Every hop below this
 * port holds an answer whole, as base64 text, and nothing reaches the page
 * before the whole of it has arrived, so this is both the memory a video costs
 * and the wait for its first byte.
 */
export const VIDEO_SLICE = 2 * 1024 * 1024;

/** A video the engine answers about: its address in the registry, not a page's call. */
const VIDEO = '/video/';

/**
 * Small by what they are, so asked for whole, with no range: a playlist, a
 * key, a track of subtitles. The engine names a playlist's addresses by what
 * they are for.
 */
const SMALL = /\.(?:m3u8|key|vtt|srt|ass|ssa)$/i;

/**
 * A call's headers, less `cf-proxy-url`: it names FlareSolverr, which a tab
 * has not got (a site's check is passed by the visitor in a tab of their own,
 * doc/WEB-EDITION.md).
 * @param {[string, string][]} headers
 */
const unsolved = (headers) => headers.filter(([k]) => k.toLowerCase() !== 'cf-proxy-url');

/**
 * The headers one call takes to the engine in a tab: for a video, a range of
 * a slice at most. An asker that counts on having all it asked for gets it
 * from several such calls (`inSlices`).
 * @param {string} path
 * @param {[string, string][]} headers
 * @returns {[string, string][]}
 */
export function engineHeaders(path, headers) {
	const out = unsolved(headers);
	if (!path.startsWith(VIDEO)) return out;
	const i = out.findIndex(([k]) => k.toLowerCase() === 'range');
	const asked = i < 0 ? '' : out[i][1];
	// A suffix range ("bytes=-500") is bounded already; anything else that is
	// not "start-end" is asked from its start.
	if (/^bytes=-\d+$/.test(asked)) return out;
	const r = rangeOf(asked) ?? { start: 0, end: null };
	const range = /** @type {[string, string]} */ ([
		'range',
		`bytes=${r.start}-${Math.min(r.end ?? Infinity, r.start + VIDEO_SLICE - 1)}`
	]);
	if (i < 0) out.push(range);
	else out[i] = range;
	return out;
}

/** A `Range` of one part with a start: `end` is null when it is open. @param {string | null} range */
function rangeOf(range) {
	const m = /^bytes=(\d+)-(\d*)$/.exec((range ?? '').trim());
	if (!m) return null;
	return { start: Number(m[1]), end: m[2] === '' ? null : Number(m[2]) };
}

/**
 * An open range ("bytes=N-", what a `<video>` asks) as its first slice. A 206
 * of less than was asked, with the true total, is a whole answer to it: the
 * browser plays what came and asks again from where it ended. Any other range
 * is left as it is, since its asker counts on having all of it.
 * @param {string} range
 */
export function boundedRange(range) {
	const r = rangeOf(range);
	return r && r.end === null ? `bytes=${r.start}-${r.start + VIDEO_SLICE - 1}` : range;
}

/** `headers` with its `Range` set to `range`, or taken out. @param {[string, string][]} headers @param {string} [range] @returns {[string, string][]} */
function withRange(headers, range) {
	const rest = headers.filter(([k]) => k.toLowerCase() !== 'range');
	return range ? [...rest, ['range', range]] : rest;
}

/** @param {[string, string][]} headers @param {string} name */
const headerOf = (headers, name) => headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? null;

/** What a 206 says it holds; `total` is null for "*". @param {[string, string][]} headers */
function contentRange(headers) {
	const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(headerOf(headers, 'content-range') ?? '');
	if (!m) return null;
	return { start: Number(m[1]), end: Number(m[2]), total: m[3] === '*' ? null : Number(m[3]) };
}

/** @typedef {{ status: number, headers: [string, string][], body: Uint8Array<ArrayBuffer> }} Answer */

/**
 * All of what was asked, slice after slice, as one body: for a request with no
 * `Range` (a segment, whose asker takes what comes as the whole of it) and for
 * a bounded one longer than a slice (`#EXT-X-BYTERANGE`). The first slice is
 * asked before this answers, so a refusal keeps its status; each next one only
 * when the reader has taken the last, and none once it stopped reading.
 *
 * A slice that fails, answers something else or starts elsewhere ends the body
 * in an error: the reader then knows, where a body cut short would be played.
 *
 * @param {(range: string) => Promise<Answer>} ask one call, for a slice
 * @param {() => Promise<Answer>} askWhole one call for all that was asked, as it was asked
 * @param {{ start: number, end: number } | null} wanted the range asked for, or null for everything
 * @returns {Promise<Response>}
 */
async function inSlices(ask, askWhole, wanted) {
	const from = wanted?.start ?? 0;
	/** The range of the slice that starts at `at`. @param {number} at */
	const sliceAt = (at) =>
		`bytes=${at}-${Math.min(at + VIDEO_SLICE - 1, wanted?.end ?? Number.MAX_SAFE_INTEGER)}`;

	const first = await ask(sliceAt(from));
	// Asked for no range, an empty file refuses ours: the plain question is the caller's own.
	if (first.status === 416 && !wanted) return responseOf(await askWhole());
	// A host that ignores `Range` sent everything (200), and a refusal is the
	// caller's to read: passed on, and nothing more is asked.
	if (first.status !== 206) return responseOf(first);

	const got = contentRange(first.headers);
	if (got && got.start !== from) throw new TypeError('fetch failed: the host sent another range');
	// The engine rewrites a playlist's addresses (and mends a damaged segment)
	// and leaves the original's Content-Range on it, so that header is not this
	// body's: whole when the original was, else asked for in one piece.
	const rewritten =
		/mpegurl/i.test(headerOf(first.headers, 'content-type') ?? '') ||
		(got !== null && got.end - got.start + 1 !== first.body.length);
	if (rewritten) {
		const cut = !got || got.total === null || got.end + 1 < got.total;
		const whole = cut ? await askWhole() : first;
		if (wanted) return responseOf(whole);
		return responseOf({
			status: whole.status === 206 ? 200 : whole.status,
			headers: whole.headers.filter(([k]) => k.toLowerCase() !== 'content-range'),
			body: whole.body
		});
	}

	const total = got?.total ?? null;
	/** The byte after the last one wanted, when it is known. */
	const until =
		total === null
			? wanted
				? wanted.end + 1
				: null
			: Math.min(total, (wanted?.end ?? total - 1) + 1);
	/** The first slice, less anything past what was asked (a host that answered more). */
	const start = until === null ? first.body : first.body.subarray(0, until - from);
	let at = from + start.length;
	/** Whether what has come is everything. @param {number} length the last slice's */
	const ended = (length) =>
		(until !== null && at >= until) || (total === null && length < VIDEO_SLICE);

	/** @type {[string, string][]} */
	const headers = first.headers.filter(
		([k]) => !['content-range', 'content-length'].includes(k.toLowerCase())
	);
	const all = ended(start.length);
	if (wanted)
		headers.push([
			'content-range',
			`bytes ${from}-${(all ? at : /** @type {number} */ (until)) - 1}/${total ?? '*'}`
		]);
	if (all || total !== null)
		headers.push(['content-length', String((all ? at : /** @type {number} */ (until)) - from)]);
	const status = wanted ? 206 : 200;
	if (all) return responseOf({ status, headers, body: start });

	let stopped = false;
	/** @type {Uint8Array<ArrayBuffer> | null} */
	let ready = start;
	const body = new ReadableStream(
		{
			async pull(c) {
				if (ready) {
					c.enqueue(ready);
					ready = null;
					return;
				}
				const next = await ask(sliceAt(at));
				if (stopped) return;
				// Past the end of a file whose length nobody said.
				if (next.status === 416 && total === null) return c.close();
				const part = contentRange(next.headers);
				if (
					next.status !== 206 ||
					next.body.length === 0 ||
					next.body.length > VIDEO_SLICE ||
					(part && (part.start !== at || part.end - part.start + 1 !== next.body.length)) ||
					(part && part.total !== null && total !== null && part.total !== total)
				)
					throw new TypeError('fetch failed: the rest of the video did not come');
				at += next.body.length;
				c.enqueue(next.body);
				if (ended(next.body.length)) c.close();
			},
			cancel() {
				stopped = true;
			}
		},
		// Nothing ahead of the reader.
		{ highWaterMark: 0 }
	);
	return new Response(body, { status, headers });
}

/** @param {Answer} r */
function responseOf(r) {
	const empty = r.status === 204 || r.status === 205 || r.status === 304;
	return new Response(empty ? null : r.body, { status: r.status, headers: r.headers });
}

/** Where a request goes; a relative address is this origin's, so not the engine's. @param {RequestInfo | URL} input */
function originOf(input) {
	try {
		return new URL(input instanceof Request ? input.url : String(input)).origin;
	} catch {
		return '';
	}
}

/** @typedef {'off' | 'starting' | 'ready' | 'failed'} EngineState */

/**
 * @param {typeof fetch} browserFetch the fetch to keep for every other origin
 * @param {{ waitMs?: number }} [options]
 */
export function enginePort(browserFetch, { waitMs = STARTING_WAIT_MS } = {}) {
	/** @type {MessagePort | null} */
	let port = null;
	/** @type {EngineState} */
	let state = 'off';
	let why = 'the engine has not been started';
	/** @type {Set<() => void>} */
	const waiting = new Set();
	/** @type {Map<number, (answer: string) => void>} */
	const pending = new Map();
	let next = 1;

	/**
	 * The tab's word on the engine: a new port when it starts one, then each
	 * change of state.
	 * @param {{ state: EngineState, why?: string }} update
	 * @param {MessagePort} [newPort]
	 */
	function set(update, newPort) {
		if (newPort) {
			port?.close();
			port = newPort;
			port.onmessage = ({ data }) => {
				const settle = pending.get(data?.id);
				pending.delete(data?.id);
				settle?.(String(data?.answer ?? 'ERR the engine answered nothing'));
			};
		}
		state = update.state;
		why = update.why ?? why;
		if (state !== 'starting') {
			for (const wake of waiting) wake();
			waiting.clear();
		}
		if (state === 'off' || state === 'failed') {
			// Calls in flight die with the engine they were sent to.
			for (const settle of pending.values()) settle(`ERR the engine stopped: ${why}`);
			pending.clear();
		}
	}

	async function untilSettled() {
		if (state !== 'starting') return;
		await new Promise((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				resolve(undefined);
			};
			const timer = setTimeout(() => {
				waiting.delete(wake);
				resolve(undefined);
			}, waitMs);
			waiting.add(wake);
		});
	}

	/**
	 * One call into the engine, and its answer.
	 * @param {string} method
	 * @param {string} path
	 * @param {[string, string][]} headers
	 * @param {string} body in base64
	 * @returns {Promise<Answer>}
	 */
	async function ask(method, path, headers, body) {
		if (state !== 'ready' || !port)
			// What fetch throws when nothing listens: the client's "engine down".
			throw new TypeError(`fetch failed: the engine is ${state} (${why})`);
		const id = next++;
		const live = port;
		const answer = await new Promise((resolve) => {
			pending.set(id, resolve);
			live.postMessage({ id, head: encodeHead(method, path, headers), body });
		});
		const r = decodeAnswer(answer);
		if ('error' in r) throw new TypeError(`fetch failed: ${r.error}`);
		return r;
	}

	/** @param {Request} request */
	async function call(request) {
		const url = new URL(request.url);
		if (!STATUS.has(url.pathname)) await untilSettled();
		const { method } = request;
		const path = url.pathname + url.search;
		const given = /** @type {[string, string][]} */ ([...request.headers]);
		if (method === 'GET' && url.pathname.startsWith(VIDEO)) {
			const range = request.headers.get('range');
			const asked = rangeOf(range);
			/** @param {string} r */
			const slice = (r) => ask(method, path, engineHeaders(url.pathname, withRange(given, r)), '');
			const whole = () => ask(method, path, unsolved(given), '');
			if (range) {
				// An open range: one slice, and the player asks for the next.
				// Within a slice, or a shape only the host reads: as it is.
				if (!asked || asked.end === null) return responseOf(await slice(range));
				if (asked.end - asked.start < VIDEO_SLICE) return responseOf(await slice(range));
				return inSlices(slice, whole, { start: asked.start, end: asked.end });
			}
			if (SMALL.test(url.pathname)) return responseOf(await whole());
			return inSlices(slice, whole, null);
		}
		const body =
			method === 'GET' || method === 'HEAD'
				? ''
				: toBase64(new Uint8Array(await request.arrayBuffer()));
		return responseOf(await ask(method, path, engineHeaders(url.pathname, given), body));
	}

	/** @type {typeof fetch} */
	const fetchWithEngine = (input, init) => {
		// Any other origin's request goes on as it was given: a `Request` made
		// here would drop its Referer, Origin and Cookie without a word.
		if (originOf(input) !== ENGINE_ORIGIN) return browserFetch(input, init);
		return call(new Request(input, init));
	};

	return {
		fetch: fetchWithEngine,
		set,
		get state() {
			return state;
		}
	};
}
