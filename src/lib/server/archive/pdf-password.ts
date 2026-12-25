import { createCipheriv, createHash } from 'node:crypto';

/**
 * Whether an encrypted PDF opens with no password, as every viewer opens it
 * without asking: its user password is empty and only an owner password is
 * set (doc/IMPORT-FORMATS.md, "A PDF"). A computer's alone: it can't read an
 * encrypted file's streams, but it can tell the two kinds apart, so that one
 * with a real password is called locked and the other is not. A tab and THIS
 * PHONE ask pdf.js instead, which opens the one and refuses the other.
 *
 * The standard security handler's own check of a user password (ISO 32000-2,
 * 7.6.4.4: algorithms 2, 4 and 5 for revisions 2 to 4, 2.A and 2.B for 5 and
 * 6), given the empty password. `null`: a handler or revision this doesn't
 * know, or an `/Encrypt` it can't read.
 */
export type EncryptFacts = {
	filter: string | null;
	v: number | null;
	r: number | null;
	/** The key's length in bits, `/Length`; 40 when absent. */
	length: number | null;
	o: Uint8Array | null;
	u: Uint8Array | null;
	p: number | null;
	encryptMetadata: boolean;
	/** The trailer's `/ID`, its first string. */
	id: Uint8Array | null;
};

/** What a password shorter than 32 bytes is padded with (7.6.4.3.2, algorithm 2). */
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

const md5 = (...parts: Uint8Array[]) => {
	const h = createHash('md5');
	for (const p of parts) h.update(p);
	return h.digest();
};

/** RC4, which revisions 2 to 4 hide the check with; OpenSSL 3 has it only in its legacy provider. */
function rc4(key: Uint8Array, data: Uint8Array): Buffer {
	const s = new Uint8Array(256);
	for (let i = 0; i < 256; i++) s[i] = i;
	for (let i = 0, j = 0; i < 256; i++) {
		j = (j + s[i] + key[i % key.length]) & 255;
		[s[i], s[j]] = [s[j], s[i]];
	}
	const out = Buffer.alloc(data.length);
	for (let n = 0, i = 0, j = 0; n < data.length; n++) {
		i = (i + 1) & 255;
		j = (j + s[i]) & 255;
		[s[i], s[j]] = [s[j], s[i]];
		out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
	}
	return out;
}

/** Revisions 2 to 4: the file key from the empty password (algorithm 2), then its check (4 or 5). */
function opensRc4(f: EncryptFacts & { r: number; o: Uint8Array; u: Uint8Array; p: number }) {
	if (!f.id) return null;
	const bytes = f.r === 2 ? 5 : (f.length ?? 40) / 8;
	if (!Number.isInteger(bytes) || bytes < 5 || bytes > 16) return null;
	const p = Buffer.alloc(4);
	p.writeInt32LE(f.p | 0);
	const parts = [PAD, f.o.subarray(0, 32), p, f.id];
	if (f.r >= 4 && !f.encryptMetadata) parts.push(Buffer.from([255, 255, 255, 255]));
	let hash = md5(...parts);
	if (f.r >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, bytes));
	const key = hash.subarray(0, bytes);
	if (f.r === 2) return rc4(key, PAD).equals(Buffer.from(f.u.subarray(0, 32)));
	let x = rc4(key, md5(PAD, f.id));
	for (let i = 1; i <= 19; i++)
		x = rc4(
			key.map((b) => b ^ i),
			x
		);
	return x.equals(Buffer.from(f.u.subarray(0, 16)));
}

/** Revision 6's hash (algorithm 2.B) of the empty password with `salt`, for a user password. */
function hash6(salt: Uint8Array): Buffer {
	let k: Buffer = createHash('sha256').update(salt).digest();
	for (let round = 0; ; round++) {
		const k1 = Buffer.concat(Array<Buffer>(64).fill(k));
		const aes = createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32));
		aes.setAutoPadding(false);
		const e = Buffer.concat([aes.update(k1), aes.final()]);
		let sum = 0;
		for (let i = 0; i < 16; i++) sum += e[i];
		k = createHash(['sha256', 'sha384', 'sha512'][sum % 3])
			.update(e)
			.digest();
		if (round >= 63 && e[e.length - 1] <= round + 1 - 32) return k.subarray(0, 32);
	}
}

export function opensWithoutPassword(f: EncryptFacts): boolean | null {
	if (f.filter !== 'Standard' || f.r === null || !f.u || !f.o || f.p === null) return null;
	const { r, o, u, p } = f;
	if (r >= 2 && r <= 4) {
		if (u.length < 32 || o.length < 32) return null;
		return opensRc4({ ...f, r, o, u, p });
	}
	if (r === 5 || r === 6) {
		if (u.length < 48) return null;
		// The user validation salt follows the 32-byte hash.
		const salt = u.subarray(32, 40);
		const got = r === 5 ? createHash('sha256').update(salt).digest() : hash6(salt);
		return got.equals(Buffer.from(u.subarray(0, 32)));
	}
	return null;
}
