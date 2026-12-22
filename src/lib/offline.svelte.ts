import { browser } from '$app/environment';
import { parseEpisodeMarker, parseMarker } from '$lib/cache/policy';
import { ENTRIES } from '$lib/cache/buckets/entries';
import { EPISODES } from '$lib/cache/buckets/episodes';

/**
 * Whether the tablet has the network, and which series have chapters cached
 * on it.
 *
 * The cache is the Cache Storage bucket the reader fills with the next
 * chapters of whatever is open, and the series screen with ↓ CACHE
 * (doc/OFFLINE.md). The service worker serves it when the workstation can't
 * be reached. Each bucket's name is its own module's (`$lib/cache/buckets/`).
 */
export const CACHE_NAME = ENTRIES;
/** An anime's episodes, a bucket of their own (doc/ANIME.md, "Offline"). */
const EPISODE_CACHE = EPISODES;

class OfflineState {
	/** Whether this device has a network: what a source, a site or a catalogue needs. */
	online = $state(true);
	/**
	 * Whether the **server** is out of reach, as far as the device can tell. On a
	 * computer's app that is the same as having no network. In a tab and on THIS
	 * PHONE the server runs in this very browser, so it never is: the library, a
	 * setting, a rating, a passage kept all work with the network off, and only
	 * what asks the internet asks `online` (doc/OFFLINE.md, "Two questions").
	 */
	get serverOut(): boolean {
		return !__WEB_EDITION__ && !this.online;
	}
	/**
	 * Series id -> cached entry count. A plain record replaced wholesale on
	 * refresh, never mutated in place, so it needs no reactive collection.
	 */
	cached = $state<Record<number, number>>({});
	/** Series id -> the entry ids cached, for the series screen's ↓ column. */
	entries = $state<Record<number, number[]>>({});

	constructor() {
		if (!browser) return;
		this.online = navigator.onLine;
		addEventListener('online', () => (this.online = true));
		addEventListener('offline', () => {
			this.online = false;
			void this.refresh();
		});
		void this.refresh();
	}

	async refresh(): Promise<void> {
		if (!browser || !('caches' in globalThis)) return;
		try {
			const cache = await caches.open(CACHE_NAME);
			const counts: Record<number, number> = {};
			const entries: Record<number, number[]> = {};
			// One marker per cached entry (src/lib/cache/policy.ts), written only
			// once all its pages are in: a half-cached entry isn't counted.
			for (const request of await cache.keys()) {
				const m = parseMarker(new URL(request.url).pathname);
				if (!m) continue;
				counts[m.seriesId] = (counts[m.seriesId] ?? 0) + 1;
				(entries[m.seriesId] ??= []).push(m.entryId);
			}
			// Episodes kept on the device count as cached entries of their series too.
			const episodes = await caches.open(EPISODE_CACHE);
			for (const request of await episodes.keys()) {
				const m = parseEpisodeMarker(new URL(request.url).pathname);
				if (!m) continue;
				counts[m.seriesId] = (counts[m.seriesId] ?? 0) + 1;
				(entries[m.seriesId] ??= []).push(m.entryId);
			}
			this.cached = counts;
			this.entries = entries;
		} catch {
			// No cache access (private window, insecure context): nothing is cached.
		}
	}
}

export const offline = new OfflineState();
