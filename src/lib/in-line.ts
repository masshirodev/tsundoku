/**
 * One run at a time, and the timers' skip and the clip lane's drain beside
 * it (doc/SENDING.md, "One at a time", which names every line). Each of
 * these makes a line of its own here:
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
 *   service, keyed by method and URL;
 * - OPDS progress' `sending` (`server/opds/progress.ts`), keyed by the book:
 *   one progress send per book at a time, so a page never lands on a finish;
 * - the solver's `pageTurn` (`server/novels/solver.ts`), keyed by the host:
 *   one page per host through the solver's browser at a time, with the join
 *   `pageAsked` beside it, which answers the same request once;
 * - THIS PHONE's file list (`refresh` in `web/phone-files.js`), under one
 *   key: one list from the app at a time, so an older one never lands over
 *   a newer, and its asking again after a removal is the run's own loop;
 * - the browser's plugin host's `turn` (`web/plugin-host.js`), keyed by the
 *   plugin's file: one call at a time per plugin, with the count of asks and
 *   the idle stop beside it, which stay the host's own.
 *
 * The relations and TMDB timers guard their tick with `skipIfBusy`, and the
 * clip lane (`pump` in `server/highlights/clips.ts`) drains its queue with
 * `drain`, `skipIfBusy` with a look again once its mark is clear. Two chains
 * keep their own on purpose, since each skips some runs, which a line never
 * does: `serial-saves.ts` (the last tap wins) and MOVE's `inTurn` (a newer
 * pick of the same series drops a waiting one).
 *
 * It sits under `src/lib/`, not `server/`, because the outbox runs in the
 * browser and cannot import `$lib/server`. It imports nothing at all, and
 * uses only TypeScript that type stripping can erase, because three loaders
 * take it: Vite (the app and the web edition, whose build carries `web/`'s
 * plain JS too, which imports it by path with its extension), Node's type
 * stripping (the scripts, `yarn run ranobe`, `links`, `dupes` and the rest,
 * load the server code that imports it under `node
 * --experimental-strip-types`), and the fetcher extension's own build
 * (`fetcher/build.ts`, typed by `tsc -p fetcher/tsconfig.json`), which knows
 * no `$lib`.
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
	/**
	 * Settles once every key's tail in line when it is called has settled: a
	 * snapshot, so a run put in line after the call is not waited for, and a
	 * spec's hook never hangs on runs that keep coming. Answers at once on an
	 * empty line, and never rejects, since each tail has already caught its
	 * run's error. For specs (`progressSettled`, server/opds/progress.ts).
	 */
	settled: () => Promise<void>;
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
		size: () => running.size,
		// Each tail's forgetting was registered when its run was put in line,
		// before this looks at it, so a key whose tail was its last is gone by
		// the time this answers.
		settled: () => Promise.all([...running.values()]).then(() => undefined)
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

/**
 * A drain over a queue its caller keeps: `run` empties the queue, guarded
 * as `skipIfBusy` guards a pass, so a call made while a drain is out starts
 * no second one and settles at once, and the drain that is out takes what
 * was pushed, since it looks at the queue again after each item.
 *
 * What `skipIfBusy` alone leaves: its mark is cleared a microtask after the
 * run's promise settles, not in the run's last step, so an item pushed in
 * between, after the drain's last look at the queue, is skipped by its own
 * call and left waiting until the next one. So once a run that ran has
 * settled and the mark is clear, `more()` is asked, and if something waits
 * the drain goes again. Only after a run that ran: asked after a skip, it
 * would spin a microtask per call while the drain awaits a long item.
 *
 * The call that ran settles once the queue is empty, the looks again
 * included. A run that throws passes its error on to that call and frees
 * the mark, as `skipIfBusy` does, and does not look again: a throw out of a
 * drain is a bug, and the next call drains what is left.
 */
export function drain(run: () => Promise<void>, more: () => boolean): () => Promise<void> {
	// Counted, not flagged: a call made inside the run's first step is a skip
	// of its own and must not make this one read as skipped.
	let starts = 0;
	const guarded = skipIfBusy(() => {
		starts += 1;
		return run();
	});
	const pump = (): Promise<void> => {
		const before = starts;
		const out = guarded();
		if (starts === before) return out.then(() => undefined);
		return out.then(() => (more() ? pump() : undefined));
	};
	return pump;
}
