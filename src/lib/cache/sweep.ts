import { resolve } from '$app/paths';
import { version } from '$app/environment';
import { offline } from '$lib/offline.svelte';
import { existingBucket as bucket } from './buckets/base';
import { ENTRIES } from './buckets/entries';
import { EPISODES } from './buckets/episodes';
import { SCREENS } from './buckets/screens';
import { idsInPath } from './policy';
import { refreshOldReaders } from './device';

/**
 * Hiding takes a series off the device (doc/OFFLINE.md). Nothing is cached
 * for a hidden series, but what was cached before it was hidden stays, and
 * the service worker serves page images and a novel's EPUB cache-first, and
 * the last copy of a screen whenever the workstation can't be reached. So a
 * series hidden after it was read would still open from the tablet, offline,
 * with reveal off.
 *
 * The sweep asks the workstation which of the series and entries the caches
 * hold may no longer be kept (`/api/cache/gone`), and drops them. Asking,
 * rather than having each HIDE drop its own, covers every way a series is
 * hidden (the series screen, a Work, the library's and search's SELECT, a
 * root) and a series hidden from another device.
 */

/** The service worker's last copies of screens (./buckets/screens.ts). */
export const SCREENS_CACHE = SCREENS;

export type Held = { series: number[]; entries: number[] };

/** The ids a cached URL belongs to: policy.ts' one list, which the drops read too. */
export { idsInPath };

const pathOf = (req: Request) => new URL(req.url).pathname;

/** Every series and entry the device's caches hold anything of. */
export async function heldOnDevice(): Promise<Held> {
	const series = new Set<number>();
	const entries = new Set<number>();
	for (const name of [ENTRIES, EPISODES, SCREENS]) {
		const cache = await bucket(name);
		if (!cache) continue;
		for (const req of await cache.keys()) {
			const ids = idsInPath(pathOf(req));
			if (ids.series !== undefined) series.add(ids.series);
			if (ids.entry !== undefined) entries.add(ids.entry);
		}
	}
	return { series: [...series], entries: [...entries] };
}

/** Drop everything the device keeps of these series and entries. */
export async function forget(gone: Held): Promise<void> {
	if (!gone.series.length && !gone.entries.length) return;
	const series = new Set(gone.series);
	const entries = new Set(gone.entries);
	const buckets = (await Promise.all([ENTRIES, EPISODES].map(bucket))).filter(
		(c): c is Cache => c !== null
	);
	// A gone series takes every entry its markers name, half-kept ones aside:
	// those have no marker, and the device names them by entry id instead.
	for (const cache of buckets)
		for (const req of await cache.keys()) {
			const ids = idsInPath(pathOf(req));
			if (ids.series !== undefined && ids.entry !== undefined && series.has(ids.series))
				entries.add(ids.entry);
		}
	// Then one pass over each bucket: pages, manifests, text, reader pages,
	// episode files and subtitles, EPUBs and markers alike.
	for (const cache of buckets)
		for (const req of await cache.keys()) {
			const ids = idsInPath(pathOf(req));
			if (
				(ids.entry !== undefined && entries.has(ids.entry)) ||
				(ids.series !== undefined && series.has(ids.series))
			)
				await cache.delete(req);
		}
	// Every screen copy goes, not only the series' own: the library, CONTINUE,
	// HISTORY and search copies name a series too, and nothing in a copy says
	// which. They are only the offline fallback, and the next screen opened
	// online is kept again.
	if ('caches' in globalThis) await caches.delete(SCREENS_CACHE).catch(() => false);
	await offline.refresh();
}

/**
 * Ask the workstation what to let go, and let it go. Answers what went, or
 * null when it could not be asked (or refused): nothing is let go then.
 */
async function sweptHidden(fetcher: typeof fetch): Promise<Held | null> {
	const held = await heldOnDevice();
	if (!held.series.length && !held.entries.length) return { series: [], entries: [] };
	let gone: Held;
	try {
		const res = await fetcher(resolve('/api/cache/gone'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(held)
		});
		if (!res.ok) return null;
		gone = (await res.json()) as Held;
	} catch {
		// The workstation can't be reached: nothing can have been hidden from here.
		return null;
	}
	await forget(gone);
	return gone;
}

/** Ask the workstation what to let go, and let it go. Answers how many ids went. */
export async function sweepHidden(fetcher: typeof fetch = fetch): Promise<number> {
	const gone = await sweptHidden(fetcher);
	return gone ? gone.series.length + gone.entries.length : 0;
}

/**
 * The mark of the last build whose sweep left no reader copy from before a
 * release on the device (`refreshOldReaders`, ./device.ts): the old-copy
 * pass runs once per build, and again on every sweep until it finishes.
 */
export const OLD_READERS_MARK = 'tsundoku.reader-copies';

const marked = () => {
	try {
		return globalThis.localStorage?.getItem(OLD_READERS_MARK) ?? null;
	} catch {
		return null;
	}
};

/**
 * The hide sweep, then, once per build, the old-copy pass. The hide sweep
 * goes first so a series hidden since is let go, never asked for again; and
 * the pass runs only once the workstation answered it. Reveal on: nothing is
 * kept then, so the pass waits for a sweep with reveal off. The mark is set
 * only when nothing old is left, so a pass cut short (offline, the page
 * closed) runs again on the next sweep.
 */
export async function sweep(
	o: { reveal?: boolean; build?: string; fetcher?: typeof fetch } = {}
): Promise<void> {
	const build = o.build ?? version;
	const gone = await sweptHidden(o.fetcher ?? fetch);
	if (gone === null || o.reveal || marked() === build) return;
	if (!(await refreshOldReaders())) return;
	try {
		globalThis.localStorage?.setItem(OLD_READERS_MARK, build);
	} catch {
		// No storage: the pass, which asks only for what is old, runs again next time.
	}
}

let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * A sweep shortly after the last call: the layout calls it on opening and on
 * every screen change, and a burst of those (a redirect after HIDE, a reader
 * moving between chapters) asks the workstation once. `reveal`: whether
 * reveal is on, from the screen's data.
 */
export function sweepSoon(o: { reveal?: boolean } = {}, ms = 1500): void {
	if (timer) clearTimeout(timer);
	timer = setTimeout(() => {
		timer = null;
		void sweep(o).catch(() => {});
	}, ms);
}
