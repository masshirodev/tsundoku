/**
 * THIS PHONE's own downloads as LOCAL's server sees them (web/phone-files.js;
 * doc/OFFLINE.md, "Downloaded on this phone"): the app's files as a folder of
 * the server's, and the app's answers late, refused or never.
 *
 * The app is made up: it answers as LocalHost.kt does (`files`, `file-read`,
 * `file-remove`), and here a case decides when.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64 } from '../../web/engine-frame.js';
import { appCalls, phoneFiles, PHONE_ROOT } from '../../web/phone-files.js';
import { dataPaths } from '../../src/lib/server/data-dirs';

const STRIP = `${PHONE_ROOT}/Made Up (EN)/A Strip`;
const bytes = (text: string) => new TextEncoder().encode(text);

/** The app: what it keeps, and what it was asked. */
function theApp(kept: Record<string, string>) {
	const asked: string[] = [];
	const app = {
		kept,
		asked,
		refuse: '' as string,
		/** Set, each answer waits for it. */
		hold: null as Promise<void> | null,
		call: async (op: string, ...args: string[]) => {
			asked.push([op, ...args].join(' '));
			// What is true is read when it is asked, as the app reads its disk.
			const list = JSON.stringify(
				Object.entries(app.kept).map(([path, text]) => ({ path, size: text.length, at: 5 }))
			);
			if (app.hold) await app.hold;
			if (app.refuse) throw new Error(app.refuse);
			if (op === 'files') return list;
			if (op === 'file-read')
				return toBase64(bytes(app.kept[args[0]]).slice(Number(args[1]), Number(args[2])));
			delete app.kept[args[0]];
			return '1';
		}
	};
	return app;
}

let app: ReturnType<typeof theApp>;
let phone: ReturnType<typeof phoneFiles>;
beforeEach(() => {
	app = theApp({
		'Made Up (EN)/A Strip/Ch. 1.cbz': 'chapter one',
		'Made Up (EN)/A Strip/Ch. 2.cbz': 'chapter two'
	});
	phone = phoneFiles(app.call);
});

describe('the folder', () => {
	it('is the very one the server writes to on a computer', () => {
		const { library } = dataPaths({ TSUNDOKU_HOME: '/tsundoku' }, 'linux', '/');
		expect(PHONE_ROOT).toBe(`${library}/devices/tsundoku/Mihon/downloads`);
		expect(phone.owns(PHONE_ROOT)).toBe(true);
		expect(phone.owns(`${PHONE_ROOT}/../downloads/x`)).toBe(true);
		expect(phone.owns(`${PHONE_ROOT}2/x`)).toBe(false);
		expect(phone.owns('/tsundoku/library/devices/tsundoku/Mihon')).toBe(false);
	});

	it('can’t be read until the app has answered, and is never taken for empty', async () => {
		const refused = expect.objectContaining({ code: 'EACCES' });
		expect(() => phone.fs.readdirSync(PHONE_ROOT)).toThrow(refused);
		// What the server's start asks first (downloaded.ts, filesUnder): not "no such folder".
		expect(() => phone.fs.statSync(PHONE_ROOT, { throwIfNoEntry: false })).toThrow(refused);
		app.refuse = 'the app did not answer files';
		await expect(phone.refresh()).rejects.toThrow('did not answer');
		expect(() => phone.fs.readdirSync(PHONE_ROOT)).toThrow(refused);
		app.refuse = '';
		await phone.refresh();
		expect(phone.fs.readdirSync(PHONE_ROOT)).toEqual(['Made Up (EN)']);
	});

	it('empty is an answer too', async () => {
		app.kept = {};
		await phone.refresh();
		expect(phone.fs.readdirSync(PHONE_ROOT)).toEqual([]);
		expect(phone.fs.existsSync(`${STRIP}/Ch. 1.cbz`)).toBe(false);
	});

	it('lists, sizes and reads a range, asking the app for those bytes alone', async () => {
		await phone.refresh();
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 1.cbz', 'Ch. 2.cbz']);
		expect(phone.fs.statSync(`${STRIP}/Ch. 1.cbz`)!.size).toBe(11);
		app.asked.length = 0;
		const fh = await phone.fs.open(`${STRIP}/Ch. 1.cbz`);
		const into = new Uint8Array(4);
		expect(await fh.read(into, 0, 4, 8)).toMatchObject({ bytesRead: 3 });
		expect(new TextDecoder().decode(into.slice(0, 3))).toBe('one');
		expect(app.asked).toEqual(['file-read Made Up (EN)/A Strip/Ch. 1.cbz 8 11']);
		expect(String(await phone.fs.readFile(`${STRIP}/Ch. 2.cbz`, 'utf8'))).toBe('chapter two');
	});

	it('a read the app refuses is a failed read, not an empty page', async () => {
		await phone.refresh();
		app.refuse = 'the app refused file-read: ERR gone';
		await expect(phone.fs.readFile(`${STRIP}/Ch. 1.cbz`)).rejects.toMatchObject({ code: 'EIO' });
	});

	it('takes no write, and keeps what it knew when a later list doesn’t come', async () => {
		await phone.refresh();
		for (const write of [phone.fs.writeFileSync, phone.fs.mkdirSync, phone.fs.renameSync])
			expect(() => write(`${STRIP}/x`)).toThrow(expect.objectContaining({ code: 'EROFS' }));
		app.refuse = 'no';
		await expect(phone.refresh()).rejects.toThrow();
		expect(phone.fs.readdirSync(STRIP)).toHaveLength(2);
	});
});

