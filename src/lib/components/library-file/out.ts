import { readRoom } from '$lib/web/room';
import { saveBlob } from '$lib/web/download';

/**
 * How a library file leaves the page, in each edition (doc/LIBRARY-FILE.md,
 * "Each edition's way out"). A browser gathers it and hands it to its own
 * downloads; inside the phone app, THIS PHONE's page or a paired computer's,
 * it goes to the app a piece at a time, which asks Android where it goes,
 * since its WebView saves no download.
 */
export type End =
	/** `place` only where the answer names one. */
	| { end: 'saved'; name: string; place: 'downloads' | null }
	| { end: 'closed' }
	/**
	 * `left`: part of it is where the person chose, and the app could not take it away.
	 * `gone`: what the person chose was an earlier file, and it was lost on the way.
	 */
	| { end: 'full'; free: number | null; left?: boolean; gone?: boolean }
	| { end: 'failed'; left?: boolean; gone?: boolean }
	/** Nothing on the phone answers "where should this go". */
	| { end: 'nobody' };

export type Out = {
	/** Whether the person is asked where it goes, once it is made. */
	asks: boolean;
	/** Null when it can start. */
	begin(): Promise<End | null>;
	/** Null when it was taken. */
	write(piece: Uint8Array<ArrayBuffer>): Promise<End | null>;
	finish(name: string): Promise<End>;
	/** Let go of what was taken so far. */
	drop(): void;
};

const isRangeOrQuota = (e: unknown) =>
	e instanceof RangeError || (e as { name?: unknown } | null)?.name === 'QuotaExceededError';

/**
 * Gathered by the browser itself, as a `Response`'s blob, which it may keep on its
 * own disk; pieces held here until the end stay in memory, several times over in
 * Firefox (doc/LIBRARY-FILE.md, "Measured in a browser").
 */
export function browserOut(): Out {
	const through = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>();
	const into = through.writable.getWriter();
	const blob = new Response(through.readable).blob();
	// Asked after in `finish`; until then a failure is a write's to say.
	blob.catch(() => {});
	let dropped = false;
	const drop = () => {
		dropped = true;
		void into.abort().catch(() => {});
	};
	/** The browser had no memory or no storage for it: the one failure a page here is told of. */
	const not = (e: unknown): End => {
		drop();
		return isRangeOrQuota(e) ? { end: 'full', free: null } : { end: 'failed' };
	};
	return {
		asks: false,
		begin: async () => null,
		write: async (piece) => {
			try {
				await into.write(piece);
				return null;
			} catch (e) {
				return not(e);
			}
		},
		finish: async (name) => {
			try {
				await into.close();
				const whole = await blob;
				// CANCEL is there while the browser finishes it, and a closed stream can't
				// be aborted: without asking, the file would be downloaded all the same.
				if (dropped) return { end: 'closed' };
				saveBlob(whole, name);
				return { end: 'saved', name, place: 'downloads' };
			} catch (e) {
				return not(e);
			}
		},
		drop
	};
}

// ---- THIS PHONE ------------------------------------------------------------------------

/** The app's numbered calls (web/app-bridge.js), which web/boot.js leaves here for LOCAL alone. */
export type AppCalls = { call: (op: string, ...args: string[]) => Promise<string> };
export const appHere = (): AppCalls | null =>
	(globalThis as { __tsundokuApp?: AppCalls | null }).__tsundokuApp ?? null;

/** What the app puts in a paired computer's page: a web message listener's object (SaveDoor.kt). */
type Port = {
	onmessage: ((event: { data: unknown }) => void) | null;
	postMessage(text: string): void;
};
const SEP = '\u0001';
let door: { port: Port; calls: AppCalls } | null = null;

/**
 * The app's door for a paired computer's page, `tsundokuSave`, which answers
 * the six `save-*` calls and nothing else, numbered as web/app-bridge.js numbers
 * LOCAL's (the self-hosted build has no web/boot.js, so the client is here).
 * Made once for the object it finds.
 */
function computerDoor(): AppCalls | null {
	const port = (globalThis as { tsundokuSave?: Port }).tsundokuSave;
	if (!port || typeof port.postMessage !== 'function') return null;
	if (door?.port === port) return door.calls;
	const pending = new Map<number, (answer: string) => void>();
	let next = 1;
	port.onmessage = (event) => {
		const text = String(event.data);
		const cut = text.indexOf(SEP);
		const id = Number(text.slice(0, cut));
		pending.get(id)?.(text.slice(cut + 1));
		pending.delete(id);
	};
	const calls: AppCalls = {
		call: (op, ...args) =>
			new Promise((resolve) => {
				const id = next++;
				pending.set(id, resolve);
				port.postMessage([String(id), op, ...args].join(SEP));
			})
	};
	door = { port, calls };
	return calls;
}

