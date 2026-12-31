// sharp, the native image library, for the web edition's server worker
// (doc/WEB-EDITION.md, "The stand-ins"). A tab cannot load native code, but a
// worker has createImageBitmap and OffscreenCanvas, which do what tsundoku
// asks of sharp here. These chains:
//
//   sharp(input, opts).rotate().resize({...}).webp({ quality }).toBuffer()
//     a browse cover, a page thumbnail, an episode still, an icon
//   the same with `.extract({ left, top, width, height })` before the resize,
//   of the upright picture whose size `metadata()` gave
//     a cover cut to its tile (src/lib/server/covers.ts, `thumbnail`)
//   sharp(input, opts).grayscale().resize(w, h, { fit: 'fill' }).raw().toBuffer()
//     the grey pixels a page's hash is made of (src/lib/server/dupes.ts)
//   sharp(input).stats()
//     each channel's mean and deviation (src/lib/server/anime/pictures.ts)
//   each page's sharp(input).rotate().metadata() first; for one page within
//   WebP's limit then .png().toBuffer({ resolveWithObject: true }) and
//   sharp(png).webp({ quality }), past it
//   .resize({ width, height, fit: 'fill' }).webp({ quality }); for a spread,
//   where it fits .png() and sharp(png).resize({ height }) of the shorter
//   page, or where not .resize({ width, height, fit: 'fill' }).png(), each
//   with .toBuffer({ resolveWithObject: true }), then
//   sharp({ create }).composite([{ input, left, top }]).png().toBuffer(), and
//   .resize({ width, height, fit: 'inside' }).webp({ quality }) after it
//     a page's copy, one page or a spread (src/lib/server/highlights/pages.ts)
//   sharp(input).trim({ threshold }).toBuffer({ resolveWithObject: true })
//     a page's plain border (src/lib/server/pages/crops.ts), by `trimBox`
//
// `resolveWithObject` answers `{ data, info }` with the size drawn and the
// format the browser really encoded (a canvas hands back PNG for a WebP past
// 16383 px), and a trim's offsets with sharp's signs. Every other call (jpeg,
// files) says it is not in the web edition yet. The settings sharp takes
// while modules load (cache, concurrency) are accepted and ignored.
//
// The browser draws a thumbnail, whose exact pixels nobody compares. It does
// not shrink the grey pixels: browsers smooth a page drawn at 9 x 8 each in
// its own way, and a hash made here has to match one sharp made. So those are
// read at full size and shrunk by `greyPixels`, the way sharp does it.
//
// rotate() is sharp's "upright by the EXIF orientation", which
// createImageBitmap does by itself. Without it sharp leaves the picture as it
// is stored, and no option makes a browser do that: `imageOrientation: 'none'`
// turns it all the same (Chromium 153 and Firefox 155), so `asStored` takes
// the orientation out of the bytes first.
// The encoder is the browser's: WebP in Chromium and Firefox; a browser
// without a WebP encoder hands back PNG, which still shows.

const notYet = (/** @type {string} */ call) => () => {
	throw new Error(`sharp.${call} (image processing) is not in the web edition yet`);
};

/**
 * @typedef {{ width?: number, height?: number, fit?: string, position?: string,
 *   withoutEnlargement?: boolean }} Resize
 * @typedef {{ left: number, top: number, width: number, height: number }} Box
 * @typedef {{ sx: number, sy: number, sw: number, sh: number, dw: number, dh: number }} Plan
 */

/**
 * Where to cut the source and how big to draw it, as sharp's resize would:
 * one side given keeps the aspect; both with `fit: 'cover'` (sharp's
 * default) fill the box and cut the overflow, from the top for `position:
 * 'top'` and from the centre otherwise; `withoutEnlargement` never grows it.
 * `box` is what `extract` took first: the rest is of that piece alone.
 * @param {number} w0 @param {number} h0 @param {Resize | undefined} r @param {Box} [box]
 * @returns {Plan}
 */
