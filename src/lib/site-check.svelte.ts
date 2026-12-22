import { resolve } from '$app/paths';
import { poll } from '$lib/net/poll';
import { send } from '$lib/net/send';

/**
 * While a page waits on a source, asks about once a second whether that
 * site's browser check is being passed (`/api/browse/check`; doc/BROWSE.md, "A
 * site's check"), and keeps a clock of how long it has asked. The engine says
 * for an extension, and the app itself for a novel, whose check it solves. The
 * page names the check at once instead of waiting ten seconds to say it's slow.
 *
 * The asks go through `poll` (`$lib/net/poll`): the next one only after an
 * answer, none while the tab is hidden and one at once when it is shown
 * again. The clock is the page's own and asks nothing, so it ticks each second
 * while shown even when an answer is slow.
 */
export class SiteCheck {
	/** When the engine started passing the check; null while it isn't. */
	since = $state<number | null>(null);
	/** How long this wait has lasted, in ms, ticking each second. */
	elapsed = $state(0);
	#clock: ReturnType<typeof setInterval> | null = null;
	#stopAsking: (() => void) | null = null;
	#started = 0;

	start(sourceId: string): void {
		this.stop();
		this.#started = Date.now();
		this.elapsed = 0;
		const url = resolve('/api/browse/check/[source]', { source: sourceId });
		const tick = () => (this.elapsed = Date.now() - this.#started);
		const ask = async () => {
			tick();
			// A slow ask is given up before the next is due many times over.
			const a = await send(url, { cache: 'no-store', timeoutMs: CHECK_ASK_MS });
			// Not answering is its own state, drawn when the answer comes back as one.
			if (a.ok) this.since = (a.body as { since: number | null } | null)?.since ?? null;
		};
		this.#stopAsking = poll(ask, { everyMs: 1_000, atOnce: true });
		this.#clock = setInterval(tick, 1_000);
	}

	stop(): void {
		this.#stopAsking?.();
		this.#stopAsking = null;
		if (this.#clock) clearInterval(this.#clock);
		this.#clock = null;
		this.since = null;
	}
}

/** One ask's limit: a check's answer is one read of the engine's state. */
export const CHECK_ASK_MS = 10_000;

/** The band's second line: "ASKED 18 S AGO · A FIRST VISIT TAKES 20–45 S · QUICK AFTER THAT". */
export const checkLine = (elapsed: number) =>
	`ASKED ${Math.floor(elapsed / 1000)} S AGO · A FIRST VISIT TAKES 20–45 S · QUICK AFTER THAT`;

/** What a reader's and the player's wait say while a site's check is passed. */
export const FIRST_CALL = 'THE FIRST CALL OF THE DAY TAKES 20–45 S · THEN SECONDS';
