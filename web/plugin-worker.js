// What an LNReader plugin runs on in a browser (doc/NOVELS.md, "The browser
// host"): the same shims and libraries as the self-hosted app's host gives it
// (src/lib/server/novels/plugin-host.cjs), in a worker of its own that the
// plugin box makes (web/plugin-frame.html). One worker, one plugin.
//
// The build bundles this file into one text (web/adapter.js), which
// web/plugin-host.js hands to the box: the worker can fetch nothing itself.
//
// **Nothing here is a boundary.** The plugin's code shares this global with
// this file and can change or imitate any of it, so whatever this worker says
// is the plugin's word. What holds is outside: the box's policy and its
// origin of nobody's, and web/plugin-host.js, which makes every request, keeps
// the clocks and decides which plugin is speaking. Where this file refuses
// something, it is to say so in the plugin's own terms.
//
// Messages, over the one port the worker is given:
//   in:  { do: 'load', code }, { do: 'call', id, op, method?, args?, path? },
//        { do: 'fetched', n, … }, a request's answer
//   out: JSON text: { up: true }, { loaded: true } or { loaded: false, error },
//        { id, ok, value | error }, { fetch: n, method, url, headers, body }
import * as aes from '@noble/ciphers/aes.js';
import * as cheerio from 'cheerio';
import dayjs from 'dayjs';
import * as htmlparser2 from 'htmlparser2';
import protobuf from 'protobufjs';
import { Buffer } from './buffer.js';
import { toBase64 } from './engine-frame.js';

/**
 * What went wrong with a call's requests, and where each ended, as the Node
 * host's `trouble` keeps them. There an AsyncLocalStorage tells the calls
 * apart; here one call runs at a time (web/plugin-host.js), and a request
 * belongs to the call that was running when it was made.
 * @typedef {{ why: string | null, urls: { asked: string, at: string }[] }} Trouble
 */

/** @param {Trouble} t @param {string} why */
const note = (t, why) => void (t.why ??= why);

/** An address as the URL it names, so two spellings of one compare equal. @param {string} u */
const href = (u) => {
	try {
		return new URL(u).href;
	} catch {
		return u;
	}
};

// ---- fetch ----------------------------------------------------------------------------------

/**
 * A request's body as bytes, and the type the browser's own fetch would give
 * it: a FormData keeps its boundary this way.
 * @param {BodyInit | null | undefined} body
 * @param {Headers} headers
 */
async function packed(body, headers) {
	if (body === undefined || body === null) return '';
	const r = new Response(body);
	const type = r.headers.get('content-type');
	if (type && !headers.has('content-type')) headers.set('content-type', type);
	return toBase64(new Uint8Array(await r.arrayBuffer()));
}

/**
 * An answer as a Response that says where it came from, which a made one
 * can't: a plugin resolves relative links against `url`.
 * @param {Response} res
 * @param {string} url
 * @param {boolean} redirected
 * @returns {Response}
 */
function at(res, url, redirected) {
	const clone = res.clone.bind(res);
	return Object.defineProperties(res, {
		url: { value: url },
		redirected: { value: redirected },
		clone: { value: () => at(clone(), url, redirected) }
	});
}

/**
 * The plugin's fetch: each request asked of web/plugin-host.js, which checks
 * the address and sends it, or refuses.
 * @param {(message: object) => void} say
 * @param {() => Trouble} trouble the running call's
 */
function askedFetch(say, trouble) {
	/** @type {Map<number, { resolve: (m: any) => void }>} */
	const open = new Map();
	let next = 1;

	/** @param {any} input @param {any} [init] @returns {Promise<Response>} */
	async function fetch(input, init = {}) {
		const t = trouble();
		const asked = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(asked).href;
		const method = String(init.method || 'GET').toUpperCase();
		const headers = new Headers(init.headers || {});
		if ((method === 'GET' || method === 'HEAD') && init.body !== undefined && init.body !== null)
			throw new TypeError('Request with GET/HEAD method cannot have body.');
		const body = await packed(init.body, headers);
		/** @type {AbortSignal | undefined} */
		const signal = init.signal;
		signal?.throwIfAborted();
		const n = next++;
		const m = await new Promise((resolve, reject) => {
			open.set(n, { resolve });
			signal?.addEventListener('abort', () => open.delete(n) && reject(signal.reason), {
				once: true
			});
			say({ fetch: n, method, url, headers: [...headers], body });
		});
		if (m.note) note(t, m.note);
		if (m.error) throw new Error(m.error);
		t.urls.push({ asked: href(url), at: href(m.url) });
		const none = m.status === 204 || m.status === 205 || m.status === 304;
		return at(
			new Response(none ? null : m.body, { status: m.status, headers: m.headers }),
			m.url,
			m.redirected
		);
	}

	/** @param {{ n: number }} m */
	const answered = (m) => {
		open.get(m.n)?.resolve(m);
		open.delete(m.n);
	};
	return { fetch, answered };
}