export function plan(w0, h0, r, box) {
	if (box) {
		// As sharp refuses one: a piece past the picture would be drawn as nothing.
		const { left, top, width, height } = box;
		const whole = [left, top, width, height].every((n) => Number.isInteger(n) && n >= 0);
		if (!whole || width < 1 || height < 1 || left + width > w0 || top + height > h0)
			throw new Error('extract_area: bad extract area');
		const p = plan(width, height, r);
		return { ...p, sx: p.sx + left, sy: p.sy + top };
	}
	const whole = { sx: 0, sy: 0, sw: w0, sh: h0 };
	if (!r || (!r.width && !r.height)) return { ...whole, dw: w0, dh: h0 };
	if (r.width && r.height) {
		if (r.fit === 'fill') return { ...whole, dw: r.width, dh: r.height };
		if (r.fit === 'inside') {
			// The whole picture, as large as fits the box, its aspect kept.
			const k = Math.min(r.width / w0, r.height / h0);
			if (r.withoutEnlargement && k >= 1) return { ...whole, dw: w0, dh: h0 };
			return {
				...whole,
				dw: Math.max(1, Math.round(w0 * k)),
				dh: Math.max(1, Math.round(h0 * k))
			};
		}
		if (r.fit && r.fit !== 'cover')
			throw new Error(`sharp resize fit "${r.fit}" is not in the web edition yet`);
		let dw = r.width;
		let dh = r.height;
		if (r.withoutEnlargement && (dw > w0 || dh > h0)) {
			const k = Math.min(w0 / dw, h0 / dh);
			dw = Math.round(dw * k);
			dh = Math.round(dh * k);
		}
		// The largest piece of the source with the box's aspect.
		const k = Math.min(w0 / dw, h0 / dh);
		const sw = Math.min(w0, Math.round(dw * k));
		const sh = Math.min(h0, Math.round(dh * k));
		const sx = Math.round((w0 - sw) / 2);
		const sy = r.position === 'top' ? 0 : Math.round((h0 - sh) / 2);
		return { sx, sy, sw, sh, dw, dh };
	}
	let dw = r.width ?? Math.round((w0 * /** @type {number} */ (r.height)) / h0);
	let dh = r.height ?? Math.round((h0 * /** @type {number} */ (r.width)) / w0);
	if (r.withoutEnlargement && (dw > w0 || dh > h0)) {
		dw = w0;
		dh = h0;
	}
	return { ...whole, dw: Math.max(1, dw), dh: Math.max(1, dh) };
}

/**
 * What `resize` was called with: sharp takes `(options)` or
 * `(width, height, options)`, a side given as null or undefined left open.
 * @param {number | Resize | null} [width] @param {number | null} [height] @param {Resize} [options]
 * @returns {Resize | undefined}
 */
export function resizeOf(width, height, options) {
	if (typeof width === 'object' && width !== null) return width;
	return { width: width ?? undefined, height: height ?? undefined, ...options };
}

// ---- grey pixels, as sharp makes them -------------------------------------

/** Each channel's share of the light, per 8-bit value: sRGB decoded, times its weight. */
const light = (/** @type {number} */ weight) =>
	Float64Array.from({ length: 256 }, (_, i) => {
		const v = i / 255;
		return weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	});
/** @type {{ r: Float64Array, g: Float64Array, b: Float64Array, grey: Uint8Array } | undefined} */
let tables;
/** Made on the first picture, not while the module loads: the second is 64 KB. */
const greyTables = () =>
	(tables ??= {
		r: light(0.2126),
		g: light(0.7152),
		b: light(0.0722),
		grey: Uint8Array.from({ length: 65_536 }, (_, i) => {
			const y = i / 65_535;
			return Math.round(255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055));
		})
	});

