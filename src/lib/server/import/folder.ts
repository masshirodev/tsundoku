import { readdirSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, relative } from '../fspath.ts';
import { isUnder } from '../paths.ts';
import { pageMembers, readMember, withZip } from '../zip.ts';
import { parseComicInfo, type ComicInfo } from '../../import/comicinfo.ts';
import {
	groupLoose,
	isArchive,
	notReadByName,
	outsideWhy,
	planFolderSeries,
	type FolderChapter,
	type NotRead,
	type NotReadWhy
} from '../../import/folder-plan.ts';
import { ComicError } from '../archive/cache.ts';
import { comicContents, isPacked } from '../archive/comic.ts';
import { formatOfFile, type FileFormat } from '../archive/format.ts';
import { planMihon, type DownloadedSeries } from '../../import/mihon-plan.ts';
import type { PlannedSeries } from '../../import/plan.ts';
import { hentoidRoot } from './hentoid.ts';
import { planEpubFile } from './epub.ts';
import { hentoidSource, runImport, scanWaits, type Source } from './index.ts';
import { getDb } from '../db.ts';
import { pickedRecord, recordPickedScan, restoreRemembered } from './picked.ts';

/**
 * A folder the web edition's reader picked (doc/WEB-FOLDER.md), read by the
 * importers the self-hosted app has, and one it does not: a plain folder of
 * comics (doc/IMPORT-FORMATS.md). Only for a picked folder: the self-hosted
 * scan reads `LIBRARY_ROOT`'s own layout (index.ts, `sourcesIn`), where a
 * plain-folder importer would take `Mihon/` and `H/` for series.
 *
 * Every file is claimed by exactly one importer, in this order:
 *
 * 1. Hentoid: `H/.Hentoid/`, `.Hentoid/` or `Hentoid/` at the folder's top.
 * 2. Mihon's downloads: `<Source> (<LANG>)/<Series>/<Chapter>.cbz`, at the
 *    top or under `Mihon/downloads/`. `Mihon/` is Mihon's whole: its backup
 *    is listed as NOT READ, because a folder's scan imports no backup; IMPORT A
 *    BACKUP does, from the file picked there (doc/IMPORT-BACKUP.md).
 * 3. EPUBs, at any depth outside those.
 * 4. The plain folder of comics: whatever is left. A folder holding CBZs,
 *    CBRs, 7z, tar or PDF files, or folders of images, is a series; one holding only
 *    folders is looked into; loose files at the top group into series
 *    (`groupLoose`).
 *
 * A file none of them reads is NOT READ, named with why: an archive that
 * ends early, whose file couldn't be read just now or whose pages the
 * storage had no room to keep, a PDF that doesn't
 * open whole, either locked or too large, a
 * comic left under `Mihon/` outside its downloads. Pictures and text outside a chapter are neither read
 * nor listed: they were never comics.
 */

const IMAGE = /\.(jpe?g|png|webp|gif|avif|jxl)$/i;

/** A Mihon source's folder: `Weeb Central (EN)`, `Some Source (ALL)`, `Site (PT-BR)`. */
const MIHON_SOURCE_DIR = /^.+ \((?:[a-z]{2,3}(?:-[a-z0-9]+)?|all)\)$/i;

type Node = { name: string; path: string; dir: boolean; size: number };

async function list(path: string): Promise<Node[]> {
	const out: Node[] = [];
	for (const d of await readdir(path, { withFileTypes: true })) {
		if (d.name.startsWith('.') && d.name !== '.Hentoid') continue;
		const full = join(path, d.name);
		out.push({
			name: d.name,
			path: full,
			dir: d.isDirectory(),
			size: d.isDirectory() ? 0 : (await stat(full)).size
		});
	}
	return out;
}

/** What one scan of a picked folder met: what it read, and what it named as not read. */
export type PickedReport = { notRead: NotRead[]; files: number };

type Progress = (p: { bytes: number; failed: boolean }) => void;

/** The codes a file's read fails with when the file, not its bytes, is at fault. */
const UNREAD = new Set(['EIO', 'ENOENT', 'EACCES']);

