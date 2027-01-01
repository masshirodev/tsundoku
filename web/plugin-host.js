// The browser's host for LNReader plugins (doc/NOVELS.md, "The browser
// host"), in the web edition's server worker: what
// src/lib/server/novels/host.ts' child process is to the self-hosted app, and
// the same calls (`PluginHost` there).
//
//   this file           the plugin's file, the clocks, and every request
//      │  a port to the box, and one port to each worker, handed through
//   web/boot.js         makes the box's frame
//   plugin-frame.html   starts and ends workers; its policy lets nothing out
//   plugin-worker.js    one plugin, with LNReader's shims
//
// **A worker's word is its plugin's word.** Plugin code shares its worker with
// the runtime and can say anything on its port. So nothing a worker says is
// believed here: it speaks on a port of its own, which is how this file knows
// which plugin it is; an answer counts only for the call that is running; an
// address is checked here before it is sent; and the clocks are here, ending
// the worker from outside.
import { makeLine } from '../src/lib/in-line.ts';
import { RefusedRequest } from './site-fetch.js';

/** The limits, the Node host's where it has the same one. */
export const LIMITS = {
	/** The box's page, from the host to its first word. */
	boxMs: 15_000,
	/** The runtime's own start, before any of the plugin's code: its libraries are parsed here. */
	upMs: 30_000,
	/** The plugin's own code, loading. */
	loadMs: 5_000,
	/** A call, when the caller gives no limit. */
	callMs: 60_000,
	/** One request, its redirects included. */
	requestMs: 30_000,
	/** How long a plugin with nothing to do is kept: each holds its own copy of the libraries. */
	idleMs: 60_000,
	/** How many plugins are kept at once: past it, starting one ends one with nothing to do. */
	live: 8,
	/** How many of a plugin's requests are out at once, and how many more may wait. */
	requests: 8,
	waiting: 256,
	/** The longest message a worker may send. */
	text: 48 * 1024 * 1024,
	/**
	 * How many messages that answer nothing a worker may send before it is
	 * ended, requests refused past `waiting` among them.
	 */
	strays: 100
};

/** The agent the self-hosted app's host sends (plugin-host.cjs). */
export const USER_AGENT =
	'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

/**
 * Whether an answer is Cloudflare's check rather than the site's own, by the
 * Node host's rule: a 403 or a 503 that carries a marker, never the status
 * alone.
 * @param {{ status: number, headers: [string, string][], body: Uint8Array }} r
 */
export function isCheck(r) {
	if (r.status !== 403 && r.status !== 503) return false;
	if (r.headers.some(([k, v]) => k.toLowerCase() === 'cf-mitigated' && /challenge/i.test(v)))
		return true;
	const text = new TextDecoder().decode(r.body);
	return text.includes('__cf_chl') || text.includes('/cdn-cgi/challenge-platform/');
}

/**
 * What a reader can do about a site's check. Never the Node host's "(its
 * check could not be passed)": the source's page reads those words as a check
 * TRY AGAIN solves afresh (refused-check.ts), and there is no solver here.
 * @param {string} host @param {boolean} local
 */
export const checkWords = (host, local) =>
	local
		? `${host} asks for a browser check, which can't be passed on this phone yet`
		: `${host} asks for a browser check: open it in a tab, pass it, then try again`;

/** @param {number} ms @param {() => void} fn */
const after = (ms, fn) => {
	const timer = setTimeout(fn, ms);
	return () => clearTimeout(timer);
};

/** [promise], or [why] once [ms] have passed. @template T @param {Promise<T>} promise @param {number} ms @param {string} why @returns {Promise<T>} */
function within(promise, ms, why) {
	return new Promise((resolve, reject) => {
		const cancel = after(ms, () => reject(new Error(why)));
		promise.then(resolve, reject).finally(cancel);
	});
}

/** A promise settled from outside; a refusal nobody waits for is nobody's error. */
function settled() {
	/** @type {(v: any) => void} */ let resolve = () => {};
	/** @type {(e: Error) => void} */ let reject = () => {};
	const promise = new Promise((a, b) => ((resolve = a), (reject = b)));
	promise.catch(() => {});
	return { promise, resolve, reject };
}