const sinc = (/** @type {number} */ x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
const lanczos3 = (/** @type {number} */ x) => (Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0);

/**
 * One direction of the shrink: [from] samples to [to], each output the
 * Lanczos-weighted sum of those around it, [factor] inputs an output.
 * @param {Float64Array} src @param {number} lines how many rows (or columns) to do
 * @param {number} from @param {number} to @param {number} factor
 * @param {number} step from one sample to the next @param {number} stride from one line to the next
 */
function reduce(src, lines, from, to, factor, step, stride) {
	const out = new Float64Array(lines * to);
	const spread = Math.max(1, factor);
	for (let x = 0; x < to; x++) {
		const centre = (x + 0.5) * factor - 0.5;
		const first = Math.ceil(centre - 3 * spread);
		const weights = [];
		let sum = 0;
		for (let i = first; i <= centre + 3 * spread; i++) {
			const k = lanczos3((i - centre) / spread);
			weights.push(k);
			sum += k;
		}
		for (let line = 0; line < lines; line++) {
			let v = 0;
			for (let i = 0; i < weights.length; i++) {
				const at = Math.min(from - 1, Math.max(0, first + i));
				v += weights[i] * src[line * stride + at * step];
			}
			out[line * to + x] = v / sum;
		}
	}
	return out;
}

/**
 * RGBA pixels as sharp's `.grayscale().resize(dw, dh, { fit: 'fill' }).raw()`
 * gives them: one grey byte a pixel, transparency dropped. Grey is the
 * luminance of the light, not the usual weighting of the stored values (pure
 * red is 127, not 76), and the shrink is libvips': a plain average down to
 * about twice the size asked for, then Lanczos. Held to sharp's own answers in
 * `tests/web-edition.spec.ts`.
 * @param {Uint8ClampedArray | Uint8Array} px @param {number} w @param {number} h
 * @param {number} dw @param {number} dh
 * @returns {Uint8Array}
 */
export function greyPixels(px, w, h, dw, dh) {
	const { r, g, b, grey } = greyTables();
	const bw = Math.max(1, Math.floor(w / dw / 2));
	const bh = Math.max(1, Math.floor(h / dh / 2));
	const mw = Math.ceil(w / bw);
	const mh = Math.ceil(h / bh);
	// Weighted by how opaque each pixel is, as sharp's is.
	const value = new Float64Array(mw * mh);
	const opacity = new Float64Array(mw * mh);
	for (let y = 0; y < mh * bh; y++) {
		const row = Math.min(h - 1, y) * w;
		const into = Math.floor(y / bh) * mw;
		for (let x = 0; x < mw * bw; x++) {
			const i = (row + Math.min(w - 1, x)) * 4;
			const a = px[i + 3];
			const at = into + Math.floor(x / bw);
			value[at] += a * grey[Math.round((r[px[i]] + g[px[i + 1]] + b[px[i + 2]]) * 65_535)];
			opacity[at] += a;
		}
	}
	const shrink = (/** @type {Float64Array} */ plane) => {
		// Rows first: mh lines of dw; then each of those columns, dw lines of dh.
		const rows = reduce(plane, mh, mw, dw, w / bw / dw, 1, mw);
		return reduce(rows, dw, mh, dh, h / bh / dh, dw, 1);
	};
	const v = shrink(value);
	const o = shrink(opacity);
	// Where nothing shows (opacity rounds to 0), sharp answers black.
	const out = new Uint8Array(dw * dh);
	for (let y = 0; y < dh; y++)
		for (let x = 0; x < dw; x++) {
			const i = x * dh + y;
			out[y * dw + x] = o[i] >= 0.5 ? Math.min(255, Math.max(0, Math.round(v[i] / o[i]))) : 0;
		}
	return out;
}

/**
 * Each channel's mean and deviation over RGBA pixels, as sharp's `stats()`
 * counts them: red, green and blue, and the transparency only where there is
 * some (a browser gives every picture four channels, so a grey or an opaque
 * file cannot be told from a coloured one).
 * @param {Uint8ClampedArray | Uint8Array} px
 * @returns {{ channels: { mean: number, stdev: number }[] }}
 */
export function pixelStats(px) {
	const n = px.length / 4;
	const channels = [0, 1, 2, 3].map((c) => {
		let sum = 0;
		let squares = 0;
		for (let i = c; i < px.length; i += 4) {
			sum += px[i];
			squares += px[i] * px[i];
		}
		const mean = sum / n;
		return { mean, stdev: n > 1 ? Math.sqrt(Math.max(0, squares - sum * mean) / (n - 1)) : 0 };
	});
	const { mean, stdev } = channels[3];
	return { channels: mean === 255 && stdev === 0 ? channels.slice(0, 3) : channels };
}

// ---- a plain border, as sharp finds it --------------------------------------

/**
 * The box `trim` keeps of a picture, as sharp 0.34 (libvips' find_trim)
 * finds it: the background is the top-left pixel; each channel is first
 * smoothed by a 3 x 3 median, the edges copied outward, so a speck or a line
 * one pixel thin is not content; a pixel is content where any channel differs
 * from the background by more than `threshold`. A picture that is all
 * background is kept whole, as sharp keeps it. Transparency is not weighed.
 * @param {Uint8ClampedArray | Uint8Array} data RGBA
 * @param {number} width @param {number} height @param {number} threshold
 * @returns {Box}
 */
export function trimBox(data, width, height, threshold) {
	const bg = [data[0], data[1], data[2]];
	let left = width;
	let top = height;
	let right = -1;
	let bottom = -1;
	const at = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ c) =>
		data[
			(Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4 + c
		];
	const window = new Array(9);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let content = false;
			for (let c = 0; c < 3 && !content; c++) {
				let n = 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) window[n++] = at(x + dx, y + dy, c);
				window.sort((a, b) => a - b);
				content = Math.abs(window[4] - bg[c]) > threshold;
			}
			if (!content) continue;
			if (x < left) left = x;
			if (x > right) right = x;
			if (y < top) top = y;
			if (y > bottom) bottom = y;
		}
	if (right < 0) return { left: 0, top: 0, width, height };
	return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

