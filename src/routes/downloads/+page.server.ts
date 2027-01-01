import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import {
	arrivedSince,
	configured,
	dequeue,
	notAnsweringSince,
	pausedAt,
	queue,
	retry,
	seriesForKey,
	setPaused,
	toTheTop,
	isDownloadsError
} from '$lib/server/downloads';
import { queueRows } from '$lib/server/engine/queue';
import { roomSaid } from '$lib/server/downloads-watch';
import { downloadsHere, edition, hasDisk } from '$lib/server/edition';
import { phoneAnswered, phoneQueue } from '$lib/server/engine/worker';
import {
	failedWhy,
	keptView,
	keyFamily,
	queueView,
	roomWaitOf,
	type QueueView
} from '$lib/library/downloads';
import { cancelSeriesKeep, keptQueue } from '$lib/server/opds/keep';
import { SOURCE_FAMILIES } from '$lib/library/kinds';
import { m } from '$lib/paraglide/messages';

/**
 * The download queue (Index Downloads 8–9, 12; doc/DOWNLOADS.md): what's
 * downloading, failures first, then series in the queue's order, then a
 * server's books kept offline. Hidden means hidden, here as everywhere:
 * queueView() leaves out what reveal would hide, keptQueue() never reads it,
 * and every action below acts only on what the viewer can see.
 *
 * With no engine set up (`configured()`) there is no chapters' queue to ask,
 * but a server's books need none: the screen is KEPT OFFLINE alone, as of its
 * load, while the viewer sees a book kept, and 404 once they see none, so a
 * hidden series' books say nothing of it either.
 */

/** How many series are listed before "+ N MORE SERIES". */
const SHOWN = 20;
/** How many of an opened series' chapters are listed. */
const OPENED = 4;

export const load: PageServerLoad = async ({ cookies, url }) => {
	const reveal = isRevealed(cookies);
	const now = Date.now();
	const recent = {
		hour: arrivedSince(now - 3_600_000, reveal),
		day: arrivedSince(now - 86_400_000, reveal)
	};
	const on = edition();
	if (on === 'local') await phoneAnswered();
	const phone = on === 'local' ? phoneQueue() : null;
	/**
	 * Where the space used and left is asked: of the browser by the page itself
	 * in a tab, of the app on THIS PHONE, whose files they are; nowhere on a
	 * computer, whose disk is not the screen's business.
	 */
	const space = hasDisk(on)
		? null
		: on === 'local'
			? phone && { used: phone.kept, left: Number.isFinite(phone.left) ? phone.left : null }
			: ('browser' as const);
	/** Whether this edition downloads anything at all (doc/DOWNLOADS.md, "Where each edition downloads"). */
	const here = SOURCE_FAMILIES.some((f) => downloadsHere(on, f));
	const open = Number(url.searchParams.get('open')) || null;
	const kept = keptBooks(reveal, open, hasDisk(on));
	if (!configured()) {
		// Nothing is asked of an engine there is none of: no NOT ANSWERING
		// (`down`), and no chapters' queue, whose rows nothing here downloads.
		if (kept.books === 0) error(404, 'not found');
		return { down: null, recent, here, stuck: false, space, kept, view: null };
	}
	let q;
	try {
		q = await queue();
	} catch {
		return {
			down: { since: notAnsweringSince() ?? now },
			recent,
			here,
			stuck: false,
			space,
			kept,
			view: null
		};
	}
	const v = queueView(q.items, seriesForKey, reveal);
	// What an older build queued and this one never fetches: still listed, so it
	// can be emptied. Asked of what the viewer sees, so nothing hidden shows.
	const stuck = v.groups.some((g) => {
		const family = keyFamily(g.key);
		return family !== null && !downloadsHere(on, family);
	});
	const all = url.searchParams.get('more') === '1';
	// What the engine's items don't carry, read from the queue's own rows by
	// entry, and only when a failure or an opened group says it: why an episode
	// failed (its host's line, or a way of sending video a tab doesn't keep yet:
	// doc/ANIME.md, "Downloading"), and what an opened group's row waits for
	// (doc/DOWNLOADS.md, "A full device waits"). Only the episode lane writes a
	// reason, so a chapter never has one; every lane marks a row waiting for room.
	const rows = new Map(
		v.failures.length || v.groups.some((g) => g.mangaId === open)
			? queueRows().map((r) => [r.entryId, r])
			: []
	);
	const why = (id: number) => {
		const r = rows.get(id);
		return r && r.state === 'failed' ? failedWhy(r) : null;
	};
	const room = (id: number) => {
		const r = rows.get(id);
		return r && r.state === 'queued' ? roomWaitOf(r) : null;
	};
	return {
		down: null,
		recent,
		here,
		stuck,
		space,
		kept,
		view: {
			running: q.running,
			pausedAt: q.running ? null : pausedAt(),
			queued: v.queued,
			/** Why everything listed waits, if it does; said only of what the viewer sees. */
			waits: v.queued === 0 || hasDisk(on) ? null : waits(phone, reveal),
			downloading: v.downloading && {
				chapterId: v.downloading.chapterId,
				title: v.downloading.series?.title ?? v.downloading.mangaTitle,
				number: v.downloading.number,
				progress: v.downloading.progress,
				pages: v.downloading.pageCount
			},
			// An episode downloads in its own lane (doc/ANIME.md, "Downloading"): its own line, in %.
			downloadingEpisode: v.downloadingEpisode && {
				chapterId: v.downloadingEpisode.chapterId,
				title: v.downloadingEpisode.series?.title ?? v.downloadingEpisode.mangaTitle,
				number: v.downloadingEpisode.number,
				progress: v.downloadingEpisode.progress
			},
			failures: v.failures.map((f) => ({
				chapterId: f.chapterId,
				title: f.series?.title ?? f.mangaTitle,
				name: f.name,
				number: f.number,
				episodes: f.episodes,
				tries: f.tries,
				why: why(f.chapterId)
			})),
			groups: (all ? v.groups : v.groups.slice(0, SHOWN)).map((g) => ({
				mangaId: g.mangaId,
				series: g.series,
				title: g.title,
				count: g.count,
				span: g.span,
				active: g.active,
				episodes: g.episodes,
				open: g.mangaId === open,
				chapters:
					g.mangaId === open
						? g.chapters
								.slice(0, OPENED)
								.map((c) => ({ number: c.number, name: c.name, room: room(c.chapterId) }))
						: []
			})),
			more: all ? 0 : Math.max(0, v.groups.length - SHOWN),
			series: v.groups.length
		}
	};
};

