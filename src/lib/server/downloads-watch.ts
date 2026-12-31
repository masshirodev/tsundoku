import { configured, queue } from './downloads.ts';
import { edition, hasDisk } from './edition.ts';
import { queueRows, waitsForRoom } from './engine/queue.ts';
import { phoneQueue, syncPhone } from './engine/worker.ts';
import { arrivedSince, seriesForKey } from './library-sources.ts';
import { getDb } from './db.ts';
import { visibleSeries } from './visibility.ts';
import { queueView, type QueueItem, type QueueView } from '../library/downloads.ts';

/**
 * Watching the queue (doc/DOWNLOADS.md, "Live"): one look at the engine's
 * queue (in the database) for the whole app, every three seconds while a
 * screen is listening, every thirty when none is, telling listening screens
 * what moved over server-sent events: the chapter downloading and how far it
 * is, and a version that changes when anything else does, so a screen reads
 * its data again only then. Importing what arrives is the worker's
 * (engine/run.ts).
 */

export type LiveMessage = {
	/** Changes whenever what the viewer can see of the queue does. */
	version: string;
	downloading: { chapterId: number; fraction: number; page: number; pages: number } | null;
};

type Listener = { reveal: boolean; send: (m: LiveMessage) => void; close: () => void };

const listeners = new Set<Listener>();
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSent = new Map<boolean, string>();
let ticking = false;

/** When this server started: what arrived since is part of a version (below). */
const STARTED = Date.now();

/**
 * What else changes a screen where the server is the device itself. A stream
 * ends there and is opened again every few seconds (STREAM_MS), so a chapter can
 * be queued and land in between and leave the queue as it was last heard: what
 * has arrived is told too, as the viewer may see it. And the whole queue can
 * stand still with nothing in it changed: no room, or the app's reason. Both
 * are told, each whatever the other is: on THIS PHONE a novel's want of room
 * is said beside an app's reason the band does not say (downloads/+page.server.ts,
 * `waits`), so the version moves when either does. What is told of the room is
 * whether it is said (`roomSaid`), not the mark: in a tab the browser's network
 * going says NO ROOM LEFT over a queue nothing in which changed, and a chapter
 * the viewer sees coming into the queue, or the app's on THIS PHONE, takes NO
 * ROOM LEFT off, and its landing puts it back. (Its copying moves neither: a
 * chapter queued is already moving.) Both are worked out from what reveal lets
 * the viewer see, so a hidden series' chapter moves nothing for a viewer
 * without reveal. The app's answer is read only where the app is, as the page
 * reads it.
 */
const besides = (reveal: boolean): string => {
	const on = edition();
	if (hasDisk(on)) return '';
	const phone = on === 'local' ? phoneQueue() : null;
	return `|${arrivedSince(STARTED, reveal)}|${phone?.waiting ?? ''}|${roomSaid(phone, reveal) ? 'full' : ''}`;
};

