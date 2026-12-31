/**
 * Writes the made-up comics in this folder (README.md says what each is).
 * Run from the repository's root, on a machine with bsdtar (libarchive 3.8 made
 * the committed ones), qpdf (11 made them), opj_compress (OpenJPEG 2.5),
 * ImageMagick 7 and Python's fontTools (4.66), and commit what it writes:
 *
 *     node --experimental-strip-types tests/fixtures/formats/make.ts
 *
 * Or name one file to write it alone, the others left as they are (qpdf's
 * encryption takes a fresh salt each run, so writing them all changes bytes
 * other specs read):
 *
 *     node --experimental-strip-types tests/fixtures/formats/make.ts cjk-encoding.pdf
 *
 * The pages are pictures sharp draws here; the titles are invented. Nothing
 * runs at test time: the specs read the committed files, so a machine without
 * those tools still runs them.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { writePdf } from './pdf.ts';

const here = join(process.cwd(), 'tests/fixtures/formats');
const work = mkdtempSync(join(tmpdir(), 'tsundoku-formats-'));

/** A page: a flat colour, as large as asked. */
export const page = (background: string, type: 'png' | 'jpeg' = 'png', width = 40, height = 60) =>
	sharp({ create: { width, height, channels: 3, background } })
		[type]()
		.toBuffer();

