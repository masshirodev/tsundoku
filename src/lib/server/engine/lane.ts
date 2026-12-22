import { mkdirSync, statfsSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { DOWN_WAIT_MS, failed, waitFor, type QueueRow, type Wait } from './queue.ts';
import { hasDisk, edition } from '../edition.ts';
import { readRoom, type Room } from '../../web/room.ts';

/**
 * The one worker shell every download lane runs in (doc/DOWNLOADS.md, "The
 * queue and the worker"): chapters, novels, episodes and the OPDS keep. Each
 * lane brings its pass and how its rows recover; the shell brings the rest,
 * the same for all of them:
 *
 * - the rows a stopped process left DOWNLOADING go back to the queue before
 *   the first pass, and again after a pass that threw, since that pass may not
 *   have settled its rows (the database refused even that);
 * - a pass that throws is logged and the next waits `AFTER_THROW_MS`: the disk
 *   or the database, most likely, which three seconds will not have mended;
 * - one lane of a name runs in a process: a second start (a dev server's
 *   reload loads a fresh module, whose start would otherwise join the old
 *   timer) stops the first, waits for its pass to end, and only then recovers,
 *   so no row is put back while the old pass is still writing it;
 * - SIGTERM, SIGINT and SvelteKit's `sveltekit:shutdown` stop it, and so does
 *   the stop it returns.
 *
 * The phone round is no timer (the app downloads; `syncPhone` asks it), so it
 * takes only `guardOnce`, the same reload guard.
 */

/** Between two passes of a lane with nothing to say. */
export const EVERY_MS = 3000;
/** After a pass that threw. */
export const AFTER_THROW_MS = 30_000;

export type LaneSpec = {
	/** Names the lane in the log, and once per process. */
	name: string;
	/** Puts back what a stopped pass left DOWNLOADING: this lane's rows only. */
	recover: () => void;
	/** One pass. */
	pass: () => Promise<unknown>;
	/** Before the first pass; lanes start a little apart. */
	firstMs?: number;
};

export type Lane = {
	/** Stops the timer; resolves when a pass under way has ended. */
	stop: () => Promise<void>;
	/** Runs the next pass now, or right after the one under way: a press that queued something. */
	wake: () => void;
};

const SIGNALS = ['SIGTERM', 'SIGINT', 'sveltekit:shutdown'] as const;

/** The lanes running in this process, across a dev server's reload of the modules. */
const running = globalThis as { __tsundokuLanes?: Record<string, Lane> };
const lanes = () => (running.__tsundokuLanes ??= {});

/** The lane of [name] running now, if one is: for a press that wants it sooner. */
export const laneOf = (name: string): Lane | null => lanes()[name] ?? null;

/** Stops whatever ran under [name] before, and keeps [stop] as what to stop next time. */
export function guardOnce(name: string, stop: () => Promise<void>): Promise<void> {
	const before = lanes()[name];
	lanes()[name] = { stop, wake: () => {} };
	return before ? before.stop().catch(() => {}) : Promise.resolve();
}

/** Starts [spec]'s lane, stopping one of the same name first. */
export function startLane(spec: LaneSpec): Lane {
	const before = lanes()[spec.name];
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let pass: Promise<void> | null = null;
	let again = false;
	/** Woken before its first timer was set: the first pass comes at once. */
	let soon = false;
	/** A pass ended without settling its rows. */
	let unsettled = true;

	const schedule = (ms: number) => {
		if (stopped) return;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => void tick(), ms);
		timer.unref?.();
	};
	const tick = async () => {
		timer = null;
		if (stopped) return;
		let wait = EVERY_MS;
		pass = (async () => {
			try {
				if (unsettled) spec.recover();
				unsettled = true;
				again = false;
				await spec.pass();
				unsettled = false;
			} catch (err) {
				wait = AFTER_THROW_MS;
				console.warn(`tsundoku: ${spec.name}: ${(err as Error).message}`);
			}
		})();
		await pass;
		pass = null;
		schedule(again && wait === EVERY_MS ? 0 : wait);
	};
	const stopping = () => void lane.stop();
	const lane: Lane = {
		stop: async () => {
			stopped = true;
			if (timer) clearTimeout(timer);
			timer = null;
			for (const s of SIGNALS) process.off?.(s as NodeJS.Signals, stopping);
			if (lanes()[spec.name] === lane) delete lanes()[spec.name];
			await pass;
		},
		wake: () => {
			if (stopped) return;
			if (pass) again = true;
			else if (timer) schedule(0);
			else soon = true;
		}
	};
	lanes()[spec.name] = lane;
	for (const s of SIGNALS) process.once?.(s as NodeJS.Signals, stopping);
	// The old lane's pass ends before this one's first recover: until then it may
	// still be writing a row that recover would put back.
	void (before ? before.stop().catch(() => {}) : Promise.resolve()).then(() =>
		schedule(soon ? 0 : (spec.firstMs ?? 1000))
	);
	return lane;
}

/**
 * What a failed try does to its row: waits for [wait] without spending a try,
 * or counts the try (`failed`: its backoff, or FAILED after `MAX_TRIES`). Each
 * lane says which of its failures wait; this is where every lane's say lands.
 */
export function settleTry(
	row: Pick<QueueRow, 'entryId'>,
	failure: string,
	message: string,
	wait: Wait | null,
	now: number,
	db: Database.Database
): void {
	if (wait === 'down') waitFor(row.entryId, 'down', now + DOWN_WAIT_MS, db);
	else if (wait === 'full') waitFor(row.entryId, 'full', 0, db);
	else failed(row.entryId, failure, message, now, db);
}

/**
 * The room a disk leaves under [dir], in `web/room.ts`' terms, so its reserve
 * and its `fits` hold for a disk too; null where the disk won't say. Read here
 * and not in room.ts, which screens import: `node:fs` would follow it into the
 * client's bundle.
 */
export function diskRoom(dir: string): Room | null {
	try {
		mkdirSync(dir, { recursive: true });
		const s = statfsSync(dir);
		const free = Number(s.bavail) * Number(s.bsize);
		return { used: Math.max(0, Number(s.blocks) * Number(s.bsize) - free), free };
	} catch {
		return null;
	}
}

/**
 * The room every lane asks before it writes under [dir]: what the browser
 * leaves this site where the library is in it (a tab, THIS PHONE), else the
 * disk's. One reader, so each lane's reserve and refusals agree.
 */
export const roomFor = (dir: string): Promise<Room | null> =>
	hasDisk(edition()) ? Promise.resolve(diskRoom(dir)) : readRoom();