/**
 * Where a file leaves through the app, or null in a browser: LOCAL's own calls
 * first, else the door a paired computer's page has. Either goes to Android's
 * "save to" sheet.
 */
export const saveDoorHere = (): AppCalls | null => appHere() ?? computerDoor();

/** What the app says of the phone: its model, for the name, and the room it has. */
export type Phone = { model: string | null; free: number | null };

export async function aboutPhone(app = saveDoorHere()): Promise<Phone> {
	try {
		const said = JSON.parse((await app?.call('save-about')) || 'null') as Partial<Phone> | null;
		return {
			model: typeof said?.model === 'string' ? said.model : null,
			free: typeof said?.free === 'number' && said.free >= 0 ? said.free : null
		};
	} catch {
		// An older app has no such call, and answers nothing.
		return { model: null, free: null };
	}
}

/** In slices, since an argument list as long as a piece overflows the stack. */
export function base64(bytes: Uint8Array): string {
	let text = '';
	for (let at = 0; at < bytes.length; at += 0x8000)
		text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(text);
}

/** The app's answer as an end, or null for "taken". `LibrarySave.kt` writes them. */
async function ended(answer: string, app: AppCalls): Promise<End | null> {
	const [word, ...rest] = answer.split('\n');
	if (word === 'OK') return null;
	if (word === 'SAVED') {
		const [place, ...name] = rest;
		return {
			end: 'saved',
			name: name.join('\n'),
			place: place === 'downloads' ? 'downloads' : null
		};
	}
	if (word === 'CLOSED') return { end: 'closed' };
	// Each a line of its own, in any order; an older app says neither `gone` nor more than `left`.
	// Only here: SAVED's lines are a place and a name, and a name may be any word.
	const left = rest.includes('left');
	const gone = rest.includes('gone') ? { gone: true } : {};
	if (word === 'FULL') return { end: 'full', free: (await aboutPhone(app)).free, left, ...gone };
	if (word === 'NOBODY') return { end: 'nobody' };
	return { end: 'failed', left, ...gone };
}

/**
 * One call at a time: each piece is written before the next is sent, so they
 * arrive in order and no more than one is held on either side.
 */
export function phoneOut(app: AppCalls): Out {
	let id = '';
	let n = 0;
	return {
		asks: true,
		async begin() {
			const answer = await app.call('save-begin');
			if (!answer.startsWith('OK\n')) return ended(answer || 'ERR', app);
			id = answer.slice(3);
			return null;
		},
		write: async (piece) =>
			ended((await app.call('save-piece', id, String(n++), base64(piece))) || 'ERR', app),
		async finish(name) {
			const made = await ended((await app.call('save-done', id, String(n))) || 'ERR', app);
			if (made) return made;
			const end = await ended((await app.call('save-sheet', id, name)) || 'ERR', app);
			// Some providers give the file no name: it is the one that was asked for, as far as is known.
			if (end?.end === 'saved' && end.name.trim() === '') return { ...end, name };
			return end ?? { end: 'failed' };
		},
		drop() {
			if (id) void app.call('save-drop', id);
			id = '';
		}
	};
}

/** A piece of a file the page already holds: what one call carries, as base64 a third more. */
export const PIECE = 1024 * 1024;

/**
 * A whole file the page already holds (SAVE A REPORT, a highlight's copy),
 * through the app as a library file goes: in pieces, each answered before the
 * next, then Android's sheet. Its end, which a browser's download never tells.
 */
export async function saveThroughApp(app: AppCalls, blob: Blob, name: string): Promise<End> {
	const out = phoneOut(app);
	try {
		const refused = await out.begin();
		if (refused) return refused;
		for (let at = 0; at < blob.size; at += PIECE) {
			const piece = new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer());
			const end = await out.write(piece);
			if (end) {
				out.drop();
				return end;
			}
		}
		return await out.finish(name);
	} catch {
		out.drop();
		return { end: 'failed' };
	}
}

/**
 * The room there is for a file, or null where nobody says: the browser's own
 * answer for this site, or the app's for the phone. The phone holds the file
 * twice while it is copied to where the person chose.
 */
export async function roomHere(
	app = saveDoorHere()
): Promise<
	{ free: number; times: 1 | 2; model: string | null } | { free: null; model: string | null }
> {
	if (app) {
		const { free, model } = await aboutPhone(app);
		return free === null ? { free, model } : { free, times: 2, model };
	}
	const room = await readRoom();
	return room ? { free: room.free, times: 1, model: null } : { free: null, model: null };
}
