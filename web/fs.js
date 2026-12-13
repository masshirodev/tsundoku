// The web edition's `node:fs` (doc/WEB-EDITION.md, "Files"): the calls the
// server code makes, on a SQLite table in the browser's own storage
// (web/fs-store.js), with a large file's bytes beside it (web/kept-files.js),
// and, under `/folders/`, on the folder the reader picked
// (web/mount.js, read-only; doc/WEB-FOLDER.md). The stand-in plugin
// (web/node-stubs.js) takes every name exported here as the real call and
// stubs the rest of `node:fs`, each throwing "not in the web edition" when
// called.
import Database from './sqlite.js';
import { createFs } from './fs-store.js';
import { mounts } from './mount.js';
import { clouds } from './cloud-worker.js';
import { createKept } from './kept-files.js';
import { appCalls, phoneFiles, PHONE_ROOT } from './phone-files.js';

/** The files' own database, beside the library's in the same OPFS pool. */
export const FILES_DATABASE = '/tsundoku-files.sqlite';

// Opened on first use: the server worker opens the pool (ready()) before any
// server code runs, so the first file call finds it open.
const store = createFs(() => new Database(FILES_DATABASE), {
	kept: createKept(() => navigator.storage.getDirectory())
});

/** What a visit that ended midway left, put right: once, before the server starts (web/worker.js). */
export const tidyFiles = store.tidy;

/**
 * A call answered by the mount for a path under `/folders/`, by the store
 * for any other. A call naming two paths (rename, copy) under the mount
 * either way is a write to the folder, which the mount refuses.
 * @param {(...a: any[]) => any} inStore @param {(...a: any[]) => any} inMount @param {boolean} [two]
 */
const either =
	(inStore, inMount, two = false) =>
	(/** @type {any[]} */ ...args) =>
		m.owns(args[0]) || (two && m.owns(args[1])) ? inMount(...args) : inStore(...args);

/**
 * THIS PHONE's own downloads, inside the app only: `usePhone` (web/worker.js)
 * gives them, before the server starts.
 * @type {ReturnType<typeof phoneFiles> | null}
 */
let phone = null;

/**
 * Inside the app (LOCAL): the folder its downloads are in becomes the app's
 * (web/phone-files.js). The folder above it is the table's, so it is made there
 * too, or a listing of that one would not name it.
 * @param {(message: object) => void} post how a call reaches the tab
 */
export function usePhone(post) {
	const calls = appCalls(post);
	phone = phoneFiles(calls.call);
	store.mkdirSync(PHONE_ROOT, { recursive: true });
	return { ...calls, refresh: phone.refresh };
}

const folder = mounts.fs;
const cloud = clouds.fs;
const byApp = (/** @type {unknown} */ p) => phone !== null && phone.owns(p);

/**
 * The mounts as one, each answering for its own paths: the picked folder's
 * (`/folders/`), the cloud's (`/cloud/`; doc/WEB-CLOUD.md, "The mount") and,
 * inside the app, the phone's own downloads (web/phone-files.js).
 * @type {typeof folder}
 */
const m = new Proxy(folder, {
	get(target, key) {
		const f = /** @type {any} */ (target)[key];
		const c = /** @type {any} */ (cloud)[key];
		if (key === 'owns')
			return (/** @type {unknown} */ p) => target.owns(p) || cloud.owns(p) || byApp(p);
		if (typeof f !== 'function') return f;
		return (/** @type {any[]} */ ...args) =>
			byApp(args[0]) || byApp(args[1])
				? /** @type {any} */ (phone).fs[key](...args)
				: cloud.owns(args[0]) || (cloud.owns(args[1]) && key !== 'owns')
					? c(...args)
					: f(...args);
	}
});

export const existsSync = either(store.existsSync, m.existsSync);
export const mkdirSync = either(store.mkdirSync, m.mkdirSync);
export const writeFileSync = either(store.writeFileSync, m.writeFileSync);
export const appendFileSync = either(store.appendFileSync, m.appendFileSync);
export const readFileSync = either(store.readFileSync, m.readFileSync);
export const renameSync = either(store.renameSync, m.renameSync, true);
export const rmSync = either(store.rmSync, m.rmSync);
export const rmdirSync = either(store.rmdirSync, m.rmdirSync);
export const unlinkSync = either(store.unlinkSync, m.unlinkSync);
export const readdirSync = either(store.readdirSync, m.readdirSync);
export const statSync = either(store.statSync, m.statSync);
export const lstatSync = either(store.lstatSync, m.statSync);
export const copyFileSync = either(store.copyFileSync, m.copyFileSync, true);
export const cpSync = either(store.cpSync, m.cpSync, true);
export const statfsSync = store.statfsSync;
export const createReadStream = either(store.createReadStream, m.createReadStream);

/** @param {(...a: any[]) => any} fn */
const later =
	(fn) =>
	async (/** @type {any[]} */ ...args) =>
		fn(...args);

const sp = store.promises;
export const promises = {
	stat: either(sp.stat, later(m.statSync)),
	lstat: either(sp.lstat, later(m.statSync)),
	readFile: either(sp.readFile, m.readFile),
	readdir: either(sp.readdir, later(m.readdirSync)),
	mkdir: either(sp.mkdir, later(m.mkdirSync)),
	writeFile: either(sp.writeFile, later(m.writeFileSync)),
	appendFile: either(sp.appendFile, later(m.appendFileSync)),
	// The one write a mount takes: the app removes a chapter of its own when asked.
	rm: either(sp.rm, async (/** @type {any[]} */ ...args) =>
		phone && byApp(args[0]) ? phone.rm(args[0], args[1]) : m.rmSync(...args)
	),
	rmdir: either(sp.rmdir, later(m.rmdirSync)),
	rename: either(sp.rename, later(m.renameSync), true),
	unlink: either(sp.unlink, later(m.unlinkSync)),
	copyFile: either(sp.copyFile, later(m.copyFileSync), true),
	cp: either(sp.cp, later(m.cpSync), true),
	access: either(sp.access, async (/** @type {unknown} */ p) => {
		if (!m.existsSync(p)) m.statSync(p);
	}),
	open: either(sp.open, m.open)
};