describe('removing', () => {
	beforeEach(() => phone.refresh());

	it('is one call to the app, then the tree; twice is nothing', async () => {
		await phone.rm(`${STRIP}/Ch. 1.cbz`, { force: true });
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 2.cbz']);
		await phone.rm(`${STRIP}/Ch. 1.cbz`, { force: true });
		expect(app.asked.filter((a) => a.startsWith('file-remove'))).toEqual([
			'file-remove Made Up (EN)/A Strip/Ch. 1.cbz'
		]);
		await expect(phone.rm(`${STRIP}/Ch. 1.cbz`)).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('that the app doesn’t do leaves the chapter there', async () => {
		app.refuse = 'the app refused file-remove: ERR not removed';
		await expect(phone.rm(`${STRIP}/Ch. 1.cbz`, { force: true })).rejects.toThrow('not removed');
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 1.cbz', 'Ch. 2.cbz']);
	});

	it('never takes a folder', async () => {
		await expect(phone.rm(STRIP, { force: true })).rejects.toMatchObject({ code: 'EISDIR' });
		expect(Object.keys(app.kept)).toHaveLength(2);
	});

	it('is not undone by a list asked for before it, and answered after', async () => {
		let go = () => {};
		app.hold = new Promise((r) => (go = r));
		const late = phone.refresh();
		await vi.waitFor(() => expect(app.asked.filter((a) => a === 'files')).toHaveLength(2));
		app.hold = null;
		await phone.rm(`${STRIP}/Ch. 1.cbz`);
		go();
		await late;
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 2.cbz']);
		// It asked again rather than trusting the old one.
		expect(app.asked.filter((a) => a === 'files')).toHaveLength(3);
	});

	it('lists asked for together end at the newest', async () => {
		const first = phone.refresh();
		app.kept['Made Up (EN)/A Strip/Ch. 3.cbz'] = 'three';
		await Promise.all([first, phone.refresh()]);
		expect(phone.fs.readdirSync(STRIP)).toHaveLength(3);
	});
});

describe('one list at a time', () => {
	const lists = () => app.asked.filter((a) => a === 'files');

	it('a list asked for while an older one is out is asked after it lands, so the older never lands last', async () => {
		let go = () => {};
		app.hold = new Promise((r) => (go = r));
		const older = phone.refresh();
		// The older list is read before the chapter comes, and held.
		await vi.waitFor(() => expect(lists()).toHaveLength(1));
		app.kept['Made Up (EN)/A Strip/Ch. 3.cbz'] = 'three';
		app.hold = null;
		const newer = phone.refresh();
		go();
		await Promise.all([older, newer]);
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 1.cbz', 'Ch. 2.cbz', 'Ch. 3.cbz']);
		expect(lists()).toHaveLength(2);
	});

	it('a list the app refuses frees the one waiting behind it, which lands', async () => {
		let fail: (e: Error) => void = () => {};
		app.hold = new Promise((_, no) => (fail = no));
		const refused = phone.refresh();
		await vi.waitFor(() => expect(lists()).toHaveLength(1));
		app.hold = null;
		const next = phone.refresh();
		fail(new Error('the app did not answer files'));
		await expect(refused).rejects.toThrow('did not answer');
		await next;
		expect(phone.fs.readdirSync(STRIP)).toEqual(['Ch. 1.cbz', 'Ch. 2.cbz']);
		expect(lists()).toHaveLength(2);
	});
});

describe('the calls to the app', () => {
	it('are told apart by number, whatever order they are answered in', async () => {
		const posted: { id: number; op: string; args: string[] }[] = [];
		const calls = appCalls((m) => void posted.push(m as (typeof posted)[number]));
		const [a, b] = [calls.call('files'), calls.call('file-read', 'x', '0', '5')];
		expect(posted.map((m) => [m.op, m.args])).toEqual([
			['files', []],
			['file-read', ['x', '0', '5']]
		]);
		calls.answered({ id: posted[1].id, answer: 'second' });
		calls.answered({ id: posted[0].id, answer: 'first' });
		expect(await Promise.all([a, b])).toEqual(['first', 'second']);
	});

	it('that the app refuses, or never answers, throw', async () => {
		const posted: { id: number }[] = [];
		const calls = appCalls((m) => void posted.push(m as { id: number }), { waitMs: 20 });
		const refused = calls.call('files');
		calls.answered({ id: posted[0].id, answer: 'ERR not in the app' });
		await expect(refused).rejects.toThrow('the app refused files: ERR not in the app');
		await expect(calls.call('files')).rejects.toThrow('the app did not answer files');
		// An answer past its time is dropped.
		calls.answered({ id: posted[1].id, answer: '[]' });
	});
});
