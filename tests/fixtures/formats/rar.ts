import { crc32 } from 'node:zlib';

/**
 * RARs of stored members, written by hand: nothing free makes a RAR, so the
 * specs write their own of made-up bytes (README.md beside this file). A
 * member is `[name, data]`; `locked` marks every member as encrypted, as a
 * RAR with a password does, though its data stays plain (nothing reads that
 * far once a member says it is locked).
 */
export type Member = [name: string, data: Uint8Array];

/** A number as RAR 5 writes it: seven bits a byte, the lowest first. */
const vint = (n: number): number[] =>
	n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...vint(Math.floor(n / 128))];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

/** RAR 5 (`Rar!\x1a\x07\x01\x00`), its blocks as the format's technote lays them out. */
export function rar5(members: Member[], { locked = false } = {}): Buffer {
	const block = (type: number, body: number[], data?: Uint8Array, extra: number[] = []) => {
		const head = [
			...vint(type),
			...vint((extra.length ? 1 : 0) | (data ? 2 : 0)),
			...(extra.length ? vint(extra.length) : []),
			...(data ? vint(data.length) : []),
			...body,
			...extra
		];
		const sized = Buffer.from([...vint(head.length), ...head]);
		return Buffer.concat([Buffer.from(le32(crc32(sized))), sized, data ?? Buffer.alloc(0)]);
	};
	// The file encryption record: version 0, no flags, the key's rounds, a salt and an IV.
	const crypt = [
		...vint(1),
		...vint(0),
		...vint(0),
		15,
		...Array(16).fill(7),
		...Array(16).fill(9)
	];
	return Buffer.concat([
		Buffer.from('Rar!\x1a\x07\x01\x00', 'latin1'),
		block(1, vint(0)),
		...members.map(([name, data]) => {
			const n = Buffer.from(name);
			return block(
				2,
				[
					...vint(4),
					...vint(data.length),
					...vint(0o100644),
					...le32(crc32(data)),
					...vint(0),
					...vint(1),
					...vint(n.length),
					...n
				],
				data,
				locked ? [...vint(crypt.length), ...crypt] : []
			);
		}),
		block(5, vint(0))
	]);
}

/** RAR 4 (`Rar!\x1a\x07\x00`, RAR 2.9 to 4.x): fixed headers, each with the low half of its CRC-32. */
export function rar4(members: Member[], { locked = false } = {}): Buffer {
	const head = (type: number, flags: number, rest: number[]) => {
		const sized = [type, ...le16(flags), ...le16(7 + rest.length), ...rest];
		return Buffer.from([...le16(crc32(Buffer.from(sized)) & 0xffff), ...sized]);
	};
	// 2026-01-01 00:00 as DOS writes a date and time.
	const dosTime = ((2026 - 1980) << 25) | (1 << 21) | (1 << 16);
	return Buffer.concat([
		Buffer.from('Rar!\x1a\x07\x00', 'latin1'),
		head(0x73, 0, [0, 0, 0, 0, 0, 0]),
		...members.flatMap(([name, data]) => {
			const n = Buffer.from(name);
			// A long block (its data follows), named in UTF-8 when it isn't ASCII, and locked if asked.
			const flags = 0x8000 | (n.length !== name.length ? 0x0200 : 0) | (locked ? 0x0004 : 0);
			return [
				head(0x74, flags, [
					...le32(data.length),
					...le32(data.length),
					3,
					...le32(crc32(data)),
					...le32(dosTime),
					29,
					0x30,
					...le16(n.length),
					...le32(0o100644),
					...n
				]),
				Buffer.from(data)
			];
		}),
		head(0x7b, 0x4000, [])
	]);
}