const STOPPED = 'The plugin host stopped';

/**
 * @typedef {{
 *   key: number, port: MessagePort, ended: boolean,
 *   up: ReturnType<typeof settled>, loaded: ReturnType<typeof settled>,
 *   stage: 'starting' | 'loading' | 'ready',
 *   call: { id: number, resolve: (v: any) => void, reject: (e: Error) => void, check: string | null } | null,
 *   seen: number, out: number, waiting: any[], strays: number
 * }} Live a plugin's worker
 * @typedef {{
 *   file: string, live: Live | null, asked: number, stops: number,
 *   rest: () => void, since: number
 * }} Plugin
 */

/**
 * @param {{
 *   open: (port: MessagePort) => void,
 *   runtime: () => Promise<string>,
 *   read: (file: string) => string,
 *   fetch: (asked: { method: unknown, url: unknown, headers: unknown, body: unknown }) =>
 *     Promise<{ status: number, headers: [string, string][], body: Uint8Array<ArrayBuffer>, url: string }>,
 *   local?: boolean,
 *   limits?: Partial<typeof LIMITS>
 * }} deps `open` has the leading tab make a new box and gives it the port;
 *   `runtime` is web/plugin-worker.js as text; `fetch` is site-fetch.js'
 *   `fetchForPlugin`; `local` on the phone
 */
