/**
 * One run at a time, and the timers' skip beside it (doc/SENDING.md, "One at
 * a time", which names every line). Each of these makes a line of its own
 * here:
 *
 * - the server's senders (`inLine` in `server/outbound.ts`);
 * - the device's outbox (`serial` in `cache/outbox.ts`);
 * - AniList's chain (`catalogue.ts`);
 * - the engine client's `inLane` (`server/engine/client.ts`), keyed by the
 *   extension;
 * - the comics' `inTurn` (`server/archive/cache.ts`): one unpack, draw or
 *   measure at a time;
 * - the media jobs' `inTurn` (`server/media/turn.ts`): one episode kept,
 *   sheet drawn or picture taken at a time in a tab;
 * - the duplicates' `line` (`server/dupes.ts`): one carrying-out at a time;
 * - the fetcher's `KeyedQueue` (`fetcher/schedule.ts`), one line per
 *   service, keyed by method and URL.
 *
 * The relations and TMDB timers guard their tick with `skipIfBusy`.
 *
 * It sits under `src/lib/`, not `server/`, because the outbox runs in the
 * browser and cannot import `$lib/server`. It imports nothing at all, and
 * uses only TypeScript that type stripping can erase, because three loaders
 * take it: Vite (the app and the web edition), Node's type stripping (the
 * scripts, `yarn run ranobe`, `links`, `dupes` and the rest, load the server
 * code that imports it under `node --experimental-strip-types`), and the
 * fetcher extension's own build (`fetcher/build.ts`, typed by `tsc -p
 * fetcher/tsconfig.json`), which knows no `$lib`.
 */

/** A line: one run at a time under each key. */
export type Line = {
	/**
	 * One run at a time under `key`: a run starts once the one before it
	 * under the key has settled, whether that one resolved or threw, and
	 * answers with its own result or its own error. The entry goes when its
	 * own tail is the last, so the map does not keep a key per series
	 * forever.
	 *
	 * A run must never wait on another run under its own key on the same
	 * line: that one starts only after this one ends, so both wait forever.
	 * Nothing refuses it (the server has no async context that works in
	 * every edition), so each caller is written not to.
	 */
	run: <T>(key: string, run: () => Promise<T>) => Promise<T>;
	/** For specs: whether anything is in line under `key`. */
	has: (key: string) => boolean;
	/**
	 * How many keys have something in line: a key counts once however many
	 * runs wait under it, and stops counting when it is forgotten. For specs,
	 * and for `KeyedQueue`'s `pending` (fetcher/schedule.ts).
	 */
	size: () => number;
};

/**
 * A line with a map of its own. Each adopter makes its own, so two modules
 * one bundle holds (the Node server's holds the senders and, through the
 * layout's imports, the outbox) never share keys: a key is one line's
 * business.
 */
export function makeLine(): Line {
	const running = new Map<string, Promise<unknown>>();
	return {
		run: <T>(key: string, run: () => Promise<T>): Promise<T> => {
			const mine = (running.get(key) ?? Promise.resolve()).then(run);
			const tail = mine.catch(() => undefined);
			running.set(key, tail);
			void tail.then(() => {
				if (running.get(key) === tail) running.delete(key);
			});
			return mine;
		},
		has: (key: string) => running.has(key),
		size: () => running.size
	};
}

/**
 * `run`, guarded: a call made while a run of its own is out does nothing and
 * settles at once with `undefined`. It never queues, unlike a line: a timer's
 * tick that finds its pass still going is simply not needed. The run starts
 * in the caller's own turn, and a call after it has settled, a throw
 * included, runs again; the error reaches the call that started the run.
 * The state is the returned function's own, so two guarded functions never
 * skip for each other.
 */
export function skipIfBusy<A extends unknown[], T>(
	run: (...args: A) => Promise<T>
): (...args: A) => Promise<T | undefined> {
	let busy = false;
	return (...args: A) => {
		if (busy) return Promise.resolve(undefined);
		busy = true;
		let out: Promise<T>;
		try {
			out = run(...args);
		} catch (e) {
			busy = false;
			return Promise.reject(e);
		}
		return out.finally(() => {
			busy = false;
		});
	};
}