// ---- the shims: @libs/*, as LNReader's runtime gives them (lnreader-plugins, MIT) ------------
// A copy of src/lib/server/novels/plugin-host.cjs' own, which can't be shared:
// that host may read only the files its permission flags name.
// tests/web/plugin-host.spec.ts holds the two together.
// Adapted from lnreader-plugins' src/lib (fetch, storage), Copyright (c) 2021
// Rajarshee Chatterjee, under the MIT licence in
// src/lib/server/novels/LICENSE-lnreader-plugins.txt. Unlike the rest of
// tsundoku, this section stays MIT.

/** @type {Record<string, string>} */
const DEFAULT_HEADERS = {
	Connection: 'keep-alive',
	Accept: '*/*',
	'Accept-Language': '*',
	'Sec-Fetch-Mode': 'cors',
	'Accept-Encoding': 'gzip, deflate'
};
/** @param {any} [init] */
const withDefaults = (init = {}) => {
	const h = new Headers(init.headers || {});
	for (const [k, v] of Object.entries(DEFAULT_HEADERS)) if (!h.has(k)) h.set(k, v);
	return { ...init, headers: h };
};
/** @param {(input: any, init?: any) => Promise<Response>} guardedFetch */
const makeLibFetch = (guardedFetch) => ({
	fetchApi: (/** @type {any} */ url, /** @type {any} */ init) =>
		guardedFetch(url, withDefaults(init)),
	fetchText: async (
		/** @type {any} */ url,
		/** @type {any} */ init,
		/** @type {string | undefined} */ encoding
	) => {
		try {
			const res = await guardedFetch(url, withDefaults(init));
			if (!res.ok) return '';
			return new TextDecoder(encoding).decode(await res.arrayBuffer());
		} catch {
			return '';
		}
	},
	fetchFile: async (/** @type {any} */ url, /** @type {any} */ init) => {
		try {
			const res = await guardedFetch(url, withDefaults(init));
			if (!res.ok) return '';
			return Buffer.from(await res.arrayBuffer()).toString('base64');
		} catch {
			return '';
		}
	},
	fetchProto: async (
		/** @type {any} */ protoInit,
		/** @type {any} */ url,
		/** @type {any} */ init
	) => {
		const root = protobuf.parse(protoInit.proto).root;
		const Req = root.lookupType(protoInit.requestType);
		const err = Req.verify(protoInit.requestData || {});
		if (err) throw new Error(`Invalid Proto: ${err}`);
		const body = Req.encode(Req.create(protoInit.requestData || {})).finish();
		// gRPC-web framing: a zero flag byte, then the length, big-endian.
		const frame = new Uint8Array(5 + body.length);
		new DataView(frame.buffer).setUint32(1, body.length);
		frame.set(body, 5);
		const res = await guardedFetch(url, withDefaults({ method: 'POST', ...init, body: frame }));
		const bytes = new Uint8Array(await res.arrayBuffer());
		const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
		const Res = root.lookupType(protoInit.responseType);
		return Res.toObject(Res.decode(bytes.slice(5, 5 + len)));
	}
});

/** `@libs/storage`, in memory: gone when the worker ends. */
class Storage {
	constructor() {
		this.db = {};
	}
	set(key, value, expires) {
		this.db[key] = {
			created: new Date(),
			value,
			expires: expires instanceof Date ? expires.getTime() : expires
		};
	}
	get(key, raw) {
		const item = this.db[key];
		if (item && item.expires && Date.now() > item.expires) {
			delete this.db[key];
			return undefined;
		}
		return raw ? item : item && item.value;
	}
	getAllKeys() {
		return Object.keys(this.db);
	}
	delete(key) {
		delete this.db[key];
	}
	clearAll() {
		this.db = {};
	}
}
const webStorage = () => {
	const m = new Map();
	return { get: () => Object.fromEntries(m) };
};

