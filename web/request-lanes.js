// The order the web edition's server worker starts requests in
// (doc/WEB-EDITION.md, "Pages before pictures").
//
// The worker would otherwise start every request the moment it arrives, and a
// screen of pictures arrives all at once: BROWSE › EXTENSIONS asked for about
// 150 extension icons together, each a fetch through the fetcher and a redraw
// in this worker, and the list's own `__data.json` waited 15–25 s behind them
// (measured in Firefox on 2026-11-26). The pictures share one thread, one
// fetcher and one network with the page, so the page has to be let through
// first.
//
// Two lanes:
//
//   page     everything that is not a picture: a page's data, a form action,
//            an API call. Starts at once, never waits, never counted against.
//   picture  an <img>'s request (the browser's `destination` is "image"), or
//            a path that only ever serves one. At most `slots` run at once,
//            first come first served; while a page is waiting for its answer,
//            only `busySlots` do.
//
// `busySlots` is at least 1, so a stream of page requests slows pictures
// down and never stops them: one always moves. A picture already running is
// never paused; the lower limit only holds back the next one.

/** Pictures at once with no page waiting. Four keeps a cover grid filling
 * while leaving the thread and the fetcher mostly free. */
export const PICTURE_SLOTS = 4;
/** Pictures at once while a page waits for its answer. */
export const BUSY_PICTURE_SLOTS = 1;

/**
 * Paths that serve only pictures, for a request that comes without a
 * destination (a service worker from an older build relays none). Kept to
 * the routes a screen asks for many of at once.
 */
const PICTURE_PATHS = [
	/^\/api\/browse\/icon\//,
	/^\/api\/browse\/novel-cover\//,
	/^\/api\/downloads\/engine-image\//,
	/^\/api\/(?:series|entries)\/[^/]+\/cover$/,
	/^\/api\/entries\/[^/]+\/pages\/[^/]+\/thumb$/,
	/^\/api\/anime\/(?:thumb|sprite)\//,
	/^\/series\/volume-cover\//,
	/^\/series\/season-cover\//
];

/**
 * Which lane a request goes in.
 * @param {{ url: string, method?: string, destination?: string }} request
 * @returns {'page' | 'picture'}
 */
export function laneOf({ url, method = 'GET', destination = '' }) {
	if (method !== 'GET' && method !== 'HEAD') return 'page';
	if (destination === 'image') return 'picture';
	if (destination) return 'page';
	let path = '';
	try {
		path = new URL(url, 'http://x').pathname;
	} catch {
		return 'page';
	}
	return PICTURE_PATHS.some((p) => p.test(path)) ? 'picture' : 'page';
}

/**
 * @param {{ slots?: number, busySlots?: number, now?: () => number }} [options]
 */
export function requestLanes({
	slots = PICTURE_SLOTS,
	busySlots = BUSY_PICTURE_SLOTS,
	now = () => performance.now()
} = {}) {
	const most = Math.max(1, slots);
	const busyMost = Math.min(most, Math.max(1, busySlots));
	/** @type {(() => void)[]} */
	const waiting = [];
	let pages = 0;
	let pictures = 0;

	const limit = () => (pages > 0 ? busyMost : most);

	function pump() {
		while (waiting.length > 0 && pictures < limit()) {
			pictures++;
			/** @type {() => void} */ (waiting.shift())();
		}
	}

	/**
	 * Waits for the request's turn. Resolves with `done`, to be called once
	 * the request no longer needs to go first (a page: its answer's head is
	 * out) or no longer holds a place (a picture: its answer is out whole),
	 * and `waited`, the ms it was held. Calling `done` twice counts once.
	 * @param {'page' | 'picture'} lane
	 * @returns {Promise<{ done: () => void, waited: number }>}
	 */
	function admit(lane) {
		const asked = now();
		let finished = false;
		const done = () => {
			if (finished) return;
			finished = true;
			if (lane === 'page') pages--;
			else pictures--;
			pump();
		};
		if (lane === 'page') {
			pages++;
			return Promise.resolve({ done, waited: 0 });
		}
		return new Promise((resolve) => {
			waiting.push(() => resolve({ done, waited: Math.round(now() - asked) }));
			pump();
		});
	}

	return {
		admit,
		/** What is running and waiting, for the tests and a console. */
		get state() {
			return { pages, pictures, waiting: waiting.length, limit: limit() };
		}
	};
}
