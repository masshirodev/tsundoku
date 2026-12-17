// Starting the extension engine from the leading tab (doc/WEB-EDITION.md,
// "The engine"), once its server is ready. The engine starts only when a
// fetcher answers (the owner's choice, 2026-11-25): without one it could reach
// no site, so the minutes of CPU would buy nothing. A tab that finds no fetcher
// tries again when it is focused, so installing it is noticed with no reload.
//
// Everything the browser provides comes in as an argument, so the spec can
// stand in for the server worker, the fetcher and the engine's worker.
import { decodeHead, encodeAnswer, fromBase64 } from './engine-frame.js';
import { answerSize, siteOf } from './timing.js';
import { recordRefusal } from '$lib/web/refusals';

/** The answer header that tells the engine a fetch's URL after its redirects. */
export const FINAL_URL = 'X-Tsundoku-Final-Url';

/** Where the build puts the slim engine jar (web/adapter.js). */
export const ENGINE_JAR = '/engine/engine-browser.jar';

/**
 * @typedef {{ postMessage(message: unknown, transfer?: Transferable[]): void }} Poster
 * @typedef {{ url: string, method?: string, headers?: [string, string][], body?: Uint8Array | null }} WebRequest
 * @typedef {{ status: number, headers: [string, string][], body: Uint8Array, url?: string }} WebResponse
 * @typedef {{ fetch(request: WebRequest): Promise<WebResponse> }} FetcherLike
 * @typedef {{ state: 'ready', fetcher: FetcherLike } | { state: string }} Connection
 * @typedef {Poster & { onmessage: ((event: { data: any }) => void) | null, terminate(): void }} WorkerLike
 * @typedef {{ state: string, why?: string, step?: string, steps?: Record<string, number> }} EngineNews
 */

/**
 * @param {{
 *   server: Poster,
 *   connect: () => Promise<Connection>,
 *   makeWorker: () => WorkerLike,
 *   hasJar: () => Promise<boolean>,
 *   origin: string,
 *   onNews?: (news: EngineNews) => void,
 *   timing?: { on: boolean, record(t: { kind: string, [k: string]: unknown }): void },
 *   jarKept?: () => Promise<boolean>,
 *   now?: () => number,
 *   channel?: () => { port1: MessagePort, port2: MessagePort }
 * }} deps
 */
export function engineStarter({
	server,
	connect,
	makeWorker,
	hasJar,
	origin,
	onNews = () => {},
	timing = { on: false, record() {} },
	jarKept = keptJar,
	now = () => performance.now(),
	channel = () => new MessageChannel()
}) {
	/** @type {WorkerLike | null} */
	let worker = null;
	let trying = false;
	/**
	 * Whether the engine this tab starts is a cold one (the timing log's
	 * `start` record): no jar kept yet when the tab first looked, before
	 * `hasJar` asks for it, since the service worker keeps the whole jar the
	 * moment any range of it is asked for. Read once: every later start in this
	 * tab finds the jar its first one asked for. Null until read.
	 * @type {boolean | null}
	 */
	let cold = null;

	/** @param {EngineNews} news @param {MessagePort} [port] */
	const tell = (news, port) => {
		server.postMessage({ type: 'tsundoku-engine', ...news }, port ? [port] : []);
		onNews(news);
	};

	/** Starts the engine if it can, and is not started or starting already. */
	async function attempt() {
		if (worker || trying) return;
		trying = true;
		try {
			// Only for the log: off, nothing is looked up.
			if (timing.on && cold === null) cold = !(await jarKept());
			if (!(await hasJar())) return tell({ state: 'off', why: 'no engine in this build' });
			const connection = await connect();
			if (connection.state !== 'ready' || !('fetcher' in connection))
				return tell({ state: 'off', why: `the fetcher is ${connection.state}` });
			const fetcher = connection.fetcher;
			const { port1, port2 } = channel();
			tell({ state: 'starting', step: 'runtime' }, port1);
			const w = (worker = makeWorker());
			w.onmessage = ({ data }) => {
				if (data?.type === 'engine-state') {
					const news = { ...data };
					delete news.type;
					tell(news);
					if (news.state === 'failed') {
						w.terminate();
						worker = null;
					}
				} else if (data?.type === 'engine-fetch') {
					const sent = now();
					void relay(fetcher, data.head, data.body).then((answer) => {
						if (timing.on)
							timing.record({
								kind: 'site',
								...siteOf(data.head),
								ms: Math.round(now() - sent),
								...answerSize(answer)
							});
						w.postMessage({ type: 'engine-fetched', id: data.id, answer });
					});
				} else if (data?.type === 'engine-timing') timing.record(data.timing);
			};
			w.postMessage(
				{
					type: 'engine-start',
					jar: ENGINE_JAR,
					origin,
					timing: timing.on,
					...(timing.on ? { cold: cold === true } : {})
				},
				[port2]
			);
			cold = false;
		} finally {
			trying = false;
		}
	}

	return {
		attempt,
		get started() {
			return worker !== null;
		}
	};
}

/**
 * Whether the service worker keeps the engine's jar already (`engineFile`,
 * src/service-worker.ts). The tab cannot name the serving build's own cache,
 * so a jar kept by any build counts: a new build's first start, its old
 * build's jar not yet cleared, reads as warm.
 */
async function keptJar() {
	try {
		if (typeof caches === 'undefined') return false;
		return (await caches.match(new URL(ENGINE_JAR, location.href).href)) !== undefined;
	} catch {
		return false;
	}
}

/**
 * One request of the engine's to a website, through the fetcher, answered in
 * the frame. A failure is an answer too ("ERR …"), which Java turns into the
 * IOException OkHttp expects of a network that failed.
 * A refusal of the reader's own network is remembered on its way past
 * (`noteRefusal`, src/lib/web/refusals.ts): the screen that shows its
 * sentence then offers ALLOW for it.
 * @param {FetcherLike} fetcher
 * @param {string} head
 * @param {string} body
 * @param {(refused: import('$lib/fetcher/protocol').Refusal, message: string) => void} [remember]
 */
export async function relay(fetcher, head, body, remember = noteRefusal) {
	try {
		const { method, url, headers } = decodeHead(head);
		const r = await fetcher.fetch({ url, method, headers, body: body ? fromBase64(body) : null });
		// Where the fetch ended after redirects: the engine shows OkHttp the
		// redirect it would have followed itself (tsundoku-engine, "The browser target").
		const final =
			r.url && r.url !== url ? [/** @type {[string, string]} */ ([FINAL_URL, r.url])] : [];
		return encodeAnswer(r.status, [...r.headers, ...final], r.body);
	} catch (e) {
		const refused = /** @type {{ refused?: import('$lib/fetcher/protocol').Refusal }} */ (e)
			?.refused;
		if (refused && e instanceof Error) remember(refused, e.message);
		return `ERR ${e instanceof Error ? e.message : String(e)}`;
	}
}

/**
 * Remembers a refusal where every tab of the origin reads it, and tells this
 * tab's own screens at once (a `storage` event reaches only the other tabs).
 * @param {import('$lib/fetcher/protocol').Refusal} refused
 * @param {string} message
 */
export function noteRefusal(refused, message) {
	if (typeof localStorage === 'undefined') return;
	recordRefusal(localStorage, refused, message, Date.now());
	globalThis.dispatchEvent?.(new Event('tsundoku:refused'));
}