/**
 * Why the whole queue stands still, in KEEP ON PHONE's words for it: on THIS
 * PHONE the app's own reason, its LIMIT and its MOBILE DATA among them; in a
 * tab, the browser's storage being full. PAUSED is the queue's own state, and no
 * network is the device's, so neither is said here. A computer is never asked:
 * the room rule holds each of its lanes on its own, `waitsForRoom` is the whole
 * queue's, and the band would stand over a lane still downloading. Its marked
 * row's NO ROOM · WAITS FOR says it instead (doc/DOWNLOADS.md, "A full device
 * waits").
 *
 * In a tab, and on THIS PHONE where a novel is this server's to download into
 * the browser's storage and can wait for room the app knows nothing of, the
 * want of room is said only while the queue stands still as [reveal] lets the
 * viewer see it: no lane without a mark has a row of theirs queued, and no row
 * of theirs is DOWNLOADING (downloads-watch.ts' `roomSaid`, which tells why),
 * so NO ROOM LEFT never stands over a live download in either. The mark, and
 * the lanes it holds, are the device's, whoever's series carries it. A tab's
 * network, or the app's network or PAUSE, holds the whole queue, and then the
 * want of room is said whatever the rows say. The app's own reason wins over
 * it. downloads-watch.ts' `besides` tells a screen when either moves.
 */
function waits(
	phone: ReturnType<typeof phoneQueue>,
	reveal: boolean
): { why: 'full' | 'limit' | 'wifi'; limit: number } | null {
	const why = phone?.waiting;
	if (phone && (why === 'full' || why === 'limit' || why === 'wifi'))
		return { why, limit: phone.limit };
	return roomSaid(phone, reveal) ? { why: 'full', limit: 0 } : null;
}

