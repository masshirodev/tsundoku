/**
 * IBM Plex Sans as TTF beside the bundle's ffmpeg (doc/HIGHLIGHTS.md, "The MP4"):
 * a clip's burned-in line is drawn by libass, which finds its faces through
 * fontconfig, and fontconfig reads TTF and OTF but not the WOFF2 the app ships.
 *
 * The TTFs are made from @fontsource's WOFF (version 1), the same release of
 * Plex the app draws with: a WOFF is a TrueType file with each table
 * zlib-compressed, so it unpacks into one with nothing but node:zlib, and no
 * font is checked into the repository or fetched from elsewhere.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

/**
 * The faces shipped: the look's regular, and the bold and italics an ASS track
 * can ask for. The `latin` subset alone, which holds Latin-1 (English,
 * Portuguese, the Western European languages): @fontsource cuts Plex into
 * subsets that are each a font of the one family, and libass picks among a
 * family's files by weight and slant, not by which holds a character, so a
 * second subset of one weight could be chosen for a line it cannot draw. A
 * character outside it falls back to the machine's own fonts, as every
 * character did before.
 */
export const PLEX_FACES = ['400-normal', '400-italic', '700-normal', '700-italic'] as const;

/** The file names in `ffmpeg/fonts/`, in PLEX_FACES' order. */
export const plexFile = (face: (typeof PLEX_FACES)[number]) => `IBMPlexSans-latin-${face}.ttf`;

/**
 * A WOFF 1.0 file as the TrueType (or CFF) font it wraps (W3C WOFF 1.0, §3-5):
 * the header's flavor, a table directory with each table's checksum, and the
 * tables, each inflated where it was compressed, at 4-byte boundaries.
 */
export function woffToSfnt(woff: Uint8Array): Buffer {
	const w = Buffer.from(woff.buffer, woff.byteOffset, woff.byteLength);
	if (w.length < 44 || w.toString('latin1', 0, 4) !== 'wOFF')
		throw new Error('Not a WOFF 1.0 file');
	const flavor = w.readUInt32BE(4);
	const numTables = w.readUInt16BE(12);
	const tables = Array.from({ length: numTables }, (_, i) => {
		const at = 44 + i * 20;
		const tag = w.toString('latin1', at, at + 4);
		const offset = w.readUInt32BE(at + 4);
		const compLength = w.readUInt32BE(at + 8);
		const origLength = w.readUInt32BE(at + 12);
		const checksum = w.readUInt32BE(at + 16);
		const raw = w.subarray(offset, offset + compLength);
		const data = compLength < origLength ? inflateSync(raw) : Buffer.from(raw);
		if (data.length !== origLength) throw new Error(`Table ${tag} unpacks to the wrong size`);
		return { tag, checksum, data };
	}).sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

	const pow = 2 ** Math.floor(Math.log2(numTables));
	const head = Buffer.alloc(12 + numTables * 16);
	head.writeUInt32BE(flavor, 0);
	head.writeUInt16BE(numTables, 4);
	head.writeUInt16BE(pow * 16, 6);
	head.writeUInt16BE(Math.log2(pow), 8);
	head.writeUInt16BE(numTables * 16 - pow * 16, 10);
	const parts: Buffer[] = [head];
	let offset = head.length;
	tables.forEach((t, i) => {
		const at = 12 + i * 16;
		head.write(t.tag, at, 4, 'latin1');
		head.writeUInt32BE(t.checksum, at + 4);
		head.writeUInt32BE(offset, at + 8);
		head.writeUInt32BE(t.data.length, at + 12);
		const padded = Buffer.alloc((t.data.length + 3) & ~3);
		t.data.copy(padded);
		parts.push(padded);
		offset += padded.length;
	});
	const sfnt = Buffer.concat(parts);
	if (sfnt.length !== w.readUInt32BE(16)) throw new Error('The font unpacks to the wrong size');
	// head's checkSumAdjustment makes the whole file sum to 0xB1B0AFBA. @fontsource's
	// WOFF carries one summed over another layout (fontTools' own unpacking
	// disagrees with it as this does), so it is summed again, as fontTools does.
	const h = tables.find((t) => t.tag === 'head');
	if (h) {
		const at = 12 + tables.indexOf(h) * 16;
		const adjust = sfnt.readUInt32BE(at + 8) + 8;
		sfnt.writeUInt32BE(0, adjust);
		sfnt.writeUInt32BE((0xb1b0afba - sumOf(sfnt)) >>> 0, adjust);
	}
	return sfnt;
}

/** The TrueType checksum: the file's big-endian 32-bit words, summed modulo 2^32. */
function sumOf(b: Buffer): number {
	let s = 0;
	for (let i = 0; i < b.length; i += 4) s = (s + b.readUInt32BE(i)) >>> 0;
	return s;
}

/**
 * Writes Plex's TTFs and their licence (SIL OFL 1.1, which lets them ship
 * beside other software) into [dest], from @fontsource's package at [pkg].
 */
export function writePlexFonts(pkg: string, dest: string): void {
	mkdirSync(dest, { recursive: true });
	for (const face of PLEX_FACES)
		writeFileSync(
			join(dest, plexFile(face)),
			woffToSfnt(readFileSync(join(pkg, 'files', `ibm-plex-sans-latin-${face}.woff`)))
		);
	copyFileSync(join(pkg, 'LICENSE'), join(dest, 'LICENSE-IBM-Plex.txt'));
}
