/**
 * What the web edition's screens say of the picked folder
 * (src/lib/web/folder-view.ts, src/lib/web/folder.ts' `wayHere`;
 * doc/WEB-FOLDER.md): the answer made from the record and the mount, every
 * state of the sidebar's row, the scan's end, COPY IN's fit, and which way a
 * browser opens a folder, decided by what it has.
 */
import { describe, expect, it } from 'vitest';
import {
	MOUNT_ROOT,
	copyFits,
	doneLine,
	folderMeta,
	folderView,
	notReadMeta,
	readWhen,
	rowLine,
	size,
	whyLine,
	type FolderAnswer
} from '$lib/web/folder-view';
import { wayHere } from '$lib/web/folder';
import type { NotReadWhy } from '$lib/import/folder-plan';
import { MOUNT_ROOT as WEB_MOUNT_ROOT } from '../../web/mount.js';

const record = {
	name: 'Comics',
	way: 'kept' as const,
	addedAt: 0,
	readAt: 1_000,
	series: 212,
	files: 3960,
	bytes: 6_200_000_000,
	notRead: [
		{ path: 'A/v01.cbr', why: 'cbr' as const },
		{ path: 'A/v02.cbr', why: 'cbr' as const },
		{ path: 'B/097.cbz', why: 'broken' as const }
	]
};

const view = (over: Partial<Parameters<typeof folderView>[0]> = {}): FolderAnswer =>
	folderView({
		record,
		state: { name: 'Comics', readable: true, why: null },
		copy: null,
		inFolder: false,
		...over
	});

describe('the folder’s answer', () => {
	it('mounts where the server worker mounts it', () => {
		expect(MOUNT_ROOT).toBe(WEB_MOUNT_ROOT);
	});

	it('is readable only when the mount is this folder and can read it', () => {
		expect(view()).toMatchObject({ present: true, readable: true, why: null });
		expect(view({ state: { name: 'Comics', readable: false, why: 'ask' } })).toMatchObject({
			readable: false,
			why: 'ask'
		});
		// The worker still holds another folder (a CHANGE on its way): not this one's.
		expect(view({ state: { name: 'Other', readable: true, why: null } })).toMatchObject({
			readable: false,
			why: 'reading'
		});
		// No word from a worker yet: a folder read each visit has to be chosen again.
		expect(view({ state: null, record: { ...record, way: 'pick' } }).why).toBe('choose');
		expect(view({ record: null })).toMatchObject({ present: false, why: null, readable: false });
	});

	it('every why the worker can give is passed on, and an unknown one is not', () => {
		for (const why of ['ask', 'refused', 'moved', 'choose', 'reading', 'unreadable'] as const)
			expect(view({ state: { name: 'Comics', readable: false, why } }).why).toBe(why);
		expect(view({ state: { name: 'Comics', readable: false, why: 'gibberish' } }).why).toBe(
			'reading'
		);
	});
});

describe('the sidebar’s folder row', () => {
	const now = 1_000 + 2 * 3_600_000;
	it('says when it was read, and offers RESCAN, while the folder can be read', () => {
		expect(rowLine(view(), now)).toEqual({ line: 'READ 2 HOURS AGO', rescan: true });
		expect(readWhen(1_000, 1_000 + 30_000)).toBe('READ JUST NOW');
		expect(readWhen(1_000, 1_000 + 60_000)).toBe('READ 1 MIN AGO');
		expect(readWhen(1_000, 1_000 + 3_600_000)).toBe('READ 1 HOUR AGO');
		expect(readWhen(1_000, 1_000 + 3 * 86_400_000)).toBe('READ 3 DAYS AGO');
		expect(readWhen(null, 0)).toBe('NOT READ YET');
	});

	it('says each state a later visit can be in', () => {
		const line = (why: string) =>
			rowLine(view({ state: { name: 'Comics', readable: false, why } }), now);
		expect(line('ask')).toEqual({ line: '○ ASKED ON THE FIRST ▶ OF A VISIT', rescan: true });
		expect(line('refused')).toEqual({ line: '○ NOT ALLOWED THIS VISIT', rescan: true });
		expect(line('moved')).toEqual({ line: '○ NOT FOUND · CHOOSE IT AGAIN', rescan: false });
		expect(line('choose')).toEqual({ line: '○ CHOOSE IT AGAIN TO READ', rescan: false });
		expect(line('reading')).toEqual({ line: 'READING THE FOLDER…', rescan: false });
	});
});

