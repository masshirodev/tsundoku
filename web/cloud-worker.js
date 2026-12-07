// The reader's cloud storage, in the server worker (doc/WEB-CLOUD.md): the
// services' folders (web/cloud-mount.js), the sign-ins they read with (kept
// in IndexedDB, src/lib/web/cloud/kept.ts, never anywhere else), and what
// this browser keeps of each: a chapter opened once, or every file copied in.
//
// When the worker starts it finds every service by itself from the IndexedDB
// records, as the folder's worker does (web/folder-worker.js). The page's
// messages (`tsundoku-cloud`, relayed by web/boot.js) give a service its
// files, keep or copy them, and forget a service.
import { createCloudMounts } from './cloud-mount.js';
import { clientOf, withToken } from '../src/lib/web/cloud/client.ts';
import {
	KEEP_DIR,
	forgetKept,
	readAllKept,
	readKept,
	updateKept
} from '../src/lib/web/cloud/kept.ts';
import { cloudConfig } from '../src/lib/web/cloud/services.ts';
import { renewsQuietly, stale } from '../src/lib/web/cloud/oauth.ts';

// The services are other sites, reached directly: never through the tab's
// fetcher, which web/worker.js puts in place of `fetch` for other sites'
// requests once this module has run.
const nativeFetch = globalThis.fetch.bind(globalThis);

/** A piece written at a time: never a whole file in memory. */
const PIECE = 1024 * 1024;

/** @type {import('../src/lib/web/cloud/client.ts').TokenStore} */
const store = {
	read: (service) => readKept(service),
	write: async (service, token) => {
		await updateKept(service, (k) => ({ ...k, token }));
	}
};

/** @param {string} service @param {boolean} create */
async function keepDir(service, create) {
	const opfs = await navigator.storage.getDirectory();
	const all = await opfs.getDirectoryHandle(KEEP_DIR, { create });
	return all.getDirectoryHandle(service, { create });
}

/** A file id as an OPFS name: Dropbox's carry a colon. @param {string} id */
const keptName = (id) => encodeURIComponent(id);

/** @type {Map<string, Set<string>>} the ids kept here, per service */
const keptIds = new Map();

/** @param {string} service */
async function readKeptIds(service) {
	const ids = new Set();
	try {
		const dir = await keepDir(service, false);
		for await (const [name] of /** @type {any} */ (dir).entries())
			ids.add(decodeURIComponent(name));
	} catch {
		// Nothing kept for it yet.
	}
	keptIds.set(service, ids);
	return ids;
}

export const clouds = createCloudMounts({
	async read(service, file, start, end) {
		const s = /** @type {import('../src/lib/web/cloud/services.ts').CloudService} */ (service);
		return withToken(s, cloudConfig(), store, nativeFetch, (token) =>
			clientOf(s).read(nativeFetch, token, file, start, end)
		);
	},
	async kept(service, id) {
		const ids = keptIds.get(service) ?? (await readKeptIds(service));
		if (!ids.has(id)) return null;
		const dir = await keepDir(service, false);
		return (await dir.getFileHandle(keptName(id))).getFile();
	}
});

/**
 * Keeps one file whole in this browser's own storage, from the service, in
 * pieces through a sync access handle (the one way every OPFS browser
 * shares). Never half a file: a write refused part-way (the share is full) or
 * a download cut off removes it.
 * @param {string} service @param {{ id: string, path: string, size: number }} file
 * @param {(bytes: number) => void} progress
 */
