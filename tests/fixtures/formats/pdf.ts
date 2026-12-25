import { deflateSync } from 'node:zlib';

/**
 * PDFs written by hand, of made-up pages (README.md beside this file): its
 * objects, its cross-reference table and every offset computed here, the
 * shape scanners and img2pdf write, one JPEG drawn over each page. Each part
 * a spec needs to change (the page's content, its turn, the picture's
 * dictionary) can be given instead.
 */
export type PdfPage = {
	/** The page's box in points, `[x0 y0 x1 y1]`. */
	box?: [number, number, number, number];
	cropBox?: [number, number, number, number];
	/** A JPEG drawn over the whole page, unless `content` says otherwise. */
	jpeg?: Uint8Array;
	/** The page's content stream instead of the one drawing `jpeg`. */
	content?: string;
	rotate?: number;
	/** The picture's colour space; by default what its JPEG's components say. */
	colorSpace?: string;
	/** The picture's filter; `/DCTDecode` by default. */
	filter?: string;
	/** More of the picture's dictionary, as written: `/Decode [1 0]`. */
	image?: string;
	/**
	 * A picture of another kind drawn over the page instead of `jpeg`: its
	 * bytes, and its dictionary as written but for its length (and its
	 * `/Subtype /Image`, unless it names another).
	 */
	picture?: { bytes: Uint8Array; dict: string };
	/** The page's annotations, as written: `[<< /Subtype /Square /AP << >> >>]`. */
	annots?: string;
};

/** The size and components a JPEG's frame header says. */
function frame(jpeg: Uint8Array): { width: number; height: number; components: number } {
	let p = 2;
	while (p < jpeg.length) {
		const marker = jpeg[p + 1];
		const len = (jpeg[p + 2] << 8) | jpeg[p + 3];
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
			return {
				height: (jpeg[p + 5] << 8) | jpeg[p + 6],
				width: (jpeg[p + 7] << 8) | jpeg[p + 8],
				components: jpeg[p + 9]
			};
		p += 2 + len;
	}
	throw new Error('not a JPEG');
}

const SPACE: Record<number, string> = { 1: '/DeviceGray', 3: '/DeviceRGB', 4: '/DeviceCMYK' };

/** A whole PDF of `pages`; `compress` deflates each page's content, as most writers do. */
export function writePdf(
	pages: PdfPage[],
	{ compress = true, trailer = '' }: { compress?: boolean; trailer?: string } = {}
): Buffer {
	const objects: (Buffer | string)[] = [];
	const add = (o: Buffer | string) => objects.push(o) + 2;
	const kids: number[] = [];
	// 1 is the catalog and 2 the page tree, written last, once the pages are numbered.
	for (const p of pages) {
		const box = p.box ?? [0, 0, 400, 600];
		const [x0, y0, x1, y1] = box;
		let image = 0;
		if (p.picture) {
			const subtype = p.picture.dict.includes('/Subtype') ? '' : '/Subtype /Image ';
			const dict = `<< /Type /XObject ${subtype}${p.picture.dict} /Length ${p.picture.bytes.length} >>`;
			image = add(
				Buffer.concat([
					Buffer.from(`${dict}\nstream\n`),
					p.picture.bytes,
					Buffer.from('\nendstream')
				])
			);
		} else if (p.jpeg) {
			const f = frame(p.jpeg);
			const dict =
				`<< /Type /XObject /Subtype /Image /Width ${f.width} /Height ${f.height} ` +
				`/ColorSpace ${p.colorSpace ?? SPACE[f.components]} /BitsPerComponent 8 ` +
				`/Filter ${p.filter ?? '/DCTDecode'} ${p.image ?? ''} /Length ${p.jpeg.length} >>`;
			image = add(
				Buffer.concat([Buffer.from(`${dict}\nstream\n`), p.jpeg, Buffer.from('\nendstream')])
			);
		}
		const text = p.content ?? `q\n${x1 - x0} 0 0 ${y1 - y0} ${x0} ${y0} cm\n/Im0 Do\nQ\n`;
		const data = compress ? deflateSync(text) : Buffer.from(text);
		const content = add(
			Buffer.concat([
				Buffer.from(
					`<< /Length ${data.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`
				),
				data,
				Buffer.from('\nendstream')
			])
		);
		kids.push(
			add(
				`<< /Type /Page /Parent 2 0 R /MediaBox [${box.join(' ')}]` +
					(p.cropBox ? ` /CropBox [${p.cropBox.join(' ')}]` : '') +
					(p.rotate ? ` /Rotate ${p.rotate}` : '') +
					(p.annots ? ` /Annots ${p.annots}` : '') +
					` /Resources << ${image ? `/XObject << /Im0 ${image} 0 R >>` : ''} >>` +
					` /Contents ${content} 0 R >>`
			)
		);
	}
	const all: (Buffer | string)[] = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`,
		...objects
	];
	const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
	let at = parts[0].length;
	const offsets: number[] = [];
	for (const [i, o] of all.entries()) {
		offsets.push(at);
		const b = Buffer.concat([
			Buffer.from(`${i + 1} 0 obj\n`),
			typeof o === 'string' ? Buffer.from(o, 'latin1') : o,
			Buffer.from('\nendobj\n')
		]);
		parts.push(b);
		at += b.length;
	}
	const xref =
		`xref\n0 ${all.length + 1}\n0000000000 65535 f \n` +
		offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
		`trailer\n<< /Size ${all.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${at}\n%%EOF\n`;
	parts.push(Buffer.from(xref, 'latin1'));
	return Buffer.concat(parts);
}