const NovelStatus = {
	Unknown: 'Unknown',
	Ongoing: 'Ongoing',
	Completed: 'Completed',
	Licensed: 'Licensed',
	PublishingFinished: 'Publishing Finished',
	Cancelled: 'Cancelled',
	OnHiatus: 'On Hiatus',
	STUB: 'STUB',
	Inactive: 'Inactive'
};
const FilterTypes = {
	TextInput: 'Text',
	Picker: 'Picker',
	CheckboxGroup: 'Checkbox',
	Switch: 'Switch',
	ExcludableCheckboxGroup: 'XCheckbox'
};
const defaultCover =
	'https://github.com/LNReader/lnreader-plugins/blob/main/icons/src/coverNotAvailable.jpg?raw=true';
const isUrlAbsolute = (url) => /^(?:[a-z][a-z\d+\-.]*:)?\/\//i.test(url);

/**
 * `@libs/pluginError`: the errors LNReader's plugins throw since its plugins
 * moved to one way of failing. Written from upstream's `src/lib/pluginError.ts`;
 * the messages are upstream's, since they are what the reader is shown.
 */
const pluginError = (() => {
	const PluginError = Object.freeze({
		Captcha: 'Captcha error, please open in webview',
		Cloudflare: 'Cloudflare is blocking requests. Try again later.',
		RateLimited: 'Too many requests (429). Please try again later.',
		NotFound: 'Content not found (404), it may have been removed from this source.',
		NovelNotFound: 'Novel not found (404), it may have been removed from this source.',
		ChapterNotFound: 'Chapter not found (404), it may have been removed from this source.',
		AuthRequired: 'Authentication required. Please log in via WebView.',
		EmptyContent: 'No readable content was found.',
		InvalidResponse: 'Invalid response from source.',
		NetworkError: 'Could not reach site, please try to open in webview.'
	});
	const codes = Object.values(PluginError);
	const byStatus = {
		401: PluginError.AuthRequired,
		403: PluginError.Cloudflare,
		404: PluginError.NotFound,
		429: PluginError.RateLimited,
		503: PluginError.Cloudflare
	};
	const challengeTitles = [
		'bot verification',
		'you are being redirected...',
		'un instant...',
		'one moment...',
		'just a moment...',
		'redirecting...',
		'attention required! | cloudflare'
	];
	const appStore = /^https?:\/\/(?:play\.google\.com|apps\.apple\.com)(?:[/?#]|$)/i;
	const isAppStore = (url) => Boolean(url && appStore.test(url));
	const hostBase = (url) => {
		const match = /^https?:\/\/([^/?#]+)/i.exec(url);
		const host = (match ? match[1] : '').toLowerCase().replace(/^www\./, '');
		if (!host) return '';
		const parts = host.split('.');
		if (parts.length > 1) parts.pop();
		return parts.join('.');
	};
	function createPluginError(code, options) {
		const error = new Error((options && options.message) || code);
		error.name = 'PluginError';
		error.code = code;
		if (options && options.status !== undefined) error.status = options.status;
		if (options && options.url) error.url = options.url;
		return error;
	}
	function httpError(status, message, url) {
		const code = byStatus[status] || PluginError.NetworkError;
		const fallback =
			code === PluginError.NetworkError && status
				? `Could not reach site (${status}), please try to open in webview.`
				: code;
		return createPluginError(code, { status, message: message || fallback, url });
	}
	function checkResponse(response, options) {
		if (response.ok || (options && options.search && response.status === 404)) return response;
		if (response.status === 404 && options && options.notFoundCode) {
			throw createPluginError(options.notFoundCode, {
				status: response.status,
				message: options.message,
				url: response.url || undefined
			});
		}
		throw httpError(response.status, options && options.message, response.url || undefined);
	}
	function isChallengeHtml(html, requestUrl, responseUrl) {
		if (isAppStore(responseUrl)) return false;
		if (requestUrl && responseUrl) {
			const asked = hostBase(requestUrl);
			const answered = hostBase(responseUrl);
			if (asked && answered && asked !== answered) return true;
		}
		const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(String(html)) || [])[1];
		const said = title ? title.trim().toLowerCase() : '';
		if (!said) return false;
		return challengeTitles.includes(said) || /\bcloudflare\b/i.test(said);
	}
	function assertNoChallenge(html, requestUrl, responseUrl, message) {
		if (isAppStore(responseUrl)) {
			throw createPluginError(PluginError.InvalidResponse, {
				message: message || 'Site redirected to an app store; content is unavailable on the web.',
				url: responseUrl
			});
		}
		if (isChallengeHtml(html, requestUrl, responseUrl)) {
			throw createPluginError(PluginError.Captcha, {
				status: 403,
				message,
				url: responseUrl || requestUrl
			});
		}
	}
	// By shape, not `instanceof`: an error a plugin made is its context's
	// Error, not this realm's.
	function isPluginError(error) {
		return (
			Object.prototype.toString.call(error) === '[object Error]' &&
			typeof error.code === 'string' &&
			codes.includes(error.code)
		);
	}
	return {
		PluginError,
		createPluginError,
		httpError,
		checkResponse,
		isChallengeHtml,
		assertNoChallenge,
		isPluginError
	};
})();

/**
 * A library as CommonJS gives it: a plugin is compiled against `require`.
 * @param {object} namespace
 */
const commonJs = (namespace) =>
	Object.defineProperty({ ...namespace }, '__esModule', { value: true });

/** The npm libraries a plugin may require, the same ones in both hosts. @type {Record<string, unknown>} */
const lent = {
	'@libs/aes': commonJs(aes),
	cheerio: commonJs(cheerio),
	dayjs,
	htmlparser2: commonJs(htmlparser2)
};

/** What a plugin may require, and nothing else. @param {ReturnType<typeof makeLibFetch>} libFetch */
function makeRequire(libFetch) {
	const storage = new Storage();
	/** @type {Record<string, unknown>} */
	const libs = {
		'@libs/fetch': libFetch,
		'@libs/storage': { storage, localStorage: webStorage(), sessionStorage: webStorage() },
		'@libs/novelStatus': { NovelStatus },
		'@libs/defaultCover': { defaultCover },
		'@libs/filterInputs': { FilterTypes },
		'@libs/isAbsoluteUrl': { isUrlAbsolute },
		'@libs/pluginError': pluginError,
		...lent
	};
	return (/** @type {unknown} */ name) => {
		const asked = String(name);
		if (!Object.hasOwn(libs, asked)) throw new Error(`A plugin can't require ${asked}`);
		return libs[asked];
	};
}

// ---- the plugin ---------------------------------------------------------------------------------

/** A plugin's filters' starting values, as popularNovels expects them. @param {any} filters */
function defaults(filters) {
	/** @type {Record<string, unknown>} */
	const out = {};
	for (const [k, f] of Object.entries(filters || {})) out[k] = { type: f.type, value: f.value };
	return out;
}

/** Where the chapter's own request ended, or null. @param {Trouble} t @param {string} site @param {string} path */
function chapterBase(t, site, path) {
	let own;
	try {
		own = new URL(path, site).href;
	} catch {
		return null;
	}
	for (let i = t.urls.length - 1; i >= 0; i--) if (t.urls[i].asked === own) return t.urls[i].at;
	return null;
}

/** Nothing: an empty list, no chapters, no text. @param {any} v */
const empty = (v) =>
	v === null ||
	v === undefined ||
	v === '' ||
	(Array.isArray(v) && v.length === 0) ||
	(typeof v === 'object' &&
		!Array.isArray(v) &&
		Array.isArray(v.chapters) &&
		v.chapters.length === 0 &&
		!v.name);

/** @param {any} p the plugin @param {any} m @param {Trouble} t */
async function handle(p, m, t) {
	if (m.op === 'chapter') {
		const path = String(m.path ?? '');
		const html = await p.parseChapter(path);
		// fetchText answers '' on a site that failed it: the call's trouble is why.
		if (t.why && (typeof html !== 'string' || html === '')) throw new Error(t.why);
		return { html, url: chapterBase(t, p.site, path) };
	}
	if (m.op === 'info')
		return {
			id: p.id,
			name: p.name,
			site: p.site,
			version: p.version,
			filters: p.filters || null,
			paged: typeof p.parsePage === 'function'
		};
	const args = m.args || [];
	switch (m.method) {
		case 'popularNovels': {
			const [page, opts] = args;
			return p.popularNovels(page, {
				showLatestNovels: !!(opts && opts.showLatestNovels),
				filters: (opts && opts.filters) || defaults(p.filters)
			});
		}
		case 'searchNovels':
			return p.searchNovels(args[0], args[1]);
		case 'parseNovel':
			return p.parseNovel(args[0]);
		case 'parsePage':
			if (typeof p.parsePage !== 'function') throw new Error('This plugin has no pages');
			return p.parsePage(args[0], args[1]);
		case 'parseChapter':
			return p.parseChapter(args[0]);
		case 'resolveUrl':
			return typeof p.resolveUrl === 'function' ? p.resolveUrl(args[0], args[1]) : null;
		default:
			throw new Error(`No such method: ${m.method}`);
	}
}

/** A call's answer, or, when it's empty and a request failed on the way, why. @param {any} p @param {any} m @param {Trouble} t */
async function explained(p, m, t) {
	const value = await handle(p, m, t);
	if (t.why && empty(value)) throw new Error(t.why);
	return value;
}

/** @param {unknown} e */
const words = (e) => String((e && /** @type {any} */ (e).message) || e);

/**
 * Runs one plugin, talking over [port].
 * @param {{ onmessage: ((e: { data: any }) => void) | null, postMessage(text: string): void }} port
 * @param {Record<string, any>} scope the global the plugin sees: this worker's
 */
export function run(port, scope) {
	const say = (/** @type {object} */ m) => port.postMessage(JSON.stringify(m));
	/** @type {Trouble} */
	let trouble = { why: null, urls: [] };
	const { fetch, answered } = askedFetch(say, () => trouble);
	const quiet = () => {};
	const console = { log: quiet, warn: quiet, error: quiet, info: quiet, debug: quiet };
	// The globals LNReader's runtime has. The browser's own others stay: they
	// reach nothing from in here, and taking them away would not be what stops them.
	Object.assign(scope, { fetch, console, Buffer });
	/** @type {any} */
	let plugin = null;

	/** @param {string} code */
	function load(code) {
		/** @type {{ exports: any }} */
		const module = { exports: {} };
		// Compiled here as the Node host's vm context compiles it: a plugin is a
		// CommonJS script. `new Function` is what the box's 'unsafe-eval' is for.
		new Function('module', 'exports', 'require', 'fetch', 'console', 'Buffer', code)(
			module,
			module.exports,
			makeRequire(makeLibFetch(fetch)),
			fetch,
			console,
			Buffer
		);
		const exported = module.exports.default || module.exports;
		plugin = typeof exported === 'function' ? new exported() : exported;
	}

	port.onmessage = ({ data }) => {
		if (data.do === 'fetched') return answered(data);
		if (data.do === 'load') {
			try {
				load(data.code);
				say({ loaded: true });
			} catch (e) {
				say({ loaded: false, error: words(e) });
			}
			return;
		}
		if (data.do !== 'call') return;
		const t = (trouble = { why: null, urls: [] });
		Promise.resolve()
			.then(() => explained(plugin, data, t))
			.then((value) => say({ id: data.id, ok: true, value: value ?? null }))
			.catch((e) => say({ id: data.id, ok: false, error: words(e) }));
	};
	say({ up: true });
}

/**
 * The worker's start, from the box: one message, with the port.
 * @param {any} scope
 */
export function start(scope) {
	scope.onmessage = (/** @type {{ ports: MessagePort[] }} */ { ports }) => {
		scope.onmessage = null;
		// The box hears nothing from a plugin: its page may share the app's
		// thread, which a flood of messages would hold. The port reaches the
		// server worker, which closes it on one that floods.
		for (let o = scope; o; o = Object.getPrototypeOf(o)) Reflect.deleteProperty(o, 'postMessage');
		// A plugin's stray rejection is its own business, not the box's.
		scope.addEventListener('unhandledrejection', (/** @type {Event} */ e) => e.preventDefault());
		run(/** @type {any} */ (ports[0]), scope);
	};
}