async function keepFile(service, file, progress) {
	const s = /** @type {import('../src/lib/web/cloud/services.ts').CloudService} */ (service);
	const r = await withToken(s, cloudConfig(), store, nativeFetch, (token) =>
		clientOf(s).download(nativeFetch, token, /** @type {any} */ (file))
	);
	const dir = await keepDir(service, true);
	const name = keptName(file.id);
	const fh = await dir.getFileHandle(name, { create: true });
	// @ts-expect-error createSyncAccessHandle is in every OPFS browser's worker, not in TypeScript's DOM types
	const access = await fh.createSyncAccessHandle();
	let at = 0;
	try {
		access.truncate(0);
		const reader = /** @type {ReadableStream<Uint8Array>} */ (r.body).getReader();
		/** @type {Uint8Array[]} */
		let pending = [];
		let pendingBytes = 0;
		const flush = () => {
			if (pendingBytes === 0) return;
			const piece = new Uint8Array(pendingBytes);
			let o = 0;
			for (const p of pending) {
				piece.set(p, o);
				o += p.length;
			}
			access.write(piece, { at });
			at += piece.length;
			pending = [];
			pendingBytes = 0;
			progress(at);
		};
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			pending.push(value);
			pendingBytes += value.length;
			if (pendingBytes >= PIECE) flush();
		}
		flush();
		if (file.size > 0 && at < file.size) throw new Error('the download ended early');
		access.flush();
		access.close();
	} catch (e) {
		access.close();
		await dir.removeEntry(name).catch(() => {});
		throw e;
	}
	(keptIds.get(service) ?? (await readKeptIds(service))).add(file.id);
	return at;
}

/**
 * @typedef {{ done: number, total: number, finished: boolean, error: string | null, kind: string | null }} Keeping
 * @typedef {import('./copy.js').CopyState & { service: string }} CloudCopy
 */

/** @type {Map<string, Keeping>} a chapter's file being kept, by `<service>:<id>` */
const keeping = new Map();
/** @type {Map<string, CloudCopy>} the copy under way or last finished, per service */
const copies = new Map();

/** @param {unknown} e */
const kindOf = (e) => {
	const err = /** @type {{ name?: string, kind?: string }} */ (e);
	if (err?.name === 'SignInError') return 'signin';
	if (err?.name === 'QuotaExceededError') return 'full';
	return err?.kind ?? 'failed';
};

/** Finds every service the browser keeps, and gives each its files. */
export async function findClouds() {
	const all = await readAllKept().catch(() => []);
	for (const k of all) {
		await readKeptIds(k.service);
		clouds.give(k.service, k.files);
	}
}

/**
 * Whether the service can be read now with no window: signed in and the
 * token fresh, or renewable quietly. `signedout` and `signin` are SIGN IN
 * AGAIN; kept chapters open all the same.
 * @param {string} service
 */
async function signIn(service) {
	const k = await readKept(/** @type {any} */ (service)).catch(() => null);
	if (!k) return 'none';
	if (!k.token) return 'signedout';
	const now = Date.now();
	if (!stale(k.token, now) || renewsQuietly(k.service, k.token, now)) return 'ok';
	return 'signin';
}

/**
 * RESCAN: what the service has now. The files that went are said, and the
 * tree is the new listing; a chosen folder gone from the service keeps its
 * files listed as they were, so its chapters stay (the folder's ISN'T WHERE
 * IT WAS).
 * @param {string} service
 */
async function relist(service) {
	const s = /** @type {import('../src/lib/web/cloud/services.ts').CloudService} */ (service);
	const k = await readKept(s);
	if (!k) throw new Error(`${service}: nothing chosen`);
	const out = await withToken(s, cloudConfig(), store, nativeFetch, (token) =>
		clientOf(s).relist(nativeFetch, token, k)
	);
	const goneIds = new Set(out.gone.map((g) => g.id));
	const picks = k.picks.filter((p) => !goneIds.has(p.id));
	const chosen = k.chosen.filter((c) => !goneIds.has(c.id));
	await updateKept(s, (was) => ({ ...was, files: out.files, picks, chosen }));
	const counts = clouds.give(service, out.files);
	return { ...out, counts };
}

