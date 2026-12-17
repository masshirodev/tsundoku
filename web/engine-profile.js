// Where a call into the engine spends its time (doc/WEB-EDITION.md, "Measuring",
// "Where a call's time goes"). Only when the tab keeps the timing log
// (web/timing.js): off, web/engine-worker.js builds none of this.
//
// A call's `ran` (web/engine-queue.js) is Java's time plus every wait Java spends
// in one of the two natives the engine calls out to: `fetchNative`, a request
// through the tab and the fetcher, and `evaluateNative`, an extension's script
// in the sandbox. The engine's worker sees both begin and end, so it can take
// them out, and what is left is Java in CheerpJ: the extension's own code,
// Jsoup, regular expressions, JSON, OkHttp's plumbing and class loading, all
// together. JavaScript cannot divide that further; a sampling profile of the
// worker, or timers on the Java side, can.
//
// Class loading's input is seen apart, though: CheerpJ reads the jar by byte
// ranges, each one a fetch of the jar's path in this worker's Resource Timing.
//
// **Attribution assumes one call into Java at a time.** The queue runs one
// (`drain`, web/engine-queue.js), so every native that runs between a call's
// start and its answer is that call's. A native carries no call's id, so once
// calls overlap (several calls at once, with the engine's `submit`) the split
// of one call cannot be made from JavaScript: such a call is recorded as
// `concurrent: true`, with no split, rather than with a number that is wrong.

import { pathOf } from './timing.js';

/**
 * @typedef {{ start: number, end?: number }} Span a time something was
 *   outstanding; `end` unset while it still is
 * @typedef {{ start: number, ms: number, bytes: number }} Read a range read of the jar
 * @typedef {{ reads: number, bytes: number, ms: number }} JarReads
 * @typedef {{ fetching: number, fetches: number, scripting: number, scripts: number,
 *   java: number, jar: JarReads } | { concurrent: true }} Split
 */

/**
 * How long, between `from` and `to`, at least one of `spans` was outstanding:
 * the length of their union, not the sum of their lengths. An extension can
 * fetch on several Java threads at once (coroutines, Rx, OkHttp's dispatcher),
 * and two fetches at once are one wait, not two. A span still open counts to `to`.
 * @param {Span[]} spans
 * @param {number} from
 * @param {number} to
 */
export function outstanding(spans, from, to) {
	const cut = spans
		.map((s) => [Math.max(s.start, from), Math.min(s.end ?? to, to)])
		.filter(([a, b]) => b > a)
		.sort((x, y) => x[0] - y[0]);
	let total = 0;
	let at = from;
	for (const [a, b] of cut) {
		if (b <= at) continue;
		total += b - Math.max(a, at);
		at = b;
	}
	return total;
}

/**
 * Calls `native`, keeping when it was outstanding, and answers exactly what it
 * answers: the same Promise when it returns one (CheerpJ suspends the Java
 * thread on a returned Promise, so a synchronous answer turned into one, or the
 * reverse, would change what Java sees), the same value when it does not.
 * @template {(...args: any[]) => any} F
 * @param {F} native
 * @param {Span[]} into
 * @param {() => number} now
 * @returns {F}
 */
function timed(native, into, now) {
	return /** @type {F} */ (
		/** @this {unknown} @param {any[]} args */
		function (...args) {
			/** @type {Span} */
			const span = { start: now() };
			into.push(span);
			const close = () => {
				span.end = now();
			};
			let answer;
			try {
				// `this` is whatever CheerpJ calls the native with.
				answer = native.apply(this, args);
			} catch (e) {
				close();
				throw e;
			}
			if (answer && typeof answer.then === 'function') answer.then(close, close);
			else close();
			return answer;
		}
	);
}

/**
 * A profile of the engine's calls, kept in its worker.
 * @param {{ jar: string, now?: () => number, pending?: () => PerformanceEntryList }} options
 *   `jar` the engine jar's path, whose reads are counted; `pending` the Resource
 *   Timing entries observed but not yet handed over (`PerformanceObserver.takeRecords`),
 *   so a read that ended just before a call's answer is not missed
 */