/**
 * A server's books kept offline, by series (doc/DOWNLOADS.md, "The queue"):
 * read beside the engine's queue, never through it, since a book needs no
 * engine and PAUSE does not hold its lane. [open] lists a series' first
 * books, as an opened group of chapters does; [disk] is whose room TOO BIG
 * names, the disk's on a computer.
 */
function keptBooks(reveal: boolean, open: number | null, disk: boolean) {
	const books = keptQueue(reveal);
	return {
		disk,
		books: books.length,
		groups: keptView(books).map((g) => ({
			series: g.series,
			keeping: g.keeping,
			active: g.active,
			failed: g.failed,
			count: g.books.length,
			open: g.series.id === open,
			books: g.series.id === open ? g.books.slice(0, OPENED) : []
		}))
	};
}

/** The queue as the viewer may act on it, asked again: never a cached copy. */
async function visible(cookies: Parameters<Actions[string]>[0]['cookies']): Promise<QueueView> {
	const q = await queue();
	return queueView(q.items, seriesForKey, isRevealed(cookies));
}

const ids = (form: FormData, name: string) =>
	form
		.getAll(name)
		.map(Number)
		.filter((n) => Number.isInteger(n) && n > 0);

/** Every action: the engine not answering is a refusal the page bands, not an error page. */
async function guarded<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		if (isDownloadsError(e)) return fail(503, { message: m.downloads_not_answering() });
		throw e;
	}
}

export const actions: Actions = {
	pause: async () => guarded(async () => (await setPaused(true), { ok: true })),
	resume: async () => guarded(async () => (await setPaused(false), { ok: true })),

	/** RETRY on one failure, or RETRY ALL. */
	retry: async ({ request, cookies }) =>
		guarded(async () => {
			const form = await request.formData();
			const v = await visible(cookies);
			const wanted = new Set(ids(form, 'chapter'));
			const all = form.get('all') === '1';
			await retry(v.failures.filter((f) => all || wanted.has(f.chapterId)).map((f) => f.chapterId));
			return { ok: true };
		}),

	/** ✕ on a failure: it leaves the queue, and the chapter stays NOT DOWNLOADED. */
	drop: async ({ request, cookies }) =>
		guarded(async () => {
			const wanted = new Set(ids(await request.formData(), 'chapter'));
			const v = await visible(cookies);
			await dequeue(v.failures.filter((f) => wanted.has(f.chapterId)).map((f) => f.chapterId));
			return { ok: true };
		}),

	/** CANCEL N: a series' chapters out of the queue. */
	cancel: async ({ request, cookies }) =>
		guarded(async () => {
			const manga = Number((await request.formData()).get('manga'));
			const g = (await visible(cookies)).groups.find((x) => x.mangaId === manga);
			if (!g) return fail(404, { message: m.downloads_not_in_queue() });
			await dequeue(g.chapters.map((c) => c.chapterId));
			return { ok: true };
		}),

	/**
	 * CANCEL N on a server's series: every book of it out of the queue, the one
	 * under way stopped, as the series page's CANCEL does (`cancelSeriesKeep`,
	 * never `dequeue`, which would leave the lane's download running). Asked of
	 * the books the viewer sees, read again; no engine is needed. With no engine,
	 * the last book the viewer sees takes the screen with it (its load answers
	 * 404 then), so the reader goes back to the library, where its ← goes.
	 */
	keepCancel: async ({ request, cookies }) => {
		const series = Number((await request.formData()).get('series'));
		const reveal = isRevealed(cookies);
		const g = keptView(keptQueue(reveal)).find((x) => x.series.id === series);
		if (!g) return fail(404, { message: m.downloads_not_in_queue() });
		cancelSeriesKeep(series);
		if (!configured() && keptQueue(reveal).length === 0) redirect(303, '/');
		return { ok: true };
	},

	/** ↑ TO THE TOP: a series ahead of the rest, its chapters in their own order. */
	top: async ({ request, cookies }) =>
		guarded(async () => {
			const manga = Number((await request.formData()).get('manga'));
			const g = (await visible(cookies)).groups.find((x) => x.mangaId === manga);
			if (!g) return fail(404, { message: m.downloads_not_in_queue() });
			await toTheTop(g.chapters.map((c) => c.chapterId));
			return { ok: true };
		})
};
