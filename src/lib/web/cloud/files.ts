/**
 * What a cloud service gives the library, the same shape for all three
 * (doc/WEB-CLOUD.md, "The mount"): files by id, each at a path inside the
 * service's folder in the web edition's fs. Pure.
 */
import { isArchive, notReadByName } from '../../import/folder-plan.ts';

/** One file the library reads from a service. */
export type CloudFile = {
	/** The service's own id: Drive's file id, Dropbox's `id:…`, Graph's item id. */
	id: string;
	/** Where it sits under the service's mount: `Series A/v01.cbz`, or `v01.cbz` for a loose one. */
	path: string;
	size: number;
	/** When the service says it last changed (ms). */
	mtime: number;
};

/** What a reader can bring in from the cloud: what the folder reads (doc/WEB-FOLDER.md). */
export const READS = /\.(cbz|zip|cbr|rar|cb7|7z|cbt|pdf|epub)$/i;

/** Whether a file is worth listing at all: read, or named as NOT READ YET. */
export const listed = (name: string): boolean =>
	READS.test(name) || isArchive(name) || notReadByName(name) !== null;

/** A name the service allows but a path cannot carry: a slash in a Drive name. */
export const safeName = (name: string): string =>
	name.replaceAll('/', '∕').replace(/^\.+$/, '_') || '_';

/**
 * Two files given the same path (two picks of one name in one folder, which
 * Drive allows) are told apart by their id, so neither hides the other.
 */
export function uniquePaths(files: CloudFile[]): CloudFile[] {
	const seen = new Map<string, number>();
	return files.map((f) => {
		const n = seen.get(f.path) ?? 0;
		seen.set(f.path, n + 1);
		if (n === 0) return f;
		const dot = f.path.lastIndexOf('.');
		const at = dot > f.path.lastIndexOf('/') ? dot : f.path.length;
		return { ...f, path: `${f.path.slice(0, at)} (${f.id.slice(0, 6)})${f.path.slice(at)}` };
	});
}

/** The bytes of a list of files. */
export const bytesOf = (files: { size: number }[]): number =>
	files.reduce((sum, f) => sum + f.size, 0);