// ---- the chains -------------------------------------------------------------

/**
 * @typedef {Uint8Array | ArrayBuffer} Input
 */

/** Whether [bytes] hold [text] at [at]. @param {Uint8Array} bytes @param {number} at @param {string} text */
const holds = (bytes, at, text) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

/**
 * [bytes] without the part that says which way up the picture goes: a JPEG's
 * Exif segments, a PNG's eXIf chunk, the two a browser turns by. Anything else,
 * and a file that does not read as either, is left as it is.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} one piece, never a Blob's several parts: Firefox tells a
 *   picture's type from the first part alone, and two bytes are not enough
 */
export function asStored(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	/** @type {Uint8Array[]} */
	const kept = [];
	let from = 0;
	const drop = (/** @type {number} */ start, /** @type {number} */ end) => {
		kept.push(bytes.subarray(from, start));
		from = end;
	};
	if (bytes[0] === 0xff && bytes[1] === 0xd8) {
		// Segments, each a marker and its length, up to the first scan (0xda).
		let at = 2;
		while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
			if (bytes[at + 1] === 0xff) {
				at++; // padding before a marker
				continue;
			}
			const end = at + 2 + view.getUint16(at + 2);
			if (bytes[at + 1] === 0xe1 && holds(bytes, at + 4, 'Exif\0')) drop(at, end);
			at = end;
		}
	} else if (bytes[0] === 0x89 && holds(bytes, 1, 'PNG')) {
		// Chunks: a length, a name, that many bytes and a checksum.
		let at = 8;
		while (at + 8 <= bytes.length) {
			const end = at + 12 + view.getUint32(at);
			if (holds(bytes, at + 4, 'eXIf')) drop(at, end);
			at = end;
		}
	}
	if (kept.length === 0) return bytes;
	kept.push(bytes.subarray(from));
	const out = new Uint8Array(kept.reduce((n, piece) => n + piece.length, 0));
	let at = 0;
	for (const piece of kept) {
		out.set(piece, at);
		at += piece.length;
	}
	return out;
}