/**
 * Whether the queue is said to wait for room (doc/DOWNLOADS.md, "DOWNLOADS
 * says so") to a viewer, [phone] being the app's last answer on THIS PHONE,
 * null in a tab, and [reveal] whether the viewer sees hidden series. Only
 * while a row is marked so, and only while nothing the viewer sees moves: NO
 * ROOM LEFT stands in place of the progress line, so over a live download it
 * would hide it, and the band would come and go while the queue moves.
 *
 * What holds the whole queue says so at once: on THIS PHONE the app's network
 * or its PAUSE, in a tab the browser's network, which every lane of a tab
 * waits for (engine/worker.ts' `tabWaits`). Otherwise the queue moves while a
 * row is DOWNLOADING, or is QUEUED in a lane that carries no mark. A lane is a
 * row's kind: chapters, novels and episodes each wait for room on their own,
 * and each holds whole while it waits. The chapters' and the episodes' lanes
 * mark only the row they would start next (engine/lane.ts' `laneHasRoom`), and
 * the novels' put theirs on after a pass where nothing went, or on a batch
 * whose book was refused, and take every one off before any novel goes
 * (novels/downloader.ts' `runPass` and `runBatch`), so a row behind a mark
 * stands still however it is marked. A DOWNLOADING row moves even in a lane
 * with a mark: a write refused mid-pass marks its own row while another
 * chapter of the pass is still being written.
 *
 * The mark and the lanes it holds are the device's, read over every row, the
 * hidden series' too: the room is the device's, and a lane held by a hidden
 * series' chapter holds the visible ones behind it. Whether a row moves is
 * asked only of the rows the viewer sees (`visibleSeries`, as `keptBooks`
 * asks it): a hidden series' row moving is no progress line of theirs, so for
 * a viewer without reveal NO ROOM LEFT hides nothing, and the band's coming
 * and going says nothing of a hidden series.
 *
 * On THIS PHONE the marked row is a novel, this server's to download into the
 * browser's storage: the app's manga never carry the mark, and the episodes'
 * lane does not run there. The app's own reasons, which are the whole app's,
 * are the caller's to put first.
 */
export function roomSaid(phone: ReturnType<typeof phoneQueue>, reveal: boolean): boolean {
	if (!waitsForRoom()) return false;
	if (
		phone
			? phone.waiting === 'offline' || phone.waiting === 'paused'
			: globalThis.navigator?.onLine === false
	)
		return true;
	const db = getDb();
	const rows = queueRows(db);
	const held = new Set(
		rows.filter((r) => r.state === 'queued' && r.failure === 'full').map((r) => r.kind)
	);
	const seen = new Map<number, boolean>();
	const sees = (seriesId: number) => {
		if (!seen.has(seriesId)) seen.set(seriesId, visibleSeries(db, seriesId, reveal) !== null);
		return seen.get(seriesId);
	};
	return !rows.some(
		(r) =>
			(r.state === 'downloading' || (r.state === 'queued' && !held.has(r.kind))) && sees(r.seriesId)
	);
}

/**
 * The rows the viewer sees that wait for room, each with the size it waits for
 * (engine/queue.ts' `roomNeeded`): a mark put on, let go or resized moves no
 * count, yet changes what an opened group says (NO ROOM · WAITS FOR). States
 * and sizes only, never a download's bytes, since the series screen listens to
 * the same version. Empty while nothing waits for room, so such a queue's
 * version is as it always was.
 */
function roomMarks(v: QueueView): string {
	const seen = new Set(v.groups.flatMap((g) => g.chapters.map((c) => c.chapterId)));
	const marked = queueRows()
		.filter((r) => r.state === 'queued' && r.failure === 'full' && seen.has(r.entryId))
		.map((r) => `${r.entryId}:${r.error}`);
	return marked.length ? `|full:${marked.join(',')}` : '';
}

/**
 * A server's books kept offline the viewer may see, each by its entry and
 * state (doc/DOWNLOADS.md, "The queue"), so a book queued, starting, landing,
 * failing or cancelled moves the screen, wherever it was pressed. Never their
 * bytes: the series screen listens to the same version. Read through the
 * queue's own rows and the visibility rule, not through opds/keep.ts, which
 * every page's layout would then load (the OPDS client and the zip writer)
 * with `ensureWatcher`. Empty without a book, so a queue of none has the
 * version it always had.
 */
function keptBooks(reveal: boolean): string {
	const db = getDb();
	const seen = new Map<number, boolean>();
	const shown = queueRows(db, 'opds').filter((r) => {
		if (!seen.has(r.seriesId)) seen.set(r.seriesId, visibleSeries(db, r.seriesId, reveal) !== null);
		return seen.get(r.seriesId);
	});
	return shown.length
		? `|kept:${shown.map((r) => `${r.entryId}:${r.state}:${r.failure}`).join(',')}`
		: '';
}

