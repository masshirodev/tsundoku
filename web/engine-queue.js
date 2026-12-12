// The calls into the engine, one at a time (doc/WEB-EDITION.md, "The engine").
//
// CheerpJ runs one call from JavaScript into Java at a time: a second one made
// while the first is still running fails with "Java code still running, check
// for a missing 'await'". The server worker sends calls as they come (a browse
// grid asks for its 32 covers at once), so web/engine-worker.js puts them
// through this queue instead of straight into Java. Found in Firefox on
// 2026-11-26: covers crashed, and opening a series stalled or failed with them.
//
// A page's call (a list, a series, a chapter) goes before a waiting cover or
// video slice, so opening a series never waits behind a grid of covers. Pages
// and covers each go first come, first served. A video's slices go newest
// first: a seek leaves the slices of the place before it waiting, and nothing
// says they are no longer wanted (a page that gives up a request tells its
// service worker nothing), so the one asked last is the one being watched.
// Covers and slices take turns, so an episode playing never starves a grid.

/** A request frame's path, without its query. @param {string} head */
function siteOfFrame(head) {
	try {
		return new URL(head.split('\n', 2)[1] ?? '', 'http://engine').pathname;
	} catch {
		return '';
	}
}

/** Whether a media call is a video's, not a picture's. @param {string} head */
const isVideo = (head) => /^\/video\//i.test(siteOfFrame(head));

/** Whether a request frame (web/engine-frame.js: METHOD, then the URL) is media. @param {string} head */
export function isMedia(head) {
	const url = head.split('\n', 2)[1] ?? '';
	let path = url;
	try {
		path = new URL(url).pathname;
	} catch {
		// Not a whole URL: the path as given.
	}
	return /^\/(?:image|video)\//i.test(path);
}

/**
 * Words for a failure that never throws: a Java exception is not a
 * JavaScript one, and String() on it can throw.
 * @param {unknown} e
 */
function why(e) {
	try {
		return e instanceof Error ? e.message : String(e);
	} catch {
		return 'the engine failed';
	}
}

/**
 * @param {(head: string, body: string) => Promise<string>} handle the call into Java
 * @param {{ onTiming?: (t: { kind: 'call', path: string, waited: number, ran: number }) => void,
 *   now?: () => number }} [options] `onTiming` hears each call's wait and run (web/timing.js)
 * @returns {(head: string, body: string) => Promise<string>} the same call, queued;
 *   a call that throws answers `ERR <why>` (web/engine-frame.js) instead
 */
export function engineQueue(handle, { onTiming, now = () => performance.now() } = {}) {
	/** @typedef {{ head: string, body: string, done: (answer: string) => void, queued: number }} Call */
	/** @type {Call[]} */
	const pages = [];
	/** @type {Call[]} */
	const pictures = [];
	/** @type {Call[]} */
	const video = [];
	let running = false;
	/** Whether the last media call was a video's: the next is a picture's, if one waits. */
	let videoLast = false;

	/** The call to run now. */
	function following() {
		const page = pages.shift();
		if (page) return page;
		const call = videoLast ? (pictures.shift() ?? video.pop()) : (video.pop() ?? pictures.shift());
		if (call) videoLast = isVideo(call.head);
		return call;
	}

	async function drain() {
		if (running) return;
		running = true;
		try {
			for (let call = following(); call; call = following()) {
				const started = now();
				let answer;
				try {
					answer = await handle(call.head, call.body);
				} catch (e) {
					answer = `ERR ${why(e)}`;
				}
				onTiming?.({
					kind: 'call',
					path: siteOfFrame(call.head),
					waited: Math.round(started - call.queued),
					ran: Math.round(now() - started)
				});
				call.done(answer);
			}
		} finally {
			running = false;
		}
	}

	return (head, body) =>
		new Promise((done) => {
			const line = !isMedia(head) ? pages : isVideo(head) ? video : pictures;
			line.push({ head, body, done, queued: now() });
			void drain();
		});
}