/** @param {any} data */
async function act(data) {
	const service = String(data.service ?? '');
	switch (data.op) {
		case 'find':
			await findClouds();
			return {};
		case 'give': {
			await readKeptIds(service);
			return { counts: clouds.give(service, data.files ?? []) };
		}
		case 'relist':
			return { relisted: await relist(service) };
		case 'keep': {
			// A chapter opened from the cloud: kept here, so it opens offline next time.
			const file = clouds.files(service).find((f) => f.id === data.file);
			if (!file) throw new Error(`${service}: no file ${data.file}`);
			const key = `${service}:${file.id}`;
			const state = { done: 0, total: file.size, finished: false, error: null, kind: null };
			keeping.set(key, state);
			try {
				await keepFile(service, file, (n) => (state.done = n));
			} catch (e) {
				state.error = String(/** @type {Error} */ (e)?.message ?? e);
				state.kind = kindOf(e);
			} finally {
				state.finished = true;
			}
			return { keeping: state };
		}
		case 'keeping':
			return { keeping: keeping.get(`${service}:${data.file}`) ?? null };
		case 'kept': {
			// Which of a list of files are kept here.
			const ids = keptIds.get(service) ?? (await readKeptIds(service));
			return { kept: /** @type {string[]} */ (data.ids ?? []).filter((id) => ids.has(id)) };
		}
		case 'copy': {
			// COPY IN: every file not kept yet, one by one.
			const ids = keptIds.get(service) ?? (await readKeptIds(service));
			const files = clouds.files(service).filter((f) => !ids.has(f.id));
			/** @type {CloudCopy} */
			const state = {
				service,
				name: service,
				total: files.length,
				done: 0,
				bytesTotal: files.reduce((n, f) => n + f.size, 0),
				bytesDone: 0,
				left: files.map((f) => ({ rel: f.path, size: f.size })),
				notCopied: [],
				full: false,
				finished: false,
				error: null
			};
			copies.set(service, state);
			void (async () => {
				for (const [i, f] of files.entries()) {
					const before = state.bytesDone;
					try {
						await keepFile(service, f, (n) => (state.bytesDone = before + n));
					} catch (e) {
						state.bytesDone = before;
						if (kindOf(e) === 'full') {
							state.full = true;
							state.notCopied = files.slice(i).map((x) => ({ rel: x.path, size: x.size }));
							state.left = [];
						} else state.error = String(/** @type {Error} */ (e)?.message ?? e);
						break;
					}
					state.done += 1;
					state.left = state.left.filter((l) => l.rel !== f.path);
				}
				state.finished = true;
			})();
			return {};
		}
		case 'undo-copy':
		case 'drop-kept': {
			// UNDO ALL, and REMOVE's "the copy is deleted": nothing kept of it stays.
			const opfs = await navigator.storage.getDirectory();
			const all = await opfs.getDirectoryHandle(KEEP_DIR, { create: true });
			await all.removeEntry(service, { recursive: true }).catch(() => {});
			keptIds.set(service, new Set());
			copies.delete(service);
			return {};
		}
		case 'forget': {
			// REMOVE: the sign-in, the picks and the copy go; nothing in the cloud is touched.
			const opfs = await navigator.storage.getDirectory();
			const all = await opfs.getDirectoryHandle(KEEP_DIR, { create: true });
			await all.removeEntry(service, { recursive: true }).catch(() => {});
			keptIds.delete(service);
			copies.delete(service);
			await forgetKept(/** @type {any} */ (service));
			clouds.forget(service);
			return {};
		}
		default:
			throw new Error(`unknown cloud message ${String(data.op)}`);
	}
}

/**
 * Answers a `tsundoku-cloud` message with a `tsundoku-cloud-done`.
 * @param {any} data @param {(m: unknown) => void} reply
 */
export async function onCloudMessage(data, reply) {
	try {
		const out = await act(data);
		reply({ type: 'tsundoku-cloud-done', id: data.id, ok: true, ...out });
	} catch (e) {
		reply({
			type: 'tsundoku-cloud-done',
			id: data.id,
			ok: false,
			error: String(/** @type {Error} */ (e)?.message ?? e),
			kind: kindOf(e)
		});
	}
}

/** What the server code asks of the services (src/lib/server/import/cloud.ts, `CloudBridge`). */
export const cloudBridge = {
	/** @param {string} service */
	state: (service) => clouds.state(service),
	/** @param {string} service */
	signIn: (service) => signIn(service),
	/** @param {string} service */
	relist: (service) => relist(service),
	/** @param {string} service */
	copy: (service) => copies.get(service) ?? null,
	/** @param {string} service */
	keptIds: async (service) => [...(keptIds.get(service) ?? (await readKeptIds(service)))],
	/**
	 * The file at a path under the service's mount, and whether it is kept here.
	 * @param {string} service @param {string} rel
	 */
	fileAt: async (service, rel) => {
		const f = clouds.files(service).find((x) => x.path === rel);
		if (!f) return null;
		const ids = keptIds.get(service) ?? (await readKeptIds(service));
		return { id: f.id, size: f.size, kept: ids.has(f.id) };
	}
};
