import { BLOCK_BYTES, LIMITS, type Limits } from './limits.ts';
import { damaged, LibraryFileRefused } from './refusal.ts';

/**
 * A library file's outside (doc/LIBRARY-FILE.md, "The container"): a short
 * header in the clear, then blocks of exactly BLOCK_BYTES (the last one
 * shorter), each followed by 16 bytes that check it, then eight bytes that say
 * the file is whole.
 *
 * Blocks are cut by size and never by what is in them, so a locked file shows
 * its size and nothing else: not where a picture starts, nor how many there
 * are.
 *
 * Only globals Node and every browser share: `crypto.subtle`, `TextEncoder`.
 */

const enc = new TextEncoder();

/** 0x89 and the line ends catch a copy made as text; none of it is a text file's start. */
export const MAGIC = Uint8Array.of(0x89, 0x54, 0x53, 0x55, 0x4e, 0x0d, 0x0a, 0x1a);
/** The last eight bytes. A file without them is cut short. */
export const TRAILER = enc.encode('TSUN-END');
export const CONTAINER_VERSION = 1;
export const CHECK_BYTES = 16;

const OPEN_HEADER = 18;
const LOCKED_HEADER = 62;
/** PBKDF2-SHA-256's rounds: the slowest derivation both Node and a browser have built in. */
export const ROUNDS = 600_000;
/** The counter of the password's own check; no block reaches it. */
const CHECK_COUNTER = 0xffffffff;

/** What a file is read from: a FileHandle or a Blob, never a path. */
export type Source = {
	size: number;
	/** The bytes at `at`, fewer only at the end. */
	read(at: number, length: number): Promise<Uint8Array>;
};

/** A picked File, or any Blob. */
export const fromBlob = (blob: Blob): Source => ({
	size: blob.size,
	read: async (at, length) => new Uint8Array(await blob.slice(at, at + length).arrayBuffer())
});

type Handle = {
	read(
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number
	): Promise<{ bytesRead: number }>;
};

/** An open file of Node's (`fs/promises`' FileHandle), whose size the caller asked for. */
export const fromHandle = (handle: Handle, size: number): Source => ({
	size,
	async read(at, length) {
		const out = new Uint8Array(length);
		let got = 0;
		while (got < length) {
			const { bytesRead } = await handle.read(out, got, length - got, at + got);
			if (bytesRead === 0) break;
			got += bytesRead;
		}
		return out.subarray(0, got);
	}
});

type Bytes = Uint8Array<ArrayBuffer>;

function join(...parts: Uint8Array[]): Bytes {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

function u32(n: number): Bytes {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, n);
	return out;
}

const same = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, i) => byte === b[i]);

const sha256 = async (bytes: Bytes): Promise<Bytes> =>
	new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/**
 * The password as a key. NFC first: one keyboard sends é as one character and
 * another as two, and a password that only opens where it was typed is a lost
 * library.
 */
