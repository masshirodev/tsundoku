import { readdirSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, relative } from '../fspath.ts';
import { parseComicInfo, type ComicInfo } from '../../import/comicinfo.ts';
import { formatNumber, kindOf, positions } from '../../import/mihon-plan.ts';
import type { PlannedSeries } from '../../import/plan.ts';
import { formatOf, HEAD_BYTES } from '../archive/format.ts';
import { comicContents, isPacked } from '../archive/comic.ts';
import { listZip, pageMembers, readMember } from '../zip.ts';

/**
 * Loose comics under the library folder's `Library/` (doc/IMPORT-FORMATS.md, "Loose comics"): every
 * `.cbr`, `.cbz`, `.cb7`, `.cbt` and `.pdf` there, at any depth, beside the EPUBs `epub.ts` takes.
 * One file is one volume, and the files of a folder that say one name are one series. A PDF reads
 * when its every page is a picture (archive/pdf.ts): a computer draws nothing.
 */
const COMIC = /\.(cbr|cbz|cb7|cbt|pdf)$/i;

async function comicFiles(dir: string): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	for (const d of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
		a.name < b.name ? -1 : 1
	)) {
		if (d.name.startsWith('.')) continue;
		const path = join(dir, d.name);
		if (d.isDirectory()) for (const [k, v] of await comicFiles(path)) out.set(k, v);
		else if (COMIC.test(d.name)) out.set(dir, [...(out.get(dir) ?? []), d.name]);
	}
	return out;
}

/** Whether there is one at all: a library without any has no such source. */
export function hasComics(dir: string): boolean {
	return readdirSync(dir, { withFileTypes: true }).some(
		(d) =>
			!d.name.startsWith('.') &&
			(d.isDirectory() ? hasComics(join(dir, d.name)) : COMIC.test(d.name))
	);
}

export async function comicBytes(root: string): Promise<number> {
	let n = 0;
	for (const [dir, names] of await comicFiles(root))
		for (const f of names) n += (await stat(join(dir, f))).size;
	return n;
}

/** A comic's pages and its ComicInfo.xml, by what the file is and not what it's called. */
async function readComic(path: string): Promise<{ pages: number; info: ComicInfo | null }> {
	const fh = await open(path, 'r');
	try {
		const head = Buffer.alloc(HEAD_BYTES);
		const { bytesRead } = await fh.read(head, 0, HEAD_BYTES, 0);
		const format = formatOf(head.subarray(0, bytesRead));
		if (isPacked(format)) {
			const got = await comicContents(path, format);
			return { pages: got.pages, info: got.info === null ? null : parseComicInfo(got.info) };
		}
		const members = await listZip(fh, (await fh.stat()).size);
		const xml = members.find((m) => m.name.toLowerCase() === 'comicinfo.xml');
		return {
			pages: pageMembers(members).length,
			info: xml ? parseComicInfo((await readMember(fh, xml)).toString('utf8')) : null
		};
	} finally {
		await fh.close();
	}
}

/**
 * What a comic's file name says: the series is what comes before its volume, its chapter
 * or its number, and what comes after is that volume's own name ("The Long Ferry v02 -
 * Wake (2019) (digital).cbr" is The Long Ferry's second). What is in brackets says nothing,
 * and a year standing alone is part of a name, not a number.
 */
export function readName(file: string): {
	series: string;
	number: number;
	unit: 'Vol.' | 'Ch.';
} {
	const name = file
		.replace(COMIC, '')
		.replace(/[([][^)\]]*[)\]]/g, ' ')
		.replace(/_/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const marked = (letters: string) =>
		new RegExp(`(?:^|[\\s.,-])${letters}\\.?\\s*(\\d+(?:\\.\\d+)?)(?![\\d\\p{L}])`, 'iu').exec(
			name
		);
	const volume = marked('v(?:ol(?:ume)?)?');
	const chapter = marked('(?:ch?|chapter)');
	const bare = [...name.matchAll(/(?:^|[\s-])#?(\d+(?:\.\d+)?)(?![\d\p{L}])/gu)]
		.filter((m) => !/^(19|20)\d\d$/.test(m[1]))
		.at(-1);
	const at = chapter ?? volume ?? bare;
	const first = Math.min(...[volume, chapter, at].filter((m) => !!m).map((m) => m.index));
	const before = at ? name.slice(0, first).replace(/[\s.,:#–—-]+$/u, '') : '';
	return {
		series: before || name || file,
		number: at ? Number(at[1]) : -1,
		unit: chapter ? 'Ch.' : 'Vol.'
	};
}

type Comic = {
	file: string;
	title: string;
	number: number;
	label: string;
	bytes: number;
	pages: number;
	info: ComicInfo | null;
	at: number;
};

export async function planComicFolder(
	root: string,
	library: string,
	progress: (p: { bytes: number; failed: boolean }) => void,
	now: number
): Promise<PlannedSeries[]> {
	const out: PlannedSeries[] = [];
	/** Why a file wasn't read, said once each: without bsdtar that is every CBR, and a PDF with a page to draw is one. */
	const why = new Map<string, number>();
	for (const [dir, names] of await comicFiles(root)) {
		const groups = new Map<string, Comic[]>();
		for (const file of names) {
			const path = join(dir, file);
			const s = await stat(path);
			let got: Awaited<ReturnType<typeof readComic>> = { pages: 0, info: null };
			try {
				got = await readComic(path);
			} catch (e) {
				const m = e instanceof Error ? e.message : String(e);
				why.set(m, (why.get(m) ?? 0) + 1);
			}
			// One that doesn't open is listed all the same, so the reader can say why.
			progress({ bytes: s.size, failed: got.pages === 0 });
			const said = readName(file);
			const title = got.info?.series.trim() || said.series;
			// The file's own word for its number, then its name's.
			const number = got.info && got.info.number >= 0 ? got.info.number : said.number;
			const key = title.toLowerCase();
			const label =
				number >= 0 ? `${said.unit} ${formatNumber(number)}` : file.replace(COMIC, '').trim();
			groups.set(key, [
				...(groups.get(key) ?? []),
				{ file, title, number, label, bytes: s.size, at: Math.round(s.mtimeMs) || now, ...got }
			]);
		}
		for (const [name, comics] of groups) {
			const key = `comic:${relative(library, dir)}//${name}`;
			const info = comics.find((c) => c.info)?.info ?? null;
			const rows = comics
				.sort((a, b) => a.file.localeCompare(b.file, 'en', { numeric: true, sensitivity: 'base' }))
				.map((c, order) => ({ ...c, order }));
			const at = positions(rows);
			out.push({
				originKey: key,
				source: 'folder',
				title: comics[0].title,
				// What ComicInfo's genres say, else a comic's default; read left to right unless
				// they say it is one of the kinds that isn't.
				kind: kindOf(info?.genres ?? [], 0),
				rating: 0,
				favourite: false,
				hidden: false,
				shelves: [],
				tags: [],
				description: info?.summary ?? '',
				status: '',
				direction: info?.genres.length ? null : 'ltr',
				addedAt: Math.min(...comics.map((c) => c.at)),
				sourceUrl: '',
				path: dir,
				entries: rows.map((r, i) => ({
					position: at[i],
					label: r.label,
					title: '',
					sourceUrl: `${key}#${r.file}`,
					available: true,
					file: r.file,
					bytes: r.bytes,
					pageCount: r.pages,
					addedAt: r.at,
					readAt: null,
					lastPosition: null,
					lastOpenedAt: null,
					history: null
				}))
			});
		}
	}
	for (const [m, n] of why) console.log(`[import] ${n} comics not read: ${m}`);
	return out;
}
