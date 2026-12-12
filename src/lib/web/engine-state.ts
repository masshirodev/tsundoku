/**
 * The web edition's engine, as every tab's screens know it (doc/WEB-EDITION.md,
 * "The engine's state"). Only the tab that leads starts one, and another tab's
 * sources wait on it all the same, so the leader says each change to the others
 * and answers one that asks on opening. Pure, with the channel and the page
 * handed in: web/boot.js holds the one board, engine-state.svelte.ts reads it.
 */

/** What the tab hears of its engine (web/engine-start.js). */
export type EngineNews = { state: string; step?: string };

export type EngineNow = {
	state: 'off' | 'starting' | 'ready' | 'failed';
	/** While it starts: CheerpJ's runtime, then the engine's own classes. */
	step: 'runtime' | 'engine' | null;
	/** When this start began, and when it was ready: the clock's ms, the same in every tab. */
	since: number | null;
	readyAt: number | null;
};

const STATES = ['off', 'starting', 'ready', 'failed'] as const;

/**
 * The state after a piece of news. A start is said twice over (by the tab, then
 * by its worker, then again for each step), and its clock runs from the first.
 */
export function afterNews(now: EngineNow | null, news: EngineNews, at: number): EngineNow {
	const state = STATES.find((s) => s === news.state) ?? 'off';
	const started = now?.since ?? null;
	if (state === 'starting')
		return {
			state,
			step: news.step === 'engine' ? 'engine' : 'runtime',
			since: now?.state === 'starting' ? started : at,
			readyAt: null
		};
	return { state, step: null, since: started, readyAt: state === 'ready' ? at : null };
}

/** What a page waiting on the engine draws: the step, and when the start began. */
export type EngineWait = { step: 1 | 2 | 3; since: number };

/**
 * The wait of a page that has asked since `began`, or null when the engine is
 * not what it waits for: no word of one yet, one that is off or failed, or one
 * that was ready before the page asked. Step 3 is the first call, so it is for
 * a page that asked while the engine was still starting.
 */
export function engineWait(now: EngineNow | null, began: number): EngineWait | null {
	if (!now || now.since === null) return null;
	if (now.state === 'starting') return { step: now.step === 'engine' ? 2 : 1, since: now.since };
	if (now.state === 'ready' && now.readyAt !== null && began < now.readyAt)
		return { step: 3, since: now.since };
	return null;
}

/** The little of a BroadcastChannel this needs. */
type Channel = {
	postMessage(message: unknown): void;
	onmessage: ((event: MessageEvent) => void) | null;
};

/**
 * One tab's board. `say` and `lead` are the leader's; `ask` is a tab's that
 * opens beside one. A tab that takes the lead has no engine yet, and the old
 * leader's died with it, so it says that at once, or the others would go on
 * reading a `ready` nothing stands behind.
 */
export function engineBoard({
	channel,
	show,
	clock = Date.now
}: {
	channel: Channel | null;
	show: (now: EngineNow | null) => void;
	clock?: () => number;
}) {
	let now: EngineNow | null = null;
	let leads = false;
	const publish = () => {
		show(now);
		channel?.postMessage({ now });
	};
	if (channel)
		channel.onmessage = ({ data }) => {
			if (data?.ask) {
				if (leads) channel.postMessage({ now });
			} else if (!leads && data && 'now' in data) {
				now = data.now as EngineNow | null;
				show(now);
			}
		};
	return {
		lead() {
			leads = true;
			now = null;
			publish();
		},
		say(news: EngineNews) {
			now = afterNews(now, news, clock());
			publish();
		},
		ask() {
			channel?.postMessage({ ask: true });
		}
	};
}