async function keyOf(password: string, salt: Bytes, rounds: number): Promise<CryptoKey> {
	const typed = await crypto.subtle.importKey(
		'raw',
		enc.encode(password.normalize('NFC')),
		'PBKDF2',
		false,
		['deriveKey']
	);
	return crypto.subtle.deriveKey(
		{ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds },
		typed,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
}

/** Checks one block after another, in order: the two ways a file is sealed. */
type Seal = {
	/** A block's bytes as the file holds them, its check after them. */
	close(data: Bytes, index: number, last: boolean): Promise<Bytes>;
	/** A block's bytes back, or null when the check fails. */
	open(block: Bytes, index: number, last: boolean): Promise<Uint8Array | null>;
};

/**
 * Without a password: each check is a digest of the one before it, the
 * block's number, whether it is the last, and its bytes. It finds damage; it
 * proves nothing about who made the file.
 */
async function openSeal(header: Bytes): Promise<Seal> {
	let before = await sha256(header);
	const digest = async (data: Uint8Array, index: number, last: boolean) => {
		before = await sha256(join(before, u32(index), Uint8Array.of(last ? 1 : 0), data));
		return before.subarray(0, CHECK_BYTES);
	};
	return {
		close: async (data, index, last) => join(data, await digest(data, index, last)),
		async open(block, index, last) {
			const data = block.subarray(0, block.length - CHECK_BYTES);
			const want = block.subarray(block.length - CHECK_BYTES);
			return same(await digest(data, index, last), want) ? data : null;
		}
	};
}

/** With one: AES-256-GCM, the block's number in the nonce, and the header, the number and "last" beside it. */
function lockedSeal(key: CryptoKey, prefix: Uint8Array, header: Bytes): Seal {
	const params = (index: number, last: boolean) => ({
		name: 'AES-GCM',
		iv: join(prefix, u32(index)),
		additionalData: join(header, u32(index), Uint8Array.of(last ? 1 : 0))
	});
	return {
		close: async (data, index, last) =>
			new Uint8Array(await crypto.subtle.encrypt(params(index, last), key, data)),
		async open(block, index, last) {
			try {
				return new Uint8Array(await crypto.subtle.decrypt(params(index, last), key, block));
			} catch {
				return null;
			}
		}
	};
}

const passwordCheck = (prefix: Uint8Array, fields: Bytes) => ({
	name: 'AES-GCM',
	iv: join(prefix, u32(CHECK_COUNTER)),
	additionalData: fields
});

export type Lock = { password: string; rounds?: number };

/** The whole file, a block at a time, from the bytes `inner` gives in any sizes. */
export async function* seal(
	inner: AsyncIterable<Uint8Array>,
	lock: Lock | null
): AsyncGenerator<Bytes> {
	let header: Bytes;
	let sealed: Seal;
	if (lock) {
		const salt = crypto.getRandomValues(new Uint8Array(16));
		const prefix = crypto.getRandomValues(new Uint8Array(8));
		const rounds = lock.rounds ?? ROUNDS;
		const fields = join(MAGIC, Uint8Array.of(CONTAINER_VERSION, 1), u32(rounds), salt, prefix);
		const key = await keyOf(lock.password, salt, rounds);
		const check = new Uint8Array(
			await crypto.subtle.encrypt(passwordCheck(prefix, fields), key, new Uint8Array(0))
		);
		const body = join(fields, check);
		header = join(body, (await sha256(body)).subarray(0, 8));
		sealed = lockedSeal(key, prefix, header);
	} else {
		const fields = join(MAGIC, Uint8Array.of(CONTAINER_VERSION, 0));
		header = join(fields, (await sha256(fields)).subarray(0, 8));
		sealed = await openSeal(header);
	}
	yield header;

	const block = new Uint8Array(BLOCK_BYTES);
	let held = 0;
	let index = 0;
	for await (const bytes of inner) {
		let at = 0;
		while (at < bytes.length) {
			// A full block is closed only once more comes, so the last is known to be.
			if (held === BLOCK_BYTES) {
				yield await sealed.close(block, index++, false);
				held = 0;
			}
			const take = Math.min(BLOCK_BYTES - held, bytes.length - at);
			block.set(bytes.subarray(at, at + take), held);
			held += take;
			at += take;
		}
	}
	yield join(await sealed.close(block.subarray(0, held), index, true), TRAILER);
}

export type Container = {
	locked: boolean;
	/** The file's inside, checked block by block. Asked again, it is read and checked again. */
	blocks(): AsyncGenerator<Uint8Array>;
};

/**
 * Reads the header and, for a locked file, tries the password. Refuses what is
 * no library file, one cut short, one from a newer container, one locked with
 * no password or a wrong one. The blocks are checked as they are read.
 */
export async function openContainer(
	source: Source,
	password: string | null = null,
	limits: Limits = LIMITS
): Promise<Container> {
	const { size } = source;
	const cut = () => new LibraryFileRefused({ reason: 'cut-short', got: size });
	const read = async (at: number, length: number): Promise<Bytes> => {
		const bytes = await source.read(at, length);
		// The file changed under us, or its size was never this.
		if (bytes.length !== length) throw cut();
		return bytes.byteOffset === 0 && bytes.buffer instanceof ArrayBuffer
			? (bytes as Bytes)
			: new Uint8Array(bytes);
	};

	const start = await read(0, Math.min(size, LOCKED_HEADER));
	const shown = Math.min(start.length, MAGIC.length);
	if (shown === 0 || !same(start.subarray(0, shown), MAGIC.subarray(0, shown)))
		throw new LibraryFileRefused({ reason: 'not-a-library-file' });
	if (start.length < MAGIC.length + 2) throw cut();
	const version = start[8];
	if (version > CONTAINER_VERSION)
		throw new LibraryFileRefused({ reason: 'newer', format: version, app: null });
	const locked = start[9] === 1;
	const length = locked ? LOCKED_HEADER : OPEN_HEADER;
	if (start.length < length) throw cut();
	const header = start.slice(0, length);
	const told = await sha256(header.slice(0, length - 8));
	if (version < 1 || start[9] > 1 || !same(told.subarray(0, 8), header.subarray(length - 8)))
		throw damaged('header');

	const end = size - TRAILER.length;
	const body = end - length;
	if (body < CHECK_BYTES || !same(await read(end, TRAILER.length), TRAILER)) throw cut();
	const whole = BLOCK_BYTES + CHECK_BYTES;
	const count = Math.ceil(body / whole);
	if (body - (count - 1) * whole < CHECK_BYTES) throw damaged('length');

	let sealFor: () => Promise<Seal>;
	if (locked) {
		const view = new DataView(header.buffer);
		const rounds = view.getUint32(10);
		const salt = header.slice(14, 30);
		const prefix = header.slice(30, 38);
		if (rounds < limits.roundsMin) throw damaged('rounds');
		if (rounds > limits.roundsMax)
			throw new LibraryFileRefused({
				reason: 'too-large',
				what: 'rounds',
				limit: limits.roundsMax
			});
		if (password === null) throw new LibraryFileRefused({ reason: 'locked', bytes: size });
		// No file is locked with an empty one (`seal`'s callers refuse it), and not
		// every browser derives a key from nothing.
		if (password === '') throw new LibraryFileRefused({ reason: 'wrong-password' });
		const key = await keyOf(password, salt, rounds);
		try {
			await crypto.subtle.decrypt(
				passwordCheck(prefix, header.slice(0, 38)),
				key,
				header.slice(38, 54)
			);
		} catch {
			// The header's own digest held, so it is the password.
			throw new LibraryFileRefused({ reason: 'wrong-password' });
		}
		sealFor = async () => lockedSeal(key, prefix, header);
	} else sealFor = () => openSeal(header);

	return {
		locked,
		async *blocks() {
			const sealed = await sealFor();
			for (let i = 0; i < count; i++) {
				const at = length + i * whole;
				const last = i === count - 1;
				const data = await sealed.open(await read(at, last ? end - at : whole), i, last);
				if (!data) throw damaged(`block ${i + 1} of ${count}`);
				yield data;
			}
		}
	};
}