/** What one viewer can see of the queue, reduced to a version and the chapter downloading. */
function messageFor(items: QueueItem[], running: boolean, reveal: boolean): LiveMessage {
	const v = queueView(items, seriesForKey, reveal);
	const d = running ? v.downloading : null;
	return {
		version: [
			running ? 'run' : 'stop',
			v.queued,
			v.failures.map((f) => f.chapterId).join(','),
			v.groups.map((g) => `${g.mangaId}:${g.count}`).join(',')
		]
			.join('|')
			.concat(besides(reveal), roomMarks(v), keptBooks(reveal)),
		downloading: d && {
			chapterId: d.chapterId,
			fraction: d.progress,
			page: Math.round(d.progress * Math.max(0, d.pageCount)),
			pages: Math.max(0, d.pageCount)
		}
	};
}

async function tick() {
	timer = null;
	if (ticking) return schedule();
	ticking = true;
	try {
		// On THIS PHONE the queue is the app's to move: asked what it did since.
		await syncPhone();
		const q = await queue();
		for (const reveal of [false, true]) {
			const mine = [...listeners].filter((l) => l.reveal === reveal);
			if (!mine.length) continue;
			const m = messageFor(q.items, q.running, reveal);
			for (const l of mine) l.send(m);
			lastSent.set(reveal, m.version);
		}
	} catch {
		// Not answering: the screens already say so on their next load.
	} finally {
		ticking = false;
	}
	schedule();
}

function schedule() {
	if (timer) return;
	timer = setTimeout(() => void tick(), listeners.size ? 3000 : 30_000);
	// Background work: it never keeps a stopping server alive (see below).
	timer.unref();
}

/** Started by the first page load that shows the queue; harmless to call again. */
export function ensureWatcher() {
	if (configured() && !timer) schedule();
}

/**
 * How long one stream lasts where the server is the browser's own: in a tab,
 * and on THIS PHONE, whose web build runs in Android's WebView. A screen that
 * closes tells this server nothing: the service worker lets go of its own port
 * alone (src/lib/web/relay.ts), and no message carries the cancel on to the
 * leader or to this worker, so the route's `abort` and `cancel` never fire.
 * Without this end a closed screen's listener would stay for the tab's life,
 * the watcher would look every 3 s rather than 30, and the leader would keep
 * the service worker awake for good (web/boot.js, `keepAwake`); a stream the
 * browser cuts under the page stays the same way. Ended here, a stream is
 * opened again by the screen that still wants one (EventSource's own
 * reconnect), which remembers what it last heard, and what landed meanwhile is
 * told (`besides`). Firefox no longer ends such a stream at about 30 s: with
 * this raised to 90 s, one stream lived 80 s in Firefox 155 and Chromium 153
 * and heard a chapter land at 44 s (doc/DOWNLOADS.md, "In a tab").
 */
const STREAM_MS = 15_000;

/** A screen listening for the queue's changes. Returns the way to stop. */
export function listen(
	reveal: boolean,
	send: (m: LiveMessage) => void,
	close: () => void = () => {}
): () => void {
	const l = { reveal, send, close };
	listeners.add(l);
	const end = hasDisk(edition())
		? null
		: setTimeout(() => {
				listeners.delete(l);
				close();
			}, STREAM_MS);
	// The first message at once, so the screen has its baseline.
	if (timer) clearTimeout(timer);
	timer = null;
	void tick();
	return () => {
		if (end) clearTimeout(end);
		listeners.delete(l);
		if (!listeners.size) lastSent = new Map();
	};
}

/**
 * On SIGTERM adapter-node closes the server and waits for its connections,
 * but a live screen's stream never ends by itself, so `systemctl restart`
 * sits out the 90 s stop timeout and is killed. Ending the
 * streams, with the timer above unref'd, lets the process exit at once.
 */
function stopAll() {
	if (timer) clearTimeout(timer);
	timer = null;
	for (const l of [...listeners]) l.close();
	listeners.clear();
}
process.once('SIGTERM', stopAll);
process.once('SIGINT', stopAll);
