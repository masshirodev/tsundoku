import { mkdirSync, statfsSync } from 'node:fs';
import type Database from 'better-sqlite3';
import {
	DOWN_WAIT_MS,
	failed,
	roomCame,
	roomNeeded,
	waitFor,
	type QueueKind,
	type QueueRow,
	type Wait
} from './queue.ts';
import { hasDisk, edition } from '../edition.ts';
import { fits, isFull, readRoom, type Room } from '../../web/room.ts';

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

// ---- the room rule ----------------------------------------------------------------------

/**
 * Where a lane reads the room before it writes: `roomFor(library)` in the app,
 * in every edition (the disk's on a computer, the browser's in a tab and on
 * THIS PHONE). A spec hands its own, so "full" and "room again" need no full
 * disk. A lane handed none reads nothing, and only a refused write holds it.
 */
export type RoomReader = () => Promise<Room | null>;

const MB = 1024 * 1024;

/**
 * Each lane's last write that found no room, by the lane's name: what its
 * reader said then, and how many files the library held. Kept for the
 * process; a lane that goes forgets its own.
 */
const refusals = new Map<string, { free: number; files: number }>();

const filesHere = (db: Database.Database): number =>
	(db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE available = 1`).get() as { n: number }).n;

/**
 * Whether a failure is the storage being full, by this edition's rule: on a
 * computer an I/O error is the disk failing, which waiting will not mend, so
 * only `ENOSPC` and `SQLITE_FULL` are a full one there (`isFull`'s
 * [ioErrorIsFull]). Asked of a wrapped failure's cause too.
 */
export function foundNoRoom(e: unknown): boolean {
	const io = !hasDisk(edition());
	return isFull(e, io) || isFull((e as { cause?: unknown } | null)?.cause, io);
}

/**
 * [lane]'s write found no room, whatever its reader had said: remembered with
 * what [read] says now, so the lane is not let go on the same number. Asked
 * before the rows are marked, since a full database can refuse those too.
 */
export async function refuseRoom(
	lane: string,
	read: RoomReader | undefined,
	db: Database.Database
): Promise<Room | null> {
	const room = read ? await read() : null;
	refusals.set(lane, { free: room?.free ?? 0, files: filesHere(db) });
	return room;
}

/** Past what a refused write proved, what it asks again: a file grows past where it was cut off. */
export const PROVEN_MARGIN = 64 * MB;

/**
 * What a write the disk refused has proven it needs, where nothing said its
 * size before it began (ffmpeg's episode): more than the bytes it had written
 * when it failed, more than all that was free when it was refused (it filled
 * that), and never less than what was asked before. So the lane holds until
 * the disk has more than the try took, not a megabyte more than it had.
 */
export function provenNeed(o: {
	/** What was asked before the try: its likely size, or a need already proven. */
	asked: number;
	/** The bytes the try had written when it was refused. */
	wrote: number;
	/** The room read at the refusal, once the part was removed. */
	room: Room | null;
}): number {
	return Math.max(o.asked, o.wrote + PROVEN_MARGIN, o.room ? o.room.free + PROVEN_MARGIN : 0);
}

/** Space was given back (REMOVE, a DELETE): every lane's refusal is asked again. */
export const roomMayHaveCome = (): void => refusals.clear();

/**
 * The one room rule every download lane asks before a write, in every edition
 * (doc/DOWNLOADS.md, "A full device waits"). It reads the room once, and
 * answers whether a write of about `need` bytes may start:
 *
 * - after a refused write, not until the reader says more than it said then
 *   (by more than a megabyte, its rounding), or a file here has gone: a book
 *   in a browser is in its database, which keeps its size when a book goes,
 *   so a removal may never show in the browser's number;
 * - with nothing read, yes, unless a write was refused: a reader that won't
 *   say is not a full device;
 * - else when `need` fits past the reserve (`fits`).
 *
 * Each lane brings its own need (a chapter's likely size, a novel's batch, an
 * episode's) and its own refusal test (`foundNoRoom`, and what its writer
 * says instead of a code).
 */
export async function askRoom(
	lane: string,
	read: RoomReader | undefined,
	db: Database.Database
): Promise<(need: number) => boolean> {
	const { room, held } = await readRule(lane, read, db);
	return (need) => !held && (room === null || fits(room, need));
}

/**
 * The room rule's reading (`askRoom`): the room read, and whether a refused
 * write still holds the lane whatever that room says.
 */
async function readRule(
	lane: string,
	read: RoomReader | undefined,
	db: Database.Database
): Promise<{ room: Room | null; held: boolean }> {
	const room = read ? await read() : null;
	const was = refusals.get(lane);
	if (was) {
		const files = filesHere(db);
		if (files >= was.files && (room === null || room.free <= was.free + MB)) {
			// A file attached since is not one removed: the next removal is.
			was.files = files;
			return { room, held: true };
		}
		refusals.delete(lane);
	}
	return { room, held: false };
}

/**
 * The room rule for a lane that holds whole (chapters, episodes): while
 * [next] would not fit, the next one would fit no better, so nothing of the
 * lane starts and [next] carries the lane's one `full` mark, with no try
 * spent. Once it fits, the lane's rows waiting for room go back to the queue,
 * its own kind's only: an episode that asked a gigabyte is not let go because
 * a chapter of 25 MB fits. True when the lane may start [next].
 *
 * The marked row says what it waits for (`roomNeeded`), written on every
 * pass that holds, so a size learnt since (a tab's exact need, a computer's
 * proven one) replaces the guess: [need], while the room read is short of it.
 * While a refused write alone holds the lane, the reading already has room
 * for [need] (Chromium's estimate says gigabytes free whatever the disk), so
 * the size is not what the row waits for, and it says none.
 */
export async function laneHasRoom(o: {
	lane: string;
	kind: QueueKind;
	read: RoomReader | undefined;
	next: Pick<QueueRow, 'entryId' | 'failure'>;
	need: number;
	db: Database.Database;
}): Promise<boolean> {
	const { room, held } = await readRule(o.lane, o.read, o.db);
	const enough = room === null || fits(room, o.need);
	if (!held && enough) {
		roomCame(o.db, o.kind);
		return true;
	}
	if (o.next.failure !== 'full') {
		roomCame(o.db, o.kind);
		waitFor(o.next.entryId, 'full', 0, o.db);
	}
	roomNeeded(o.next.entryId, enough ? 0 : o.need, o.db);
	return false;
}