export function pluginHost({ open, runtime, read, fetch, local = false, limits = {} }) {
	// The app answers the engine and every site with eight threads: one plugin takes half at most.
	const max = { ...LIMITS, ...(local ? { requests: 4 } : {}), ...limits };
	/** @type {Map<string, Plugin>} */
	const plugins = new Map();
	/** One call at a time per plugin, keyed by its file (src/lib/in-line.ts): this host's own line. */
	const turn = makeLine();
	/** @type {{ control: MessagePort, ready: Promise<MessagePort> } | null} */
	let box = null;
	let nextKey = 1;
	let nextCall = 1;

	// ---- the box ----------------------------------------------------------------

	/** The box's control port, once its page has answered. */
	function boxed() {
		if (box) return box.ready;
		const { port1, port2 } = new MessageChannel();
		const ready = settled();
		port1.onmessage = ({ data }) => {
			if (data?.said === 'ready') ready.resolve(port1);
			// A worker that failed outside any call: its runtime did not start.
			else if (data?.said === 'error')
				for (const p of plugins.values())
					if (p.live?.key === data.key && p.live?.stage === 'starting')
						end(p, String(data.why || STOPPED));
		};
		/** @type {{ control: MessagePort, ready: Promise<MessagePort> }} */
		const mine = {
			control: port1,
			ready: within(ready.promise, max.boxMs, 'The page novel sources run in did not open')
		};
		box = mine;
		// The next call asks for a new one.
		mine.ready.catch(() => dropBox(mine));
		open(port2);
		return mine.ready;
	}

	/** Forgets a box that does not answer, and every worker in it. @param {{ control: MessagePort } | null} mine */
	function dropBox(mine) {
		if (!mine || box !== mine) return;
		for (const p of plugins.values()) end(p, STOPPED);
		mine.control.close();
		box = null;
	}

	/** Ends a plugin's worker, failing what it was doing with [why]. @param {Plugin} p @param {string} why */
	function end(p, why) {
		const live = p.live;
		if (!live) return;
		p.live = null;
		live.ended = true;
		// Closed first: whatever it still had to say is dropped with the port.
		live.port.close();
		box?.control.postMessage({ do: 'end', key: live.key });
		live.waiting = [];
		const e = new Error(why);
		live.up.reject(e);
		live.loaded.reject(e);
		live.call?.reject(e);
		live.call = null;
	}

	// ---- starting a plugin ------------------------------------------------------

	/** Room for one more: the plugin that has rested longest goes. */
	function makeRoom() {
		const held = [...plugins.values()].filter((p) => p.live);
		if (held.length < max.live) return;
		const resting = held.filter((p) => p.asked === 0).sort((a, b) => a.since - b.since);
		if (resting[0]) end(resting[0], STOPPED);
	}

	/** The plugin's worker, its code loaded. @param {Plugin} p @returns {Promise<Live>} */
	async function started(p) {
		if (p.live) return p.live;
		const stops = p.stops;
		const source = await within(runtime(), max.boxMs, 'What novel sources run on did not load');
		const control = await boxed();
		if (p.stops !== stops) throw new Error(STOPPED);
		makeRoom();
		const { port1, port2 } = new MessageChannel();
		/** @type {Live} */
		const live = {
			key: nextKey++,
			port: port1,
			ended: false,
			up: settled(),
			loaded: settled(),
			stage: 'starting',
			call: null,
			seen: 0,
			out: 0,
			waiting: [],
			strays: 0
		};
		p.live = live;
		port1.onmessage = ({ data }) => heard(p, live, data);
		try {
			control.postMessage({ do: 'start', key: live.key, source }, [port2]);
			const mine = box;
			await within(live.up.promise, max.upMs, 'The plugin host did not start').catch((e) => {
				// Nothing answered, the box perhaps: the next call has a new one.
				if (!live.ended) dropBox(mine);
				throw e;
			});
			live.stage = 'loading';
			// Its clock starts here: the libraries are loaded, and what follows is
			// the plugin's own code alone.
			port1.postMessage({ do: 'load', code: read(p.file) });
			await within(
				live.loaded.promise,
				max.loadMs,
				`Script execution timed out after ${max.loadMs}ms`
			);
			live.stage = 'ready';
			return live;
		} catch (e) {
			if (p.live === live) end(p, STOPPED);
			throw e;
		}
	}

	// ---- what a worker says -----------------------------------------------------

	/** @param {Plugin} p @param {Live} live @param {unknown} data */
	function heard(p, live, data) {
		if (live.ended) return;
		if (typeof data !== 'string' || data.length > max.text)
			return end(p, 'The plugin answered with more than it may');
		/** @type {any} */
		let m = null;
		try {
			m = JSON.parse(data);
		} catch {
			// Counted below.
		}
		if (m?.up === true && live.stage === 'starting') return live.up.resolve(true);
		if (typeof m?.loaded === 'boolean' && live.stage === 'loading')
			return m.loaded ? live.loaded.resolve(true) : live.loaded.reject(new Error(said(m.error)));
		if (Number.isSafeInteger(m?.fetch) && m.fetch > live.seen) {
			live.seen = m.fetch;
			// A request past the waiting line is refused, and counts as a stray:
			// otherwise a plugin that asks in a loop holds the worker's thread
			// until its call's own limit, and every other plugin's answers wait.
			if (!asks(live, m) && ++live.strays > max.strays)
				end(p, 'The plugin asked for more than it may');
			return;
		}
		const call = live.call;
		if (call && m?.id === call.id) {
			live.call = null;
			if (m.ok === true) return call.resolve(m.value);
			// A plugin words a site's check in its own way, "try to open in
			// webview" most often: what can be done here is the better answer.
			return call.reject(new Error(call.check ?? said(m.error)));
		}
		if (++live.strays > max.strays) end(p, 'The plugin answered with more than it may');
	}

	/** An error's words from a worker, to a sentence's length. @param {unknown} e */
	const said = (e) => (typeof e === 'string' && e ? e.slice(0, 2000) : 'failed');

	// ---- its requests -----------------------------------------------------------

	/**
	 * A request a worker asks for, in its turn. The plugin's own fetch is
	 * answered either way, refused or not, so it always settles.
	 * @param {Live} live @param {any} m @returns {boolean} whether it was taken
	 */
	function asks(live, m) {
		if (live.waiting.length >= max.waiting) {
			tell(live, { n: m.fetch, error: 'refused: too many requests at once' });
			return false;
		}
		live.waiting.push({ m, call: live.call });
		sendNext(live);
		return true;
	}

	/** @param {Live} live */
	function sendNext(live) {
		while (!live.ended && live.out < max.requests && live.waiting.length > 0) {
			const { m, call } = live.waiting.shift();
			live.out++;
			void send(live, m, call).finally(() => {
				live.out--;
				sendNext(live);
			});
		}
	}

	/** @param {Live} live @param {any} m @param {Live['call']} call the one it was asked in */
	async function send(live, m, call) {
		const n = m.fetch;
		const headers = Array.isArray(m.headers) ? [...m.headers] : [];
		// In a tab the browser's own agent goes unless the plugin names one: a
		// site's clearance is bound to it. The app's client has no browser's.
		if (local && !headers.some((h) => String(h?.[0]).toLowerCase() === 'user-agent'))
			headers.push(['User-Agent', USER_AGENT]);
		try {
			const r = await within(
				fetch({ method: m.method, url: m.url, headers, body: m.body }),
				max.requestMs,
				`no answer in ${max.requestMs / 1000} s`
			);
			const host = new URL(r.url).hostname;
			const check = isCheck(r) ? checkWords(host, local) : null;
			if (check && call) call.check ??= check;
			const why = check ?? (r.status >= 400 ? `${host} answered ${r.status}` : null);
			tell(
				live,
				{
					n,
					status: r.status,
					headers: r.headers,
					body: r.body.buffer,
					url: r.url,
					redirected: r.url !== m.url,
					...(why ? { note: why } : {})
				},
				[r.body.buffer]
			);
		} catch (e) {
			const words = String(/** @type {Error} */ (e)?.message || e);
			let host = '';
			try {
				host = new URL(m.url).hostname;
			} catch {
				// Refused as no address, which its words say.
			}
			tell(live, {
				n,
				error: words,
				note: e instanceof RefusedRequest ? words : `${host} did not answer (${words})`
			});
		}
	}

	/** @param {Live} live @param {object} m @param {Transferable[]} [transfer] */
	function tell(live, m, transfer = []) {
		if (!live.ended) live.port.postMessage({ do: 'fetched', ...m }, transfer);
	}

	// ---- calls ------------------------------------------------------------------

	/**
	 * One call, after the plugin's others: a request can't say which call it
	 * serves, so two at once would share their troubles and their addresses. Its
	 * clock starts when it is sent, not while it waits.
	 * @param {string} file @param {Record<string, unknown>} m @param {number} [ms]
	 * @returns {Promise<any>}
	 */
	function ask(file, m, ms = max.callMs) {
		const p = plugins.get(file) ?? {
			file,
			live: null,
			asked: 0,
			stops: 0,
			rest: () => {},
			since: 0
		};
		plugins.set(file, p);
		p.rest();
		p.asked++;
		const { stops } = p;
		const mine = turn.run(file, async () => {
			if (p.stops !== stops) throw new Error(STOPPED);
			const live = await started(p);
			const id = nextCall++;
			return new Promise((resolve, reject) => {
				const cancel = after(ms, () => end(p, 'The plugin did not answer in time'));
				live.call = {
					id,
					check: null,
					resolve: (v) => (cancel(), resolve(v)),
					reject: (e) => (cancel(), reject(e))
				};
				live.port.postMessage({ do: 'call', id, ...m });
			});
		});
		const over = () => {
			p.since = Date.now();
			if (--p.asked > 0) return;
			p.rest = after(max.idleMs, () => {
				end(p, STOPPED);
				plugins.delete(file);
			});
		};
		void mine.then(over, over);
		return mine;
	}

	return {
		/** @param {string} file */
		info: (file) => ask(file, { op: 'info' }),
		/** @param {string} file @param {string} method @param {unknown[]} args @param {number} [ms] */
		call: (file, method, args, ms) => ask(file, { op: 'call', method, args }, ms),
		/** @param {string} file @param {string} path @param {number} [ms] */
		chapter: (file, path, ms) => ask(file, { op: 'chapter', path }, ms),
		/** Nothing is remembered of a check: a tab's clearance is the browser's own. */
		forgetRefused: async () => 0,
		pageHosts: async () => ({}),
		/** @param {string} [file] one plugin's worker, or every one */
		stop(file) {
			for (const p of plugins.values())
				if (file === undefined || p.file === file) {
					p.stops++;
					end(p, STOPPED);
				}
		}
	};
}
