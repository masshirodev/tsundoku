/**
 * What the web edition's screens say of the cloud services
 * (src/lib/web/cloud/view.ts; doc/WEB-CLOUD.md), and the callback address
 * that answers a sign-in before the app starts (callback.ts): the sidebar's
 * row in each state, SETTINGS' lines, the scan's end, which way a device
 * keeps the files by default, and a popup's answer and a redirect's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import {
	browseDetail,
	browseTotal,
	choosable,
	copyFits,
	cloudRowLine,
	defaultWay,
	doneDetail,
	downloadLine,
	keptLines,
	lastsLine,
	pickedLines,
	seesLine,
	signedLine,
	type CloudAnswer
} from '$lib/web/cloud/view';
import {
	OAUTH_CHANNEL,
	RETURNED_KEY,
	SIGNIN_KEY,
	answerCallback,
	type Pending
} from '$lib/web/cloud/callback';

const answer = (o: Partial<CloudAnswer> = {}): CloudAnswer => ({
	service: 'drive',
	offered: true,
	present: true,
	account: 'reader@example.com',
	way: 'cloud',
	picked: { files: 46, folders: ['Series A', 'Series B', 'Series C', 'Series D'] },
	addedAt: 0,
	readAt: null,
	series: 38,
	files: 46,
	bytes: 4.2e9,
	notRead: [],
	gone: [],
	missing: [],
	signIn: 'ok',
	kept: 3,
	copy: null,
	...o
});

afterEach(() => overwriteGetLocale(() => 'en'));

describe('the sidebar’s row', () => {
	it('says what stops a service first: a folder missing, files gone, a sign-in', () => {
		const now = 10 * 60_000;
		expect(cloudRowLine(answer({ missing: ['/Comics'] }), now)).toEqual({
			line: '○ /Comics NOT FOUND',
			rescan: false
		});
		expect(cloudRowLine(answer({ gone: [{ path: 'a', why: 'gone' }] }), now).line).toBe(
			'○ 1 FILE GONE · SHOW'
		);
		expect(cloudRowLine(answer({ signIn: 'signin' }), now)).toEqual({
			line: '○ SIGN IN AGAIN · ASKED ON THE NEXT ▶',
			rescan: false
		});
		expect(cloudRowLine(answer({ signIn: 'signedout' }), now).rescan).toBe(false);
		expect(cloudRowLine(answer({ readAt: now - 2 * 60_000 }), now).rescan).toBe(true);
		// Picked, its first scan still under way.
		expect(cloudRowLine(answer(), now)).toEqual({ line: 'READING…', rescan: false });
	});
});

describe('what each service says', () => {
	it('says what a service sees, long and short', () => {
		expect(seesLine('drive')).toMatch(/ONLY THE FILES YOU PICK/);
		expect(seesLine('drive', true)).toBe('ONLY THE FILES YOU PICK');
		expect(seesLine('dropbox')).toMatch(/READ ONLY/);
		expect(seesLine('onedrive', true)).toMatch(/READ ONLY/);
	});

	it('says how long each sign-in lasts', () => {
		expect(lastsLine('drive')).toMatch(/^AN HOUR AT A TIME .*GOOGLE/);
		expect(lastsLine('onedrive')).toMatch(/^A DAY AT A TIME .*MICROSOFT/);
		expect(lastsLine('dropbox')).toBe('UNTIL YOU SIGN OUT OR REMOVE IT');
		expect(signedLine(answer())).toMatch(/AN HOUR AT A TIME/);
		expect(signedLine(answer({ service: 'onedrive' }))).toMatch(/A DAY AT A TIME/);
		expect(signedLine(answer({ service: 'dropbox' }))).toMatch(/UNTIL SIGNED OUT/);
		expect(signedLine(answer({ signIn: 'signedout' }))).toMatch(/^SIGNED OUT/);
		expect(signedLine(answer({ signIn: 'signin' }))).toMatch(/RAN OUT/);
	});

	it('says what was picked: Drive’s files by folder, the others’ folders', () => {
		expect(pickedLines(answer())).toEqual({
			name: '46 files in 4 folders',
			meta: 'FROM SERIES A, SERIES B, SERIES C · 38 SERIES'
		});
		expect(pickedLines(answer({ picked: { files: 1, folders: [] }, series: 1 })).name).toBe(
			'1 file'
		);
		expect(
			pickedLines(
				answer({ service: 'dropbox', picked: { files: 0, folders: ['/Comics', '/Manga'] } })
			)
		).toEqual({ name: '2 folders', meta: 'COMICS · MANGA · 38 SERIES' });
	});

	it('says how the files are kept', () => {
		const now = 3 * 3600_000;
		const copy = keptLines(
			answer({ way: 'copy', readAt: now - 2 * 3600_000 }),
			{ quota: 10e9, usage: 0 },
			now
		);
		expect(copy.name).toBe('Copied into this browser');
		expect(copy.meta).toMatch(/^4\.2 GB OF ABOUT 10 GB · /);
		expect(keptLines(answer({ way: 'copy' }), null, now).meta).toMatch(/^4\.2 GB · /);
		const cloud = keptLines(answer(), null, now);
		expect(cloud.name).toBe('Read from Google Drive');
		expect(cloud.meta).toMatch(/^EACH CHAPTER WHEN OPENED · 3 KEPT/);
	});

	it('says where the scan read from', () => {
		expect(doneDetail(answer())).toBe('FROM GOOGLE DRIVE · READ FROM THE CLOUD · 4.2 GB');
		expect(doneDetail(answer({ way: 'copy', service: 'dropbox' }))).toBe(
			'FROM DROPBOX · COPIED INTO THIS BROWSER · 4.2 GB'
		);
	});

	it('counts the download over the reader in the total’s unit, as every pair is', () => {
		const tail = ' · THE CHAPTER OPENS ONCE IT’S HERE';
		expect(downloadLine(14e6, 38e6)).toBe(`14 OF 38 MB${tail}`);
		expect(downloadLine(0, 38e6)).toBe(`0 OF 38 MB${tail}`);
		// A part in a smaller unit than the total's is cut to the total's.
		expect(downloadLine(950e3, 38e6)).toBe(`0.9 OF 38 MB${tail}`);
		// Just under the total is not the total.
		expect(downloadLine(37.96e6, 38e6)).toBe(`37.9 OF 38 MB${tail}`);
		// A file that grew since it was listed: all of it reads as the total.
		expect(downloadLine(38.2e6, 38e6)).toBe(`38 OF 38 MB${tail}`);
		// A size not listed reads as it always has.
		expect(downloadLine(14e6, 0)).toBe(`14 MB OF 0 B${tail}`);
	});

	it('counts the download in the reader’s language', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(downloadLine(950e3, 38e6)).toBe('0,9 DE 38 MB · O CAPÍTULO ABRE ASSIM QUE CHEGAR');
	});
});

describe('which way the files are kept by default', () => {
	const share = { quota: 10e9, usage: 1e9 };
	it('copies in on a touch device only when it fits, reads from the cloud otherwise', () => {
		expect(copyFits(9e9, share)).toBe(true);
		expect(copyFits(9.5e9, share)).toBe(false);
		expect(copyFits(1, null)).toBe(false);
		expect(copyFits(1, { quota: 0, usage: 0 })).toBe(false);
		expect(defaultWay(true, 1e9, share)).toBe('copy');
		expect(defaultWay(true, 20e9, share)).toBe('cloud');
		expect(defaultWay(false, 1e9, share)).toBe('cloud');
	});
});

/** A window at the callback address, with storage and a channel that keep what they're given. */
function at(href: string, pending?: Partial<Pending>, opts: { closes?: boolean } = {}) {
	const storage = new Map<string, string>();
	const state = new URL(href).searchParams.get('state') ?? 'st';
	if (pending)
		storage.set(
			`${SIGNIN_KEY}${state}`,
			JSON.stringify({
				service: 'dropbox',
				mode: 'redirect',
				verifier: 'v',
				back: '/series/3',
				quiet: false,
				at: 0,
				...pending
			})
		);
	const posted: unknown[] = [];
	let timer: (() => void) | null = null;
	const win = {
		location: {
			href,
			pathname: new URL(href).pathname,
			replaced: null as string | null,
			replace(u: string) {
				this.replaced = u;
			}
		},
		localStorage: {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => void storage.set(k, v)
		},
		closed: false,
		close() {
			if (opts.closes !== false) this.closed = true;
		},
		BroadcastChannel: class {
			constructor(readonly name: string) {}
			postMessage(m: unknown) {
				posted.push({ channel: this.name, m });
			}
			close() {}
		} as unknown as typeof BroadcastChannel,
		setTimeout(f: () => void) {
			timer = f;
		}
	};
	return { win, storage, posted, tick: () => timer?.() };
}