/**
 * Why the scan names a chapter file that doesn't open: what its reader said,
 * else that it couldn't be read just now when its read failed with one of
 * `UNREAD`'s codes, else that it ends early, or for a PDF (by its bytes, or
 * by its name when its bytes are nothing) that it doesn't open whole, since
 * it is no archive. A page only a canvas draws (`pictures`) never stops a
 * tab, which draws it.
 */
const refusedWhy = (e: unknown, name: string, format: FileFormat | null): NotReadWhy => {
	if (
		e instanceof ComicError &&
		(e.why === 'locked' || e.why === 'large' || e.why === 'unreadable' || e.why === 'full')
	)
		return e.why;
	// Only a computer refuses these, and a picked folder is read in a tab: a
	// stored list, or a spec run in Node, names the format as before.
	if (e instanceof ComicError && (e.why === 'pictures' || e.why === 'encrypted')) return 'pdf';
	// A read that failed before anything could be told of the archive: the
	// format's sniff (the scan's first read of every file), or a CBZ's own
	// reads. The mounts throw these codes for a picked file changed since the
	// walk or gone (web/mount.js), a cloud read refused or signed out
	// (web/cloud-mount.js), or a file moved off the phone (web/phone-files.js).
	if (!(e instanceof ComicError) && UNREAD.has(String((e as { code?: unknown } | null)?.code)))
		return 'unreadable';
	return format === 'pdf' || (format === null && /\.pdf$/i.test(name)) ? 'damaged' : 'broken';
};

/**
 * One chapter: an archive (its pages and ComicInfo.xml) or a folder of
 * images. Its bytes decide how an archive is read (src/lib/server/archive/):
 * a ZIP here, a RAR, a 7z, a tar or a PDF as archive/comic.ts reads it,
 * whatever it is called. One that
 * does not open is NOT READ, never skipped.
 */
async function readChapter(
	file: Node,
	root: string,
	report: PickedReport,
	progress: Progress
): Promise<FolderChapter | null> {
	let format: FileFormat | null = null;
	try {
		if (file.dir) {
			const names = (await readdir(file.path)).sort();
			const xml = names.find((n) => n.toLowerCase() === 'comicinfo.xml');
			let bytes = 0;
			for (const n of names) bytes += (await stat(join(file.path, n))).size;
			const info = xml ? parseComicInfo(await readFile(join(file.path, xml), 'utf8')) : null;
			progress({ bytes, failed: false });
			report.files += 1;
			return { file: file.name, bytes, pages: names.filter((n) => IMAGE.test(n)).length, info };
		}
		format = await formatOfFile(file.path);
		if (isPacked(format)) {
			const got = await comicContents(file.path, format);
			progress({ bytes: file.size, failed: false });
			report.files += 1;
			return {
				file: file.name,
				bytes: file.size,
				pages: got.pages,
				info: got.info === null ? null : parseComicInfo(got.info)
			};
		}
		const out = await withZip(file.path, async (fh, members) => {
			const comic = members.find((m) => m.name.toLowerCase() === 'comicinfo.xml');
			const info: ComicInfo | null = comic
				? parseComicInfo((await readMember(fh, comic)).toString('utf8'))
				: null;
			return { file: file.name, bytes: file.size, pages: pageMembers(members).length, info };
		});
		progress({ bytes: file.size, failed: false });
		report.files += 1;
		return out;
	} catch (e) {
		progress({ bytes: 0, failed: true });
		report.notRead.push({ path: relative(root, file.path), why: refusedWhy(e, file.name, format) });
		return null;
	}
}

/** Whether a folder is one chapter: images directly in it. */
async function isImageFolder(node: Node): Promise<boolean> {
	if (!node.dir) return false;
	return (await readdir(node.path)).some((n) => IMAGE.test(n));
}

/**
 * NOT READ files anywhere under `path`, named relative to the picked folder:
 * `Mihon/` outside its downloads, where nothing is read.
 */
