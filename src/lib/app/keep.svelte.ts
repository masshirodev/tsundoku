import { browser } from '$app/environment';
import { isTablet } from '$lib/app/servers';
import { keepSweep, readKeepState, type KeepState } from '$lib/app/keep';

/**
 * What this computer's series keep on the phone, for the screens that draw
 * it (the series' PHONE row and ↓ cells, the library's KEPT shelf and band):
 * `keepState` read through the bridge while a screen follows it.
 *
 * Asked again every second while the queue is copying, so a bar moves, and
 * every ten otherwise, so a copy finished in the background still shows. A
 * bridge call is under a millisecond (doc/ANDROID-EDITION.md, "The bridge"),
 * so polling costs nothing worth a push channel of its own.
 */
class Keeping {
	/** Null where nothing keeps: a browser, the TV, an APK from before KEEP. */
	state = $state<KeepState | null>(null);
	/** Answered at least once: before that, the screens draw nothing of KEEP. */
	asked = $state(false);
	/** THIS TABLET's words where the screen's short side is 600 px or more, as pairing says it. */
	tablet = $state(false);

	private followers = 0;
	private timer: ReturnType<typeof setTimeout> | null = null;

	async refresh(): Promise<KeepState | null> {
		if (!browser) return null;
		this.tablet = isTablet();
		const s = await readKeepState();
		this.state = s;
		this.asked = true;
		return s;
	}

	/** Follow the state while a screen is up; returns the undo. */
	follow(): () => void {
		if (!browser) return () => {};
		this.followers++;
		if (this.followers === 1) void this.tick();
		return () => {
			this.followers = Math.max(0, this.followers - 1);
			if (this.followers === 0 && this.timer) {
				clearTimeout(this.timer);
				this.timer = null;
			}
		};
	}

	/** After a press: read now, and poll at the busy pace if the queue started. */
	kick(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.followers > 0) void this.tick();
		else void this.refresh();
	}

	private async tick() {
		const s = await this.refresh();
		if (this.followers === 0) return;
		if (!s) return;
		const q = s.queue;
		const busy = q.items > q.done && !q.waiting;
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.tick(), busy ? 1000 : 10_000);
	}
}

export const keeping = new Keeping();

let sweepTimer: ReturnType<typeof setTimeout> | null = null;
let sweptDeep = false;

/**
 * What the phone keeps of a series this computer now hides goes
 * (doc/OFFLINE.md, "Kept on the phone"): asked by the layout after every
 * screen, as the cache's sweep is, so a HIDE anywhere ends in it.
 * Debounced, so a burst asks once. The first of a page's life is the deep
 * one, which also picks up the new chapters of a series kept whole.
 */
export function keepSweepSoon(ms = 1500): void {
	if (!browser) return;
	if (sweepTimer) clearTimeout(sweepTimer);
	sweepTimer = setTimeout(() => {
		sweepTimer = null;
		const deep = !sweptDeep;
		sweptDeep = true;
		void keepSweep(undefined, deep).then((went) => {
			if (went > 0) keeping.kick();
		});
	}, ms);
}
