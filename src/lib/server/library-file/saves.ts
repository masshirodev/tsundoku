import type { Counts } from '../../library-file/records.ts';

/**
 * The saves being made, and the ones just made, so a page can follow its own
 * (doc/LIBRARY-FILE.md, "Following a save"). A page sees only bytes: how many
 * series are in them, and that a CANCEL really stopped the work, are the
 * server's to say.
 *
 * Kept in memory and bounded, in number and in time: a restart or a takeover
 * forgets them, and the file a page already has is none the worse.
 */

/** What a page may be told of a save: what it holds that shows, and how far it is. */
export type Progress = {
	state: 'making' | 'made' | 'stopped' | 'failed';
	series: number;
	of: number;
	pictureBytes: number;
	/** Highlights whose picture or clip was no longer there: in the file without it. */
	missing: number;
	/** The file's bytes so far; its whole size once `made`. */
	bytes: number;
};

/** What SETTINGS keeps of the last file (`record.ts`), once the page says it has it. */
export type Made = {
	/** Series in it that show, and those that don't. */
	shown: number;
	hidden: number;
	/** Whether the library had hidden series that were not put in. */
	leftOut: boolean;
	bytes: number;
};

type Save = Progress & {
	at: number;
	/** Made with everything in: answered only to a request with reveal on. */
	all: boolean;
	hidden: number;
	leftOut: boolean;
	stop: () => void;
	/** How much the page says it has. */
	got: number;
	asked: number;
	/** Lets a stream that waits for the page look again. */
	wake: () => void;
};

/** The id a page makes for its save: random, so nobody finds another's. */
export const SAVE_ID = /^[0-9a-f]{32}$/;

const MOST = 8;
/** Android's sheet can stay open for hours before a file is really saved. */
const KEPT_MS = 24 * 60 * 60 * 1000;
/** One being made that no page asks after gives its place up to a new one. */
const SILENT_MS = 5 * 60 * 1000;

const saves = new Map<string, Save>();

function tidy(now: number): void {
	for (const s of saves.values()) if (now - s.asked > SILENT_MS) s.stop();
	for (const [id, s] of saves) if (s.state !== 'making' && now - s.at > KEPT_MS) saves.delete(id);
	for (const [id, s] of saves) {
		if (saves.size < MOST) return;
		if (s.state !== 'making') saves.delete(id);
	}
}

/** Nothing to follow it under: too many are being made, or the id is taken. */
export class TooMany extends Error {}

/**
 * Follows the stream `make` answers under `id`; what it answers is sent in its
 * place. `watch` goes to the writer.
 *
 * `ahead` is how many bytes may be made past what the page says it has. A
 * computer's network holds a stream back by itself. Between a tab and the
 * server in its worker nothing does (src/lib/web/relay.ts): without this a
 * phone, whose page passes the file on slowly, would hold most of it in memory,
 * and one made for a page that is gone would be made to its end.
 */
export function follow(
	id: string,
	about: {
		all: boolean;
		leftOut: boolean;
		of: number;
		ahead?: number;
		now?: () => number;
	},
	make: (watch: (counts: Readonly<Counts>, whole: boolean) => void) => ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
	const now = about.now ?? Date.now;
	tidy(now());
	if (saves.has(id) || saves.size >= MOST) throw new TooMany();
	const save: Save = {
		state: 'making',
		series: 0,
		of: about.of,
		pictureBytes: 0,
		missing: 0,
		bytes: 0,
		at: now(),
		all: about.all,
		hidden: 0,
		leftOut: about.leftOut,
		stop: () => {},
		got: 0,
		asked: now(),
		wake: () => {}
	};
	saves.set(id, save);
	const source = make((c) => {
		save.series = c.series;
		save.hidden = c.hidden;
		save.pictureBytes = c.pictureBytes;
		save.missing = c.missingPictures;
	}).getReader();
	const end = (state: Progress['state']) => {
		if (save.state !== 'making') return false;
		save.state = state;
		save.at = now();
		return true;
	};
	const ahead = about.ahead ?? Infinity;
	return new ReadableStream<Uint8Array>(
		{
			start(c) {
				save.stop = () => {
					if (!end('stopped')) return;
					c.error(new Error('the save was stopped'));
					save.wake();
					void source.cancel().catch(() => {});
				};
			},
			async pull(c) {
				while (save.state === 'making' && save.bytes - save.got >= ahead)
					await new Promise<void>((resolve) => (save.wake = resolve));
				if (save.state !== 'making') return;
				try {
					const { done, value } = await source.read();
					// Stopped while it read: the stream has ended in an error already.
					if (save.state !== 'making') return;
					if (done) {
						end('made');
						c.close();
						return;
					}
					save.bytes += value.length;
					c.enqueue(value);
				} catch (e) {
					if (end('failed')) c.error(e);
				}
			},
			async cancel() {
				end('stopped');
				await source.cancel();
			}
		},
		{ highWaterMark: 0 }
	);
}

/** One made with hidden series in it is nobody's to a request that may not see them. */
const seen = (id: string, reveal: boolean): Save | null => {
	const s = saves.get(id);
	return s && (reveal || !s.all) ? s : null;
};

/** How far a save is. `got` is what its page has so far, which lets the next be made. */
export function progressOf(
	id: string,
	reveal: boolean,
	got = 0,
	now = Date.now()
): Progress | null {
	const asked = saves.get(id);
	if (asked) {
		asked.asked = now;
		asked.got = Math.max(asked.got, got);
		asked.wake();
	}
	const s = seen(id, reveal);
	if (!s) return null;
	const { state, series, of, pictureBytes, missing, bytes } = s;
	return { state, series, of, pictureBytes, missing, bytes };
}

/** CANCEL, or a page that went away. Says nothing of whether there was one. */
export const stop = (id: string): void => saves.get(id)?.stop();

/**
 * The page has the file: what it held, once. Null when there is nothing to
 * keep: not one of these, not whole, or not as many bytes as were made.
 * Whoever asks is told none of it.
 */
export function taken(id: string, bytes: number): Made | null {
	const s = saves.get(id);
	if (!s || s.state !== 'made' || s.bytes !== bytes) return null;
	saves.delete(id);
	return { shown: s.series - s.hidden, hidden: s.hidden, leftOut: s.leftOut, bytes };
}

/** For the specs. */
export const forgetSaves = (): void => saves.clear();
