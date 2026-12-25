/**
 * Writes the made-up comics in this folder (README.md says what each is).
 * Run from the repository's root, on a machine with bsdtar (libarchive 3.8 made
 * the committed ones), and commit what it writes:
 *
 *     node --experimental-strip-types tests/fixtures/formats/make.ts
 *
 * The pages are pictures sharp draws here; the titles are invented. Nothing
 * runs at test time: the specs read the committed files, so a machine without
 * bsdtar still runs them.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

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
}

try {
	await main();
} finally {
	rmSync(work, { recursive: true, force: true });
}
