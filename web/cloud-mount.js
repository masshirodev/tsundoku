// The reader's cloud storage, as read-only folders in the web edition's
// `node:fs` (doc/WEB-CLOUD.md, "The mount"): one folder per service, at
// `/cloud/<service>` (`/cloud/drive`, `/cloud/dropbox`, `/cloud/onedrive`).
// The importers and the page reader run on them unchanged, as they run on the
// picked folder (web/mount.js, whose read-only fs this shares).
//
// A service's tree is the list of its files the page or a RESCAN made
// (src/lib/web/cloud/files.ts): names, sizes, times. Listing calls answer from
// it at once; the bytes come from this browser's own copy when the file is
// kept here (opened once, or copied in), else from the service, a range at a
// time. A service that can't be read now (signed out, the sign-in ran out,
// not answering) is not an empty folder: its files throw, saying why, and a
// scan refuses before it starts.
import * as path from './node-path.js';
import { emptyDir, fsError, mountFs } from './mount.js';

/** Where the services' folders appear (src/lib/web/cloud/services.ts, the same). */
export const CLOUD_ROOT = '/cloud';

/**
 * @typedef {import('./mount.js').DirNode} DirNode
 * @typedef {import('./mount.js').Node} Node
 * @typedef {{ id: string, path: string, size: number, mtime: number }} CloudFile
 * @typedef {{
 *   read(service: string, file: CloudFile, start: number, end: number): Promise<Uint8Array>,
 *   kept(service: string, id: string): Promise<File | null>
 * }} Reader
 */

/**
 * The tree of a service's files.
 * @param {CloudFile[]} files
 * @param {(file: CloudFile) => (start: number, end: number) => Promise<Uint8Array>} readOf
 * @returns {DirNode}
 */
export function treeOfCloud(files, readOf) {
	const root = emptyDir();
	for (const f of files) {
		const parts = f.path.split('/').filter(Boolean);
		let at = root;
		for (const dir of parts.slice(0, -1)) {
			let next = at.children.get(dir);
			if (!next || !next.dir) {
				next = emptyDir();
				at.children.set(dir, next);
			}
			at = next;
		}
		at.children.set(parts[parts.length - 1], {
			dir: false,
			size: f.size,
			mtime: f.mtime,
			read: readOf(f)
		});
	}
	return root;
}

/** @param {DirNode} n @returns {{ files: number, bytes: number }} */
function count(n) {
	let files = 0;
	let bytes = 0;
	for (const c of n.children.values()) {
		if (c.dir) {
			const inner = count(c);
			files += inner.files;
			bytes += inner.bytes;
		} else {
			files += 1;
			bytes += c.size;
		}
	}
	return { files, bytes };
}

/**
 * The services' folders, each given its files by the page or a RESCAN.
 * @param {Reader} reader
 */
export function createCloudMounts(reader) {
	/** @type {Map<string, { tree: DirNode | null, files: CloudFile[], why: string | null }>} */
	const services = new Map();

	const owns = (/** @type {unknown} */ p) => {
		const s = path.resolve('/', String(p));
		return s === CLOUD_ROOT || s.startsWith(`${CLOUD_ROOT}/`);
	};

	/** @param {string} service @param {CloudFile} file */
	const readOf =
		(service, file) => async (/** @type {number} */ start, /** @type {number} */ end) => {
			const p = `${CLOUD_ROOT}/${service}/${file.path}`;
			if (end <= start) return new Uint8Array(0);
			const kept = await reader.kept(service, file.id).catch(() => null);
			if (kept) return new Uint8Array(await kept.slice(start, end).arrayBuffer());
			try {
				return await reader.read(service, file, start, end);
			} catch (e) {
				throw readFailure(e, p, service);
			}
		};

	/** @param {string} p @param {string} syscall @returns {Node} */
	function at(p, syscall) {
		const s = path.resolve('/', p);
		if (s === CLOUD_ROOT) {
			const root = emptyDir();
			for (const [name, m] of services) root.children.set(name, m.tree ?? emptyDir());
			return root;
		}
		const parts = s.slice(CLOUD_ROOT.length + 1).split('/');
		const m = services.get(parts[0]);
		if (!m) throw fsError('ENOENT', syscall, s);
		if (!m.tree)
			throw fsError(
				'EACCES',
				syscall,
				s,
				`${parts[0]} cannot be read in this visit (${m.why ?? 'not signed in'})`
			);
		/** @type {Node} */
		let node = m.tree;
		for (const part of parts.slice(1)) {
			if (!node.dir) throw fsError('ENOTDIR', syscall, s);
			const next = node.children.get(part);
			if (!next) throw fsError('ENOENT', syscall, s);
			node = next;
		}
		return node;
	}

	return {
		fs: mountFs(owns, at),
		/**
		 * A service's files, as the page or a RESCAN listed them: its folder
		 * from now on.
		 * @param {string} service @param {CloudFile[]} files
		 */
		give(service, files) {
			const tree = treeOfCloud(files, (f) => readOf(service, f));
			services.set(service, { tree, files, why: null });
			return count(tree);
		},
		/**
		 * Known, but not readable now: `why` says so (`signin`, `down`, `signedout`).
		 * @param {string} service @param {string} why
		 */
		withhold(service, why) {
			const was = services.get(service);
			services.set(service, { tree: null, files: was?.files ?? [], why });
		},
		/** @param {string} service */
		forget(service) {
			services.delete(service);
		},
		/** @param {string} service */
		files(service) {
			return services.get(service)?.files ?? [];
		},
		/** @param {string} service */
		state(service) {
			const m = services.get(service);
			return {
				root: `${CLOUD_ROOT}/${service}`,
				known: !!m,
				readable: !!m?.tree,
				why: m?.why ?? null,
				...(m?.tree ? count(m.tree) : { files: 0, bytes: 0 })
			};
		}
	};
}

/**
 * A failed read, said as node:fs says one, with the service's why in the
 * message: a sign-in that ran out (EACCES), a file gone from the service
 * (ENOENT), the service or the network not answering (EIO).
 * @param {unknown} e @param {string} p @param {string} service
 */
function readFailure(e, p, service) {
	const err = /** @type {{ name?: string, kind?: string, why?: string, message?: string }} */ (e);
	if (err?.name === 'SignInError')
		return fsError('EACCES', 'read', p, `the sign-in to ${service} ran out; sign in again`);
	if (err?.kind === 'gone') return fsError('ENOENT', 'read', p);
	if (err?.kind === 'signin')
		return fsError('EACCES', 'read', p, `${service} refused the sign-in; sign in again`);
	return fsError('EIO', 'read', p, `${service} isn’t answering: ${err?.message ?? String(e)}`);
}
