/**
 * What a file that came from outside is, and its size in pixels, read from its
 * first bytes (doc/COVERS.md, "What comes in"). Pure, and the one reader for
 * the three editions: a tab's `createImageBitmap` decodes whole with no limit to
 * set, and `sharp` reads SVG, PDF and camera raw besides, so this is asked
 * before either sees the bytes. Never the name, never the `content-type`.
 *
 * The size is the stored one: a photo to be turned by its EXIF has its sides
 * the other way round, and as many pixels.
 */

export type PictureType = 'png' | 'jpeg' | 'webp' | 'avif' | 'gif';
export type PictureHead = { type: PictureType; width: number; height: number };

/** The most bytes a picture is read to, counted as they come. */
export const PICTURE_BYTES = 20 * 1024 * 1024;
/** The most pixels one is decoded at: 8,000 × 8,000, past any scan of a cover. */
export const PICTURE_PIXELS = 64_000_000;

const text = (b: Uint8Array, at: number, n: number) =>
	String.fromCharCode(...b.subarray(at, at + n));
const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | (b[at + 2] << 16);
const u32 = (b: Uint8Array, at: number) => u16(b, at) * 65_536 + u16(b, at + 2);

const sized = (type: PictureType, width: number, height: number): PictureHead | null =>
	width > 0 && height > 0 ? { type, width, height } : null;

function png(b: Uint8Array): PictureHead | null {
	if (b.length < 24 || text(b, 12, 4) !== 'IHDR') return null;
	return sized('png', u32(b, 16), u32(b, 20));
}

function gif(b: Uint8Array): PictureHead | null {
	return b.length < 10 ? null : sized('gif', u16le(b, 6), u16le(b, 8));
}

/** Segment by segment to the frame's own: an embedded thumbnail has one too, inside its segment. */
function jpeg(b: Uint8Array): PictureHead | null {
	let at = 2;
	while (at + 9 <= b.length) {
		if (b[at] !== 0xff) return null;
		const marker = b[at + 1];
		if (marker === 0xff) {
			at++;
			continue;
		}
		// Alone, with no length: a restart, or TEM.
		if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
			at += 2;
			continue;
		}
		// The scan, or the end, with no frame before it.
		if (marker === 0xda || marker === 0xd9) return null;
		// SOF0 to SOF15, less DHT, JPG and DAC, which share the range.
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
			return sized('jpeg', u16(b, at + 7), u16(b, at + 5));
		const length = u16(b, at + 2);
		if (length < 2) return null;
		at += 2 + length;
	}
	return null;
}

function webp(b: Uint8Array): PictureHead | null {
	if (b.length < 30) return null;
	const chunk = text(b, 12, 4);
	if (chunk === 'VP8X') return sized('webp', u24le(b, 24) + 1, u24le(b, 27) + 1);
	if (chunk === 'VP8L') {
		if (b[20] !== 0x2f) return null;
		const bits = u16le(b, 21) | (u16le(b, 23) << 16);
		return sized('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
	}
	if (chunk !== 'VP8 ' || text(b, 23, 3) !== '\x9d\x01\x2a') return null;
	return sized('webp', u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
}

/** The boxes of an AVIF from [at] to [end]; none where one doesn't fit, which ends the walk. */
function* boxes(b: Uint8Array, at: number, end: number) {
	while (at + 8 <= end) {
		const size = u32(b, at);
		const stop = size === 0 ? end : at + size;
		if ((size !== 0 && size < 8) || stop > end) return;
		yield { name: text(b, at + 4, 4), from: at + 8, to: stop };
		at = stop;
	}
}

/** The largest of the sizes its items have: the whole picture's, above its tiles' and its thumbnail's. */
function avif(b: Uint8Array): PictureHead | null {
	let best: PictureHead | null = null;
	const inside = (from: number, to: number) => {
		for (const box of boxes(b, from, to)) {
			// `meta` is a full box: a version and flags come before what it holds.
			if (box.name === 'meta') inside(box.from + 4, box.to);
			else if (box.name === 'iprp' || box.name === 'ipco') inside(box.from, box.to);
			else if (box.name === 'ispe' && box.to - box.from >= 12) {
				const one = sized('avif', u32(b, box.from + 4), u32(b, box.from + 8));
				if (one && (!best || one.width * one.height > best.width * best.height)) best = one;
			}
		}
	};
	inside(0, b.length);
	return best;
}

function isAvif(b: Uint8Array): boolean {
	if (b.length < 16 || text(b, 4, 4) !== 'ftyp') return false;
	const end = Math.min(b.length, u32(b, 0));
	for (let at = 8; at + 4 <= end; at += 4)
		if (at !== 12 && ['avif', 'avis'].includes(text(b, at, 4))) return true;
	return false;
}

/** The picture these bytes are, or null: not one of the five, or one whose head can't be read. */
export function pictureHead(b: Uint8Array): PictureHead | null {
	if (b.length < 10) return null;
	if (text(b, 0, 8) === '\x89PNG\r\n\x1a\n') return png(b);
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
	if (text(b, 0, 6) === 'GIF87a' || text(b, 0, 6) === 'GIF89a') return gif(b);
	if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return webp(b);
	return isAvif(b) ? avif(b) : null;
}

/** Whether these bytes are a web page: an address copied from the bar is the page the picture is on. */
export function isWebPage(b: Uint8Array): boolean {
	const start = new TextDecoder()
		.decode(b.subarray(0, 2048))
		.replace(/^\uFEFF/, '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.trimStart();
	return /^<(?:!doctype\s+html|html|head|body|title|meta)\b/i.test(start);
}

/** Why bytes are not taken as a cover, or their head. */
export function pictureOr(b: Uint8Array): PictureHead | 'page' | 'not' | 'pixels' {
	const head = pictureHead(b);
	if (!head) return isWebPage(b) ? 'page' : 'not';
	return head.width * head.height > PICTURE_PIXELS ? 'pixels' : head;
}

const lastly = (b: Uint8Array, what: number[], from = 0): boolean => {
	for (let at = b.length - what.length; at >= from; at--)
		if (what.every((v, i) => b[at + i] === v)) return true;
	return false;
};

/**
 * Whether a picture ends before it should. `sharp` refuses one; a browser draws
 * what came and leaves the rest grey, so it is told here for both. A GIF isn't
 * asked: only its first frame is kept, and many end with no trailer.
 */
export function cutShort(b: Uint8Array, type: PictureType): boolean {
	if (type === 'png') return !lastly(b, [0x49, 0x45, 0x4e, 0x44]);
	if (type === 'jpeg') return !lastly(b, [0xff, 0xd9], 2);
	if (type === 'webp') return u16le(b, 4) + u16le(b, 6) * 65_536 + 8 > b.length;
	if (type !== 'avif') return false;
	let end = 0;
	for (const box of boxes(b, 0, b.length)) end = box.to;
	return end !== b.length;
}