async function notReadUnder(
	path: string,
	root: string,
	report: PickedReport,
	skip: string[] = []
): Promise<void> {
	for (const n of await list(path)) {
		if (skip.some((c) => isUnder(n.path, c))) continue;
		if (n.dir) await notReadUnder(n.path, root, report, skip);
		else {
			const why = notReadByName(n.name) ?? outsideWhy(n.name);
			if (why) report.notRead.push({ path: relative(root, n.path), why });
		}
	}
}

/** Every `.epub` under `path`, skipping the folders another importer claimed. */
async function epubsUnder(path: string, claimed: string[]): Promise<string[]> {
	const out: string[] = [];
	for (const n of await list(path)) {
		if (claimed.some((c) => isUnder(n.path, c))) continue;
		if (n.dir) out.push(...(await epubsUnder(n.path, claimed)));
		else if (/\.epub$/i.test(n.name)) out.push(n.path);
	}
	return out.sort();
}

/** The plain folder of comics: series found under `path` (rel to the picked folder). */
async function plainSeries(
	path: string,
	root: string,
	folder: string,
	claimed: string[],
	report: PickedReport,
	progress: Progress,
	now: number
): Promise<PlannedSeries[]> {
	const out: PlannedSeries[] = [];
	const nodes = (await list(path)).filter((n) => !claimed.some((c) => isUnder(n.path, c)));
	const chapters: FolderChapter[] = [];
	const deeper: Node[] = [];
	for (const n of nodes) {
		if (!n.dir) {
			const why = notReadByName(n.name);
			if (why) report.notRead.push({ path: relative(root, n.path), why });
			else if (isArchive(n.name)) {
				const c = await readChapter(n, root, report, progress);
				if (c) chapters.push(c);
			}
		} else if (await isImageFolder(n)) {
			const c = await readChapter(n, root, report, progress);
			if (c) chapters.push(c);
		} else deeper.push(n);
	}
	const rel = relative(root, path);
	if (chapters.length > 0) {
		if (path === root)
			// Loose files at the top: no series folder to name them.
			for (const g of groupLoose(chapters))
				out.push(
					planFolderSeries({ folder, rel: '', title: g.title, path, chapters: g.chapters }, now)
				);
		else out.push(planFolderSeries({ folder, rel, title: basename(path), path, chapters }, now));
	}
	for (const d of deeper)
		out.push(...(await plainSeries(d.path, root, folder, claimed, report, progress, now)));
	return out;
}

/**
 * Mihon's downloads in the picked folder: source folders at the top, and under
 * `Mihon/downloads*`. Asked synchronously, as index.ts' `sourcesIn` asks
 * its folders, before a job opens (the mount answers from its walk).
 */
function mihonSourceDirs(root: string): string[] {
	const dirs = (path: string) => {
		try {
			return readdirSync(path, { withFileTypes: true })
				.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
				.map((d) => d.name)
				.sort();
		} catch {
			return [];
		}
	};
	const out: string[] = [];
	for (const n of dirs(root)) if (MIHON_SOURCE_DIR.test(n)) out.push(join(root, n));
	const mihon = join(root, 'Mihon');
	for (const d of dirs(mihon))
		if (/^downloads( \(\d+\))?$/.test(d))
			for (const s of dirs(join(mihon, d))) out.push(join(mihon, d, s));
	return out;
}

async function mihonDownloads(
	sourceDirs: string[],
	root: string,
	report: PickedReport,
	progress: Progress
): Promise<DownloadedSeries[]> {
	const out: DownloadedSeries[] = [];
	for (const sourceDir of sourceDirs)
		for (const series of await list(sourceDir)) {
			if (!series.dir || series.name.endsWith('_tmp')) continue;
			const chapters: FolderChapter[] = [];
			for (const n of await list(series.path)) {
				const why = n.dir ? null : notReadByName(n.name);
				if (why) report.notRead.push({ path: relative(root, n.path), why });
				// Mihon writes CBZs and folders; any other archive the plain folder reads
				// is read here too, never dropped.
				else if ((n.dir && !n.name.endsWith('_tmp')) || isArchive(n.name)) {
					const c = await readChapter(n, root, report, progress);
					if (c) chapters.push(c);
				}
			}
			if (chapters.length > 0)
				out.push({ sourceDir: basename(sourceDir), dir: series.name, path: series.path, chapters });
		}
	return out;
}

