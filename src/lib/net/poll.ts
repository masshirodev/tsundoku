import { refreshInBackground, refreshUnlessLeaving } from '../refresh.ts';

/**
 * The client's one loop (doc/WAITING.md, "Not answering"): asks `ask` every
 * `everyMs`, until the returned function is called (a screen's `$effect`
 * returns it) or `maxMs` has passed.
 *
 * - **Never on a clock**, as `follow` (`$lib/components/library-file/follow.ts`)
 *   says: the next ask waits for the last one's answer, so an answer slower
 *   than the wait is never thrown away by the next ask, and a workstation that
 *   is slow is not asked twice at once.
 * - **Not while the tab is hidden** (`pauseHidden`, the default): nobody sees
 *   the answer and each ask costs the server a read. Shown again, it asks at
 *   once, so the screen does not wait out a whole interval.
 * - **`refresh`**: after each answer, the screen's data is reloaded the way a
 *   poll must reload it. `'background'` is `refreshInBackground` (a poll, a
 *   broadcast, a timer: never takes over a navigation); `'leaving'` is
 *   `refreshUnlessLeaving`, for a screen whose way out is a back step.
 * - **`maxMs`**: a wait with an end. Past it nothing more is asked, and
 *   `onEnd` is called once, so the screen can say the wait ended.
 *
 * A failed ask is an ask: the loop goes on.
 */
export type PollOptions = {
	everyMs: number;
	maxMs?: number;
	pauseHidden?: boolean;
	refresh?: 'background' | 'leaving';
	onEnd?: () => void;
	/** Ask once as it starts, rather than after the first wait. */
	atOnce?: boolean;
};

const REFRESH = {
	background: () => refreshInBackground(),
	leaving: () => refreshUnlessLeaving()
} as const;

export function poll(ask: () => unknown, o: PollOptions): () => void {
	const { everyMs, maxMs, pauseHidden = true, refresh, onEnd, atOnce = false } = o;
	const started = Date.now();
	let on = true;
	let asking = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const hasDoc = typeof document !== 'undefined';
	const shown = () => !pauseHidden || !hasDoc || document.visibilityState !== 'hidden';
	const over = () => maxMs !== undefined && Date.now() - started >= maxMs;
	const end = () => {
		if (!on) return;
		stop();
		onEnd?.();
	};
	const ask1 = () => {
		clearTimeout(timer);
		timer = undefined;
		if (!on || asking) return;
		if (over()) return end();
		if (!shown()) return; // `visibilitychange` asks when the tab is back.
		asking = true;
		// Asked in this very turn: a tab shown again asks before anything else runs.
		let asked: Promise<unknown>;
		try {
			asked = Promise.resolve(ask());
		} catch (e) {
			asked = Promise.reject(e);
		}
		void asked
			.then(() => (refresh ? REFRESH[refresh]() : undefined))
			.catch(() => {})
			.then(() => {
				asking = false;
				wait();
			});
	};
	const wait = () => {
		if (!on || timer !== undefined) return;
		if (over()) return end();
		timer = setTimeout(ask1, everyMs);
	};
	const onVisibility = () => {
		if (shown()) ask1();
	};
	const stop = () => {
		on = false;
		clearTimeout(timer);
		timer = undefined;
		if (hasDoc && pauseHidden) document.removeEventListener('visibilitychange', onVisibility);
	};
	if (hasDoc && pauseHidden) document.addEventListener('visibilitychange', onVisibility);
	if (atOnce) ask1();
	else wait();
	return stop;
}