describe('the scan’s end and NOT READ', () => {
	it('counts the series and the files not read', () => {
		expect(doneLine(view())).toBe('✓ 212 SERIES · 3 FILES NOT READ');
		expect(doneLine(view({ record: { ...record, series: 1, notRead: [record.notRead[0]] } }))).toBe(
			'✓ 1 SERIES · 1 FILE NOT READ'
		);
		expect(doneLine(view({ record: { ...record, notRead: [] } }))).toBe('✓ 212 SERIES');
	});

	it('SETTINGS’ NOT READ row counts them by why, or says every file was read', () => {
		expect(notReadMeta(record.notRead)).toEqual({
			name: '3 files',
			meta: '2 CBR · 1 THE ARCHIVE ENDS EARLY · TRIED AGAIN AT EACH RESCAN'
		});
		expect(notReadMeta([])).toEqual({ name: 'None', meta: 'EVERY FILE CHOSEN WAS READ' });
		expect(
			notReadMeta([
				{ path: 'A/v01.cb7', why: 'locked' },
				{ path: 'A/v02.cb7', why: 'large' },
				{ path: 'Mihon/local/x.cb7', why: 'outside' }
			]).meta
		).toBe(
			'1 LOCKED WITH A PASSWORD · 1 TOO LARGE TO OPEN · 1 IN MIHON’S FOLDER, OUTSIDE ITS DOWNLOADS · TRIED AGAIN AT EACH RESCAN'
		);
	});

	it('has a word for every why, those only a stored list still holds included', () => {
		// Every value of the type: one missing here doesn't compile.
		const all: Record<NotReadWhy, true> = {
			cbr: true,
			pdf: true,
			cb7: true,
			broken: true,
			damaged: true,
			locked: true,
			large: true,
			unreadable: true,
			full: true,
			backup: true,
			outside: true
		};
		const every = Object.keys(all) as NotReadWhy[];
		const words = every.map((why) => whyLine(why));
		expect(new Set(words).size).toBe(every.length);
		// A CBR, a 7z or a PDF an earlier scan stored as not read is read at the next one.
		expect(whyLine('cbr')).toBe('CBR · READ FROM THE NEXT RESCAN');
		expect(whyLine('cb7')).toBe('7Z · READ FROM THE NEXT RESCAN');
		expect(whyLine('pdf')).toBe('PDF · READ FROM THE NEXT RESCAN');
		// A PDF is no archive: one that doesn't open says so in its own words.
		expect(whyLine('damaged')).toBe('THE PDF DOESN’T OPEN WHOLE · COPY IT AGAIN');
		// A file that couldn't be read just now is not called damaged: a RESCAN tries again.
		expect(whyLine('unreadable')).toBe('COULDN’T BE READ JUST NOW · RESCAN TO TRY AGAIN');
		// Nor is one whose pages the storage had no room for: it reads once there is room.
		expect(whyLine('full')).toBe('NO ROOM LEFT TO KEEP ITS PAGES · FREE SOME SPACE, THEN RESCAN');
	});

	it('SETTINGS’ FOLDER row says how this browser reads it', () => {
		const now = 1_000 + 2 * 3_600_000;
		expect(folderMeta(view(), 'CHROME', now)).toBe(
			'READ 2 HOURS AGO · 212 SERIES · 3,960 FILES · KEPT BY CHROME · ASKED ONCE A VISIT'
		);
		expect(folderMeta(view({ record: { ...record, way: 'pick' } }), 'FIREFOX', now)).toContain(
			'CHOSEN AGAIN EACH VISIT'
		);
	});
});

describe('COPY IN', () => {
	it('is offered only when the folder fits in what the browser grants, with what it keeps', () => {
		const gb = 1_000_000_000;
		expect(copyFits(6.2 * gb, { quota: 10 * gb, usage: 0 })).toBe(true);
		expect(copyFits(6.2 * gb, { quota: 10 * gb, usage: 3.8 * gb })).toBe(true);
		expect(copyFits(6.2 * gb, { quota: 10 * gb, usage: 3.9 * gb })).toBe(false);
		expect(copyFits(11 * gb, { quota: 10 * gb, usage: 0 })).toBe(false);
		// Not measured (Safari): nothing offered.
		expect(copyFits(1, null)).toBe(false);
		expect(copyFits(1, { quota: 0, usage: 0 })).toBe(false);
	});

	it('says sizes as the boards do', () => {
		expect(size(6_200_000_000)).toBe('6.2 GB');
		expect(size(84_000_000)).toBe('84 MB');
		expect(size(512)).toBe('512 B');
		expect(size(10_000_000_000)).toBe('10 GB');
	});
});

describe('which way a browser opens a folder', () => {
	const media = (touch: boolean) => (q: string) => ({
		matches: touch && q === '(pointer: coarse) and (hover: none)'
	});
	it('by what it has, never by its name', () => {
		expect(wayHere({ showDirectoryPicker: () => {}, matchMedia: media(false) })).toBe('kept');
		// Firefox, and Safari by the same rule: no picker.
		expect(wayHere({ matchMedia: media(false) })).toBe('pick');
		// A phone or a tablet picks files, picker or not.
		expect(wayHere({ matchMedia: media(true) })).toBe('files');
		expect(wayHere({ showDirectoryPicker: () => {}, matchMedia: media(true) })).toBe('files');
	});
});