/** The bytes of every file under `path`, outside the folders another importer claimed. */
async function bytesUnder(path: string, claimed: string[] = []): Promise<number> {
	let total = 0;
	for (const n of await list(path)) {
		if (claimed.some((c) => isUnder(n.path, c))) continue;
		total += n.dir ? await bytesUnder(n.path, claimed) : n.size;
	}
	return total;
}

/**
 * The sources of a picked folder mounted at `root` (web/mount.js), in the claim
 * order above, or of a cloud service's folder (web/cloud-mount.js). `report`
 * is filled as the scan reads: what it read, and every file it did not, by
 * name. `folder` is the picked folder's own name, which the plain folder's
 * keys carry; `keyBase` is what an EPUB's key is relative to.
 *
 * All but Hentoid are named `Folder`: they share the folder's one root (a
 * root is found by its path, write.ts' `ensureRoot`), and the band says
 * FOLDER for the scan. Hentoid keeps its own, hidden root, as everywhere.
 */
export function pickedSources(
	root: string,
	folder: string,
	report: PickedReport,
	keyBase: string = dirname(root)
): Source[] {
	const out: Source[] = [];
	const hentoid = hentoidRoot(root);
	const sourceDirs = mihonSourceDirs(root);
	const mihonDir = join(root, 'Mihon');
	const claimed = [...(hentoid ? [hentoid] : []), mihonDir, ...sourceDirs];
	if (hentoid) out.push(hentoidSource(hentoid, null));
	if (sourceDirs.length > 0)
		out.push({
			name: 'Folder',
			device: null,
			root,
			hidden: false,
			// A chapter deleted from the folder is not on this computer any more.
			markMissing: true,
			bytes: async () => {
				let total = 0;
				for (const d of sourceDirs) total += await bytesUnder(d);
				return total;
			},
			plan: async (progress, now) => {
				const downloads = await mihonDownloads(sourceDirs, root, report, progress);
				return { ...planMihon(null, downloads, now), backup: null };
			}
		});
	out.push({
		name: 'Folder',
		device: null,
		root,
		hidden: false,
		markMissing: false,
		bytes: async () => {
			let total = 0;
			for (const p of await epubsUnder(root, claimed)) total += (await stat(p)).size;
			return total;
		},
		plan: async (progress, now) => {
			const series: PlannedSeries[] = [];
			for (const p of await epubsUnder(root, claimed)) {
				// Keyed from the folder's parent, so the key carries the folder's
				// name: `epub:<folder>/<path>`, the same on every pick of it. A
				// cloud service's are keyed from `/`: `epub:cloud/drive/<path>`,
				// never one a picked folder's could be (import/cloud.ts).
				series.push(await planEpubFile(p, keyBase, progress, now));
				report.files += 1;
			}
			return { series, skipped: 0 };
		}
	});
	out.push({
		name: 'Folder',
		device: null,
		root,
		hidden: false,
		markMissing: true,
		bytes: () => bytesUnder(root, claimed),
		plan: async (progress, now) => {
			const series = await plainSeries(root, root, folder, claimed, report, progress, now);
			// What Mihon's folder holds and no importer here reads: its backup
			// (IMPORT A BACKUP's), and a comic in a format read elsewhere (a CBR, a
			// 7z, a tar, a PDF) outside its downloads.
			try {
				await notReadUnder(mihonDir, root, report, sourceDirs);
			} catch {
				// No Mihon/ folder.
			}
			return { series, skipped: 0 };
		}
	});
	// A series a take-out remembered comes back as it was (picked.ts).
	return out.map((source) => ({
		...source,
		written: (db, series, created) => {
			if (created) restoreRemembered(db, series.originKey);
		}
	}));
}

/**
 * What the web edition's server worker says of the picked folder (web/mount.js),
 * set on `globalThis` by web/worker.js; absent on the self-hosted app.
 */
export type FolderBridge = {
	state(): {
		name: string | null;
		root: string | null;
		readable: boolean;
		backing: 'handle' | 'files' | null;
		why: string | null;
	};
	rewalk(): Promise<{ files: number; bytes: number }>;
};