/** @param {Input} input @param {boolean} upright whether to turn it by its EXIF orientation */
const decode = (input, upright) => {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	return createImageBitmap(new Blob([/** @type {BlobPart} */ (upright ? bytes : asStored(bytes))]));
};

/**
 * Every pixel of [input], RGBA.
 * @param {Input} input @param {boolean} upright
 */
async function pixels(input, upright) {
	const bitmap = await decode(input, upright);
	try {
		const { width, height } = bitmap;
		const canvas = new OffscreenCanvas(width, height);
		const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
			canvas.getContext('2d', { willReadFrequently: true })
		);
		ctx.drawImage(bitmap, 0, 0);
		return { width, height, data: ctx.getImageData(0, 0, width, height).data };
	} finally {
		bitmap.close();
	}
}

/**
 * A picture made, not read: sharp's `{ create }` input, one colour all over.
 * @typedef {{ create: { width: number, height: number, channels?: number,
 *   background: { r: number, g: number, b: number, alpha?: number } } }} Created
 * @typedef {{ input: Input, left?: number, top?: number }} Layer
 * @typedef {{ format: string, width: number, height: number, channels: number,
 *   size: number, trimOffsetLeft?: number, trimOffsetTop?: number }} Info
 */

/** @param {Input | Created} input */
const isCreated = (input) =>
	!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer) && 'create' in input;