const put = (dir: string, files: Record<string, Buffer | string>) => {
	for (const [name, data] of Object.entries(files)) {
		mkdirSync(join(dir, name, '..'), { recursive: true });
		writeFileSync(join(dir, name), data);
	}
};
/** Owned by nobody in particular: a tar keeps its writer's user and group names otherwise. */
const OWNER = ['--uid', '0', '--gid', '0', '--uname', 'reader', '--gname', 'reader'];
const bsdtar = (cwd: string, args: string[]) => {
	const r = spawnSync('bsdtar', [...OWNER, ...args], { cwd, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`bsdtar ${args.join(' ')}: ${r.stderr}`);
};

const run = (program: string, args: string[]) => {
	const r = spawnSync(program, args, { encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`${program} ${args.join(' ')}: ${r.stderr}`);
};

const qpdf = (args: string[]) => {
	const r = spawnSync('qpdf', args, { encoding: 'utf8' });
	// 3 is qpdf's "done, with warnings".
	if (r.status !== 0 && r.status !== 3) throw new Error(`qpdf ${args.join(' ')}: ${r.stderr}`);
};

const info = `<?xml version="1.0"?>
<ComicInfo><Series>Paper Lantern</Series><Number>3</Number><Title>The Long Wick</Title><Genre>Slice of Life</Genre></ComicInfo>`;

async function main() {
	const pages = join(work, 'pages');
	put(pages, {
		'Paper Lantern 03/10.png': await page('#a33'),
		'Paper Lantern 03/2.jpg': await page('#3a3', 'jpeg'),
		'Paper Lantern 03/1.png': await page('#33a'),
		'ComicInfo.xml': info,
		'notes.txt': 'not a page',
		'__MACOSX/Paper Lantern 03/._1.png': 'a resource fork'
	});
	const members = ['ComicInfo.xml', 'Paper Lantern 03', 'notes.txt', '__MACOSX'];
	// The default, LZMA: what most 7z writers make.
	bsdtar(pages, ['-cf', join(here, 'paper-lantern.cb7'), '--format', '7zip', ...members]);
	// One page under each other method this bsdtar writes.
	for (const method of ['copy', 'deflate', 'bzip2', 'lzma2', 'ppmd'])
		bsdtar(pages, [
			'-cf',
			join(here, `method-${method}.cb7`),
			'--format',
			'7zip',
			'--options',
			`7zip:compression=${method}`,
			'Paper Lantern 03/1.png'
		]);
	// Cut short, as a copy that stopped is.
	const whole = readFileSync(join(here, 'paper-lantern.cb7'));
	writeFileSync(join(here, 'cut-short.cb7'), whole.subarray(0, Math.floor(whole.length * 0.6)));

	// Names that point out of the folder, and a link: none may reach the disk.
	const hostile = join(work, 'hostile');
	put(hostile, {
		'up.png': await page('#aa3'),
		'abs.png': await page('#3aa'),
		'ok.png': await page('#a3a')
	});
	symlinkSync('../../outside.png', join(hostile, 'link.png'));
	bsdtar(hostile, [
		'-cf',
		join(here, 'hostile.cb7'),
		'--format',
		'7zip',
		'-P',
		'-s',
		',^up.png$,../../up.png,',
		'-s',
		',^abs.png$,/tmp/abs.png,',
		'up.png',
		'abs.png',
		'link.png',
		'ok.png'
	]);

	// A tar (.cbt), GNU's, with a folder name past ustar's 100 bytes.
	const tar = join(work, 'tar');
	const deep = `${'Paper Lantern, the long folder name '.repeat(4)}/Vol 03`;
	put(tar, {
		[`${deep}/10.png`]: await page('#a33'),
		[`${deep}/2.png`]: await page('#3a3'),
		'ComicInfo.xml': info
	});
	bsdtar(tar, [
		'-cf',
		join(here, 'paper-lantern.cbt'),
		'--format',
		'gnutar',
		'ComicInfo.xml',
		deep
	]);

	// PDFs, written by hand (pdf.ts): one JPEG over each page, as scanners and
	// img2pdf write them, three pages of a different colour each.
	const jpeg = (background: string) => page(background, 'jpeg', 40, 60);
	const tide = join(here, 'tide-charts.pdf');
	writeFileSync(
		tide,
		writePdf([
			{ jpeg: await jpeg('#a33'), box: [0, 0, 200, 300] },
			{ jpeg: await jpeg('#3a3'), box: [0, 0, 200, 300] },
			{ jpeg: await jpeg('#33a'), box: [0, 0, 200, 300] }
		])
	);
	// The same, its objects in object streams and its cross-reference a stream.
	qpdf(['--object-streams=generate', tide, join(here, 'tide-charts-objstm.pdf')]);
	// Locked with a password (`reader`), AES-256.
	qpdf(['--encrypt', 'reader', 'owner', '256', '--', tide, join(here, 'locked.pdf')]);
	// Encrypted with an owner password alone, its user password empty, as
	// every viewer opens without asking: AES-256 (revision 6). And the same,
	// and locked with `reader`, under each older revision the standard
	// security handler has: 2 (RC4, 40 bits), 3 (RC4, 128), 4 (AES-128) and 5.
	qpdf(['--encrypt', '', 'owner', '256', '--', tide, join(here, 'owner-password.pdf')]);
	const revisions: [string, string[]][] = [
		['r2', ['40']],
		['r3', ['128', '--use-aes=n']],
		['r4', ['128', '--use-aes=y']],
		['r5', ['256', '--force-R5']]
	];
	for (const [r, how] of revisions)
		for (const [user, name] of [
			['', 'owner-password'],
			['reader', 'locked']
		])
			qpdf([
				'--allow-weak-crypto',
				'--encrypt',
				user,
				'owner',
				...how,
				'--',
				tide,
				join(here, `${name}-${r}.pdf`)
			]);
	// Cut short, as a copy that stopped is: its cross-reference is gone.
	const whole2 = readFileSync(tide);
	writeFileSync(join(here, 'cut-short.pdf'), whole2.subarray(0, Math.floor(whole2.length * 0.7)));
	// A page to take, a page of shapes to draw, and a page of a picture turned.
	writeFileSync(
		join(here, 'mixed.pdf'),
		writePdf([
			{ jpeg: await jpeg('#a3a'), box: [0, 0, 200, 300] },
			{
				box: [0, 0, 200, 300],
				content: '0.2 0.4 0.8 rg 0 0 200 300 re f 0.9 0.8 0.2 rg 40 60 120 180 re f'
			},
			{ jpeg: await jpeg('#3aa'), box: [0, 0, 200, 300], rotate: 90 }
		])
	);
	// Pictures pdf.js decodes with its WebAssembly alone: a JPEG 2000 of
	// yellow (opj_compress), and a CCITT Group 4 fax, black above and white
	// below (ImageMagick's raw Group 4, whose black is a 1: `/BlackIs1`).
	const raw = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#dc3' } })
		.raw()
		.toBuffer();
	writeFileSync(join(work, 'yellow.ppm'), Buffer.concat([Buffer.from('P6\n40 60\n255\n'), raw]));
	run('opj_compress', ['-i', join(work, 'yellow.ppm'), '-o', join(work, 'yellow.jp2')]);
	const bits = Buffer.alloc(5 * 60);
	bits.fill(0xff, 0, 5 * 30);
	writeFileSync(join(work, 'half.pbm'), Buffer.concat([Buffer.from('P4\n40 60\n'), bits]));
	run('magick', [join(work, 'half.pbm'), `group4:${join(work, 'half.g4')}`]);
	writeFileSync(
		join(here, 'fax-and-jpx.pdf'),
		writePdf([
			{
				box: [0, 0, 200, 300],
				picture: {
					bytes: readFileSync(join(work, 'yellow.jp2')),
					dict: '/Width 40 /Height 60 /Filter /JPXDecode'
				}
			},
			{
				box: [0, 0, 200, 300],
				picture: {
					bytes: readFileSync(join(work, 'half.g4')),
					dict:
						'/Width 40 /Height 60 /ColorSpace /DeviceGray /BitsPerComponent 1 ' +
						'/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 40 /Rows 60 /BlackIs1 true >>'
				}
			}
		])
	);
}

/**
 * A made-up TrueType font of one glyph, a filled square as large as its em
 * (glyph 1, after `.notdef`), by fontTools' FontBuilder, dated 1 January
 * 1904 (its epoch) so the same program comes out each time.
 */
function boxFont(): Buffer {
	const out = join(work, 'box.ttf');
	const script = `
import sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
square = TTGlyphPen(None)
square.moveTo((0, 0)); square.lineTo((0, 1000)); square.lineTo((1000, 1000)); square.lineTo((1000, 0))
square.closePath()
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(['.notdef', 'box'])
fb.setupCharacterMap({0x25A0: 'box'})
fb.setupGlyf({'.notdef': TTGlyphPen(None).glyph(), 'box': square.glyph()})
fb.setupHorizontalMetrics({'.notdef': (1000, 0), 'box': (1000, 0)})
fb.setupHorizontalHeader(ascent=1000, descent=0)
fb.setupNameTable({'familyName': 'Made Up Box', 'styleName': 'Regular'})
fb.setupOS2(sTypoAscender=1000, usWinAscent=1000, usWinDescent=0)
fb.setupPost()
fb.updateHead(created=0, modified=0)
fb.save(sys.argv[1])
`;
	run('python3', ['-c', script, out]);
	return readFileSync(out);
}

/**
 * One page of text in a font the file embeds, whose codes are read through a
 * CMap it only names (`UniJIS-UCS2-H`, one pdf.js carries as a `.bcmap` and
 * fetches): one character, U+3042, set 300 points high, so the font's one
 * glyph, a square, covers the 200 by 300 page from its foot. Without the
 * CMap pdf.js fails the font and draws nothing.
 */
function cjkEncoding() {
	writeFileSync(
		join(here, 'cjk-encoding.pdf'),
		writePdf([
			{
				box: [0, 0, 200, 300],
				font: { file: boxFont(), encoding: 'UniJIS-UCS2-H' },
				content: 'BT /F0 300 Tf 0 0 Td <3042> Tj ET'
			}
		])
	);
}

/** The files that can be written alone, by name. */
const ALONE: Record<string, () => void | Promise<void>> = { 'cjk-encoding.pdf': cjkEncoding };

try {
	const only = process.argv[2];
	if (only) {
		const make = ALONE[only];
		if (!make) throw new Error(`${only} is not written alone: ${Object.keys(ALONE).join(', ')}`);
		await make();
	} else {
		await main();
		for (const make of Object.values(ALONE)) await make();
	}
} finally {
	rmSync(work, { recursive: true, force: true });
}