export function engineProfile({ jar, now = () => performance.now(), pending = () => [] }) {
	/** @type {Span[]} */
	const fetches = [];
	/** @type {Span[]} */
	const scripts = [];
	/** @type {Read[]} */
	let reads = [];
	/** The calls running now, and whether each met another. @type {Set<{ start: number, concurrent: boolean }>} */
	const open = new Set();

	/** Keeps the jar's reads among Resource Timing entries; paths only, never a query. @param {PerformanceEntryList} entries */
	function keep(entries) {
		for (const e of entries) {
			if (e.entryType !== 'resource' || pathOf(e.name) !== jar) continue;
			const r = /** @type {PerformanceResourceTiming} */ (e);
			// encodedBodySize is the range's own length (the service worker cuts it
			// whole from its kept copy, with no content coding); transferSize is 0
			// for an answer from a service worker in some browsers, so it is not read.
			reads.push({ start: r.startTime, ms: r.duration, bytes: r.encodedBodySize || 0 });
		}
	}

	/** The jar's reads that began in [from, to]. @param {number} from @param {number} to @returns {JarReads} */
	function jarReads(from, to) {
		keep(pending());
		const mine = reads.filter((r) => r.start >= from && r.start <= to);
		return {
			reads: mine.length,
			bytes: mine.reduce((n, r) => n + r.bytes, 0),
			ms: Math.round(
				outstanding(
					mine.map((r) => ({ start: r.start, end: r.start + r.ms })),
					from,
					Infinity
				)
			)
		};
	}

	/**
	 * Forgets the natives no call can still claim: a call claims only those that
	 * began while it ran, so once none is open, every native begun by now is past.
	 */
	function forget() {
		const from = Math.min(...[...open].map((c) => c.start));
		for (const spans of [fetches, scripts]) {
			for (let i = spans.length - 1; i >= 0; i--) if (spans[i].start < from) spans.splice(i, 1);
		}
		reads = reads.filter((r) => r.start >= from);
	}

	/** The natives a call [from, to] began, cut to it. @param {Span[]} spans @param {number} from @param {number} to */
	const begun = (spans, from, to) => spans.filter((s) => s.start >= from && s.start <= to);

	return {
		/** `fetchNative` and `evaluateNative`, timed, each answering as it did. */
		natives: {
			/** @template {(...args: any[]) => any} F @param {F} native */
			fetch: (native) => timed(native, fetches, now),
			/** @template {(...args: any[]) => any} F @param {F} native */
			script: (native) => timed(native, scripts, now)
		},

		/** Resource Timing entries, as a PerformanceObserver hands them over. */
		observed: keep,

		/**
		 * A call into Java begins.
		 * @param {number} [at] when, on the queue's clock (the same as `now`)
		 */
		begin(at = now()) {
			const call = { start: at, concurrent: open.size > 0 };
			for (const other of open) other.concurrent = true;
			open.add(call);
			return call;
		},

		/**
		 * A call into Java answered: where its `ran` went.
		 * @param {{ start: number, concurrent: boolean }} call what `begin` gave
		 * @param {number} ran the call's whole time, rounded, as the queue records it
		 * @param {number} [at] when it answered, on the queue's clock
		 * @returns {Split}
		 */
		end(call, ran, at = now()) {
			open.delete(call);
			keep(pending());
			if (call.concurrent) {
				forget();
				return { concurrent: true };
			}
			// A native begun by an earlier call and still outstanding is not this
			// call's: Java may run meanwhile, and its wait was the earlier call's.
			const fetched = begun(fetches, call.start, at);
			const scripted = begun(scripts, call.start, at);
			// A script run inside a fetch's wait (or the reverse) is one wait: the
			// time both are outstanding is the network's, and `scripting` is only
			// the time a script alone was, so java + fetching + scripting = ran.
			const fetching = Math.round(outstanding(fetched, call.start, at));
			const either = Math.round(outstanding([...fetched, ...scripted], call.start, at));
			const scripting = Math.max(0, either - fetching);
			const split = {
				fetching,
				fetches: fetched.length,
				scripting,
				scripts: scripted.length,
				java: Math.max(0, ran - fetching - scripting),
				jar: jarReads(call.start, at)
			};
			forget();
			return split;
		},

		/**
		 * The jar's reads during the engine's start, which began at `from`.
		 * @param {number} from
		 */
		started(from) {
			const reads = jarReads(from, now());
			forget();
			return reads;
		}
	};
}