describe('the callback address', () => {
	it('does nothing anywhere else', () => {
		expect(answerCallback(at('https://r.example/series/3').win)).toBe(false);
	});

	it('sends a callback no sign-in here began to the library', () => {
		const w = at('https://r.example/oauth/callback?code=c&state=unknown');
		expect(answerCallback(w.win)).toBe(true);
		expect(w.win.location.replaced).toBe('/');
	});

	it('keeps a redirect’s answer and goes back where the reader was', () => {
		const href = 'https://r.example/oauth/callback?code=c&state=st';
		const w = at(href, { mode: 'redirect' });
		expect(answerCallback(w.win)).toBe(true);
		expect(JSON.parse(w.storage.get(RETURNED_KEY)!)).toEqual({ state: 'st', href });
		expect(w.win.location.replaced).toBe('/series/3');
		expect(w.posted).toEqual([]);
	});

	it('hands a popup’s answer to the tab that opened it, and closes', () => {
		const href = 'https://r.example/oauth/callback#state=st&access_token=t';
		const w = at(href, { mode: 'popup', service: 'drive' });
		w.storage.set(
			`${SIGNIN_KEY}st`,
			JSON.stringify({ mode: 'popup', back: '/', service: 'drive' })
		);
		expect(answerCallback(w.win)).toBe(true);
		expect(w.posted).toEqual([{ channel: OAUTH_CHANNEL, m: { state: 'st', href } }]);
		expect(w.win.closed).toBe(true);
		w.tick();
		expect(w.storage.has(RETURNED_KEY)).toBe(false);
	});

	it('goes on as a redirect when the browser won’t close the window', () => {
		const w = at(
			'https://r.example/oauth/callback?code=c&state=st',
			{ mode: 'popup' },
			{ closes: false }
		);
		answerCallback(w.win);
		w.tick();
		expect(w.storage.has(RETURNED_KEY)).toBe(true);
		expect(w.win.location.replaced).toBe('/series/3');
	});

	it('takes an unreadable record as none', () => {
		const w = at('https://r.example/oauth/callback?code=c&state=st');
		w.storage.set(`${SIGNIN_KEY}st`, '{not json');
		expect(answerCallback(w.win)).toBe(true);
		expect(w.win.location.replaced).toBe('/');
	});
});