/** @param {Input | Created} source */
function pipeline(source) {
	const made = isCreated(source) ? /** @type {Created} */ (source).create : null;
	const input = /** @type {Input} */ (made ? new Uint8Array() : source);
	/** @type {Resize | undefined} */
	let size;
	/** @type {Box | undefined} */
	let box;
	/** What `metadata()` decoded, for the `toBuffer()` after it: a page is decoded once. @type {ImageBitmap | null} */
	let held = null;
	const bitmapOf = async () => {
		const bitmap = held ?? (await decode(input, upright));
		held = null;
		return bitmap;
	};
	let quality = 0.8;
	let upright = false;
	let grey = false;
	let raw = false;
	/** What the browser is asked to encode. */
	let format = 'webp';
	/** @type {Layer[]} */
	let layers = [];
	/** @type {number | null} */
	let trimAt = null;
	/** The picture to start from, as a canvas: made, or read. */
	const start = async () => {
		if (made) {
			const canvas = new OffscreenCanvas(made.width, made.height);
			const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
			const { r, g, b, alpha = 1 } = made.background;
			ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
			ctx.fillRect(0, 0, made.width, made.height);
			return canvas;
		}
		return null;
	};
	/**
	 * What the chain made: its bytes, or with `resolveWithObject` its bytes
	 * and `info`, as sharp answers.
	 * @overload
	 * @param {{ resolveWithObject: true }} o
	 * @returns {Promise<{ data: Buffer, info: Info }>}
	 */
	/**
	 * @overload
	 * @param {{ resolveWithObject?: false }} [o]
	 * @returns {Promise<Buffer>}
	 */
	/**
	 * @param {{ resolveWithObject?: boolean }} [o]
	 * @returns {Promise<Buffer | { data: Buffer, info: Info }>}
	 */
	async function toBuffer(o) {
		if (grey || raw) {
			// The one chain of either: both, stretched to a size.
			if (!grey || !raw || !size?.width || !size.height || size.fit !== 'fill')
				return notYet('grayscale and raw, but for a filled size,')();
			const { width, height, data } = await pixels(input, upright);
			return Buffer.from(greyPixels(data, width, height, size.width, size.height));
		}
		const from = (await start()) ?? (await bitmapOf());
		/** @type {OffscreenCanvas} */
		let canvas;
		try {
			const p = plan(from.width, from.height, size, box);
			canvas = new OffscreenCanvas(p.dw, p.dh);
			const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
			ctx.imageSmoothingQuality = 'high';
			ctx.drawImage(from, p.sx, p.sy, p.sw, p.sh, 0, 0, p.dw, p.dh);
			for (const layer of layers) {
				const bitmap = await decode(layer.input, false);
				try {
					ctx.drawImage(bitmap, layer.left ?? 0, layer.top ?? 0);
				} finally {
					bitmap.close();
				}
			}
		} finally {
			if ('close' in from) from.close();
		}
		/** @type {Box | null} */
		let cut = null;
		if (trimAt !== null) {
			const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
				canvas.getContext('2d', { willReadFrequently: true })
			);
			const { width, height } = canvas;
			cut = trimBox(ctx.getImageData(0, 0, width, height).data, width, height, trimAt);
			const kept = new OffscreenCanvas(cut.width, cut.height);
			/** @type {OffscreenCanvasRenderingContext2D} */ (kept.getContext('2d')).drawImage(
				canvas,
				cut.left,
				cut.top,
				cut.width,
				cut.height,
				0,
				0,
				cut.width,
				cut.height
			);
			canvas = kept;
		}
		const blob = await canvas.convertToBlob(
			format === 'png' ? { type: 'image/png' } : { type: 'image/webp', quality }
		);
		const data = Buffer.from(await blob.arrayBuffer());
		if (!o?.resolveWithObject) return data;
		return {
			data,
			info: {
				// What was really encoded, not what was asked.
				format: blob.type.replace(/^image\//, ''),
				width: canvas.width,
				height: canvas.height,
				channels: 4,
				size: data.length,
				...(cut && { trimOffsetLeft: -cut.left, trimOffsetTop: -cut.top })
			}
		};
	}
	const self = {
		rotate: () => {
			upright = true;
			return self;
		},
		grayscale: () => {
			grey = true;
			return self;
		},
		greyscale: () => self.grayscale(),
		raw: () => {
			raw = true;
			return self;
		},
		/** @param {Parameters<typeof resizeOf>} how */
		resize: (...how) => {
			size = resizeOf(...how);
			return self;
		},
		/** A piece of the picture, taken before it is resized. @param {Box} area */
		extract: (area) => {
			box = area;
			return self;
		},
		/**
		 * Its size, upright where `rotate()` was asked: a browser has no other. The
		 * stored one, which sharp gives beside it, is not told apart here.
		 */
		async metadata() {
			held ??= await decode(input, upright);
			const { width, height } = held;
			return { width, height, autoOrient: { width, height } };
		},
		/** @param {{ quality?: number }} [o] */
		webp: (o) => {
			quality = (o?.quality ?? 80) / 100;
			format = 'webp';
			return self;
		},
		png: () => {
			format = 'png';
			return self;
		},
		/** Pictures drawn over this one, after its resize, as sharp does. @param {Layer[]} list */
		composite: (list) => {
			layers = list;
			return self;
		},
		/** Its plain border cut away (`trimBox`). @param {{ threshold?: number }} [o] */
		trim: (o) => {
			trimAt = o?.threshold ?? 10;
			return self;
		},
		async stats() {
			return pixelStats((await pixels(input, upright)).data);
		},
		toBuffer,
		jpeg: notYet('jpeg'),
		toFile: notYet('toFile')
	};
	return self;
}

const sharp = Object.assign(
	/** @param {Input | Created} input */
	(input) => pipeline(input),
	{
		cache: () => ({}),
		concurrency: () => 1,
		simd: () => false,
		counters: () => ({}),
		format: {},
		versions: {}
	}
);
export default sharp;