/** The web edition's picked folder, or null on the self-hosted app. */
export function folderBridge(): FolderBridge | null {
	return (globalThis as { __tsundokuFolder?: FolderBridge }).__tsundokuFolder ?? null;
}

/** What a scan with no folder chosen says. */
export const NO_FOLDER = 'NO FOLDER YET · OPEN A FOLDER TO READ IT';

/** Why the folder cannot be read this visit, as a refused scan says it. */
const WHY_WORDS: Record<string, string> = {
	moved: 'IT ISN’T WHERE IT WAS · CHOOSE IT AGAIN',
	refused: 'NOT ALLOWED THIS VISIT',
	ask: 'ALLOW IT FIRST',
	choose: 'CHOOSE IT AGAIN',
	reading: 'STILL BEING READ',
	unreadable: 'IT COULD NOT BE READ'
};

/** When the folder was last walked for a scan, so the scan right after reads that walk. */
let walked: { at: number; bytes: number } | null = null;
const FRESH_WALK_MS = 10_000;

/**
 * Walks the folder again before a scan is asked for, and waits for it: a
 * folder moved, renamed or no longer allowed since it was read fails here,
 * the mount withholds it with why (web/mount.js), and the scan that follows
 * refuses, saying so, instead of answering that it started. The library's
 * `?/scan` awaits this; `startPickedScan` reads the walk it leaves.
 */
export async function walkBeforeScan(bridge: FolderBridge): Promise<void> {
	if (!bridge.state().readable) return;
	try {
		const counts = await bridge.rewalk();
		walked = { at: Date.now(), bytes: counts.bytes };
	} catch {
		// The mount withheld the folder, saying why: the scan refuses with it.
		walked = null;
	}
}

/** New books compared with the rest (doc/DUPLICATE-BOOKS.md), loaded on demand as index.ts does. */
async function lookForDuplicates(): Promise<void> {
	try {
		const { findDuplicates } = await import('../dupes.ts');
		await findDuplicates({ log: (line) => console.log(`[import] ${line}`) });
	} catch (e) {
		console.error('[import] looking for duplicates failed:', e);
	}
}

/**
 * The web edition's scan (index.ts' `startScan` hands over to it): the picked
 * folder's mount, read with its own sources. A folder that cannot be read in
 * this visit refuses, saying why: a scan of it would see no files, and a
 * source that marks what is missing would mark every chapter gone. The folder
 * is walked again first, so a file changed since the last walk reads anew.
 * Duplicate books are looked for after it, as after the self-hosted scan.
 */
export function startPickedScan(
	bridge: FolderBridge
): { started: true; waiting: boolean } | { started: false; message: string } {
	const db = getDb();
	const record = pickedRecord(db, true);
	if (!record) return { started: false, message: NO_FOLDER };
	const state = bridge.state();
	if (!state.readable || state.name !== record.name)
		return {
			started: false,
			message: `${record.name.toUpperCase()} CAN’T BE READ IN THIS VISIT · ${WHY_WORDS[state.why ?? 'choose'] ?? WHY_WORDS.choose}`
		};
	const waiting = scanWaits();
	const report: PickedReport = { notRead: [], files: 0 };
	// A walk just made (`walkBeforeScan`) is read, not made again. Any other
	// door walks here; a failure withholds the folder (web/mount.js), so the
	// screens say why and the next scan refuses.
	const fresh = walked && Date.now() - walked.at < FRESH_WALK_MS ? walked : null;
	walked = null;
	void (fresh ? Promise.resolve(fresh) : bridge.rewalk())
		.then((walked) =>
			runImport(record.root, {
				covers: true,
				sources: () => pickedSources(record.root, record.name, report),
				// Before the job is finished, never after (ScanOptions).
				beforeFinish: () => recordPickedScan(db, { ...report, bytes: walked.bytes }, Date.now())
			})
		)
		.then(
			() => lookForDuplicates(),
			(e: unknown) => console.error('[import] the folder could not be read:', e)
		);
	return { started: true, waiting };
}