describe('the browse screen’s words', () => {
	const e = (name: string, o: { folder?: boolean; size?: number } = {}) => ({
		id: name,
		name,
		folder: o.folder ?? false,
		path: `/${name}`,
		size: o.size ?? 0,
		mtime: 0
	});

	it('says a folder plainly until listed, then what it holds', () => {
		const f = e('Manga', { folder: true });
		expect(browseDetail(f)).toBe('FOLDER');
		expect(browseDetail(f, 'listing')).toBe('FOLDER · LISTING…');
		expect(browseDetail(f, { files: 120, folders: 24, bytes: 31e9 })).toBe(
			'FOLDER · 24 FOLDERS INSIDE · 31 GB'
		);
		expect(browseDetail(f, { files: 1, folders: 0, bytes: 3e8 })).toBe('FOLDER · 1 FILE · 300 MB');
	});

	it('says a file’s kind and size, or why it isn’t read', () => {
		expect(browseDetail(e('v01.cbz', { size: 64e6 }))).toBe('CBZ · 64 MB');
		expect(browseDetail(e('app.mihon.tachibk'))).toBe('MIHON BACKUP · NOT READ IN THE BROWSER YET');
		expect(choosable(e('v01.epub'))).toBe(true);
		expect(choosable(e('app.mihon.tachibk'))).toBe(false);
		// A CBR, a 7z, a tar and a PDF read as a CBZ does: chosen, and said by their own name.
		for (const name of ['old.cbr', 'old.RAR', 'v02.cb7', 'v03.7z', 'v04.cbt', 'scan.pdf'])
			expect(choosable(e(name))).toBe(true);
		expect(browseDetail(e('scan.pdf', { size: 9e6 }))).toBe('PDF · 9 MB');
		expect(browseDetail(e('old.cbr', { size: 30e6 }))).toBe('CBR · 30 MB');
		expect(browseDetail(e('v02.cb7', { size: 64e6 }))).toBe('CB7 · 64 MB');
		expect(choosable(e('Any', { folder: true }))).toBe(true);
	});

	it('totals the foot', () => {
		expect(browseTotal(0, 0, 0)).toBe('NOTHING CHOSEN YET');
		expect(browseTotal(2, 0, 34.4e9)).toBe('2 FOLDERS · 34.4 GB');
		expect(browseTotal(1, 1, 120e6)).toBe('1 FOLDER · 1 FILE · 120 MB');
		expect(browseTotal(0, 3, 1e6)).toBe('3 FILES · 1 MB');
	});

	it('says files chosen on their own as files in SETTINGS', () => {
		const a = answer({ service: 'dropbox', picked: { files: 2, folders: [] }, series: 2 });
		expect(pickedLines(a).name).toBe('2 files');
		const b = answer({ service: 'onedrive', picked: { files: 9, folders: ['/Books/Manga'] } });
		expect(pickedLines(b)).toEqual({ name: '1 folder', meta: 'BOOKS/MANGA · 38 SERIES' });
	});
});
