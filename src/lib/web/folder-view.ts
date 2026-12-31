/**
 * What the screens say about the web edition's folder (doc/WEB-FOLDER.md):
 * the answer `/api/folder` gives, and the lines each screen draws from it.
 * Pure: the words are the reader's language (doc/I18N.md), asked for when a
 * line is made.
 */
import { m } from '../paraglide/messages.js';
import { bytes, num } from '../i18n/format.ts';
import type { NotRead, NotReadWhy } from '../import/folder-plan.ts';

/** Where the picked folder appears in the web edition's fs (web/mount.js, the same). */
export const MOUNT_ROOT = '/folders';

/** Why the folder cannot be read this visit (web/folder-worker.js). */
export type FolderWhy = 'ask' | 'refused' | 'moved' | 'choose' | 'reading' | 'unreadable';

export type FolderCopy = {
	name: string;
	total: number;
	done: number;
	bytesTotal: number;
	bytesDone: number;
	left: { rel: string; size: number }[];
	notCopied: { rel: string; size: number }[];
	full: boolean;
	finished: boolean;
	error: string | null;
};

export type FolderAnswer = {
	/** The library reads a folder at all. */
	present: boolean;
	name: string;
	way: 'kept' | 'pick' | 'copy' | 'files' | null;
	addedAt: number | null;
	readAt: number | null;
	series: number;
	files: number;
	bytes: number;
	notRead: NotRead[];
	/** This visit can read it now. */
	readable: boolean;
	why: FolderWhy | null;
	/** The entry asked about is a chapter in the folder. */
	inFolder: boolean;
	copy: FolderCopy | null;
};

type MountState = {
	name: string | null;
	readable: boolean;
	why: string | null;
} | null;

const WHYS: FolderWhy[] = ['ask', 'refused', 'moved', 'choose', 'reading', 'unreadable'];

/** The answer, from the library's record and the worker's mount. */
export function folderView(a: {
	record: {
		name: string;
		way: FolderAnswer['way'];
		addedAt: number;
		readAt: number | null;
		series: number;
		files: number;
		bytes: number;
		notRead: NotRead[];
	} | null;
	state: MountState;
	copy: unknown;
	inFolder: boolean;
}): FolderAnswer {
	const r = a.record;
	const mine = !!r && a.state?.name === r.name;
	const readable = mine && !!a.state?.readable;
	const why = !r
		? null
		: readable
			? null
			: mine && WHYS.includes(a.state?.why as FolderWhy)
				? (a.state!.why as FolderWhy)
				: r.way === 'pick'
					? 'choose'
					: 'reading';
	return {
		present: !!r,
		name: r?.name ?? '',
		way: r?.way ?? null,
		addedAt: r?.addedAt ?? null,
		readAt: r?.readAt ?? null,
		series: r?.series ?? 0,
		files: r?.files ?? 0,
		bytes: r?.bytes ?? 0,
		notRead: r?.notRead ?? [],
		readable,
		why,
		inFolder: a.inFolder,
		copy: (a.copy as FolderCopy | null) ?? null
	};
}

/** When the folder was last read, as the sidebar and SETTINGS say it. */
export function readWhen(readAt: number | null, now: number): string {
	if (readAt === null) return m.folder_state_never();
	const minutes = Math.floor((now - readAt) / 60_000);
	if (minutes < 1) return m.folder_state_read_now();
	if (minutes < 60) return m.folder_state_read_min({ count: minutes, n: num(minutes) });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return m.folder_state_read_hours({ count: hours, n: num(hours) });
	const days = Math.floor(hours / 24);
	return m.folder_state_read_days({ count: days, n: num(days) });
}

/**
 * The sidebar's folder row, under the shelves (handoff `web-edition-folder`,
 * Done-Desktop, Later-Desktop, Err-Moved-Desktop, Err-Refused-Desktop,
 * FF-Later-Desktop): what the folder is now, and whether RESCAN is offered.
 */
export function rowLine(f: FolderAnswer, now: number): { line: string; rescan: boolean } {
	if (f.readable) return { line: readWhen(f.readAt, now), rescan: true };
	switch (f.why) {
		case 'ask':
			return { line: m.folder_state_ask(), rescan: true };
		case 'refused':
			return { line: m.folder_state_refused(), rescan: true };
		case 'moved':
			return { line: m.folder_state_moved(), rescan: false };
		case 'choose':
			return { line: m.folder_state_choose(), rescan: false };
		default:
			return { line: m.folder_state_reading(), rescan: false };
	}
}

/**
 * A file the scan did not read, why, as the NOT READ list says it. Every why
 * has its word, those a scan no longer says included: a list an earlier scan
 * stored keeps them until the next RESCAN.
 */
export function whyLine(why: NotReadWhy): string {
	return {
		cbr: m.folder_why_cbr,
		pdf: m.folder_why_pdf,
		cb7: m.folder_why_cb7,
		broken: m.folder_why_broken,
		damaged: m.folder_why_damaged,
		locked: m.folder_why_locked,
		large: m.folder_why_large,
		unreadable: m.folder_why_unreadable,
		full: m.folder_why_full,
		backup: m.folder_why_backup,
		outside: m.folder_why_outside
	}[why]();
}

/** The scan's end: `✓ 212 SERIES · 3 FILES NOT READ`. */
export function doneLine(f: FolderAnswer): string {
	const series = m.folder_done_series({ count: f.series, n: num(f.series) });
	const n = f.notRead.length;
	return n === 0 ? series : `${series} · ${m.folder_done_not_read({ count: n, n: num(n) })}`;
}

/** Bytes as the screens say a size: format.ts' `bytes`, and 0 B for nothing. */
export const size = (n: number): string => bytes(n, { zero: '0 B' });

/**
 * Whether COPY IN is offered (the owner's decision 1): only when the folder
 * fits in what the browser grants this site, with what it already keeps.
 * A share not measured (Safari) offers nothing.
 */
export function copyFits(bytes: number, share: { quota: number; usage: number } | null): boolean {
	return !!share && share.quota > 0 && bytes <= share.quota - share.usage;
}

/** SETTINGS' FOLDER row's meta: `READ 2 HOURS AGO · 212 SERIES · 3,960 FILES · KEPT BY CHROME · ASKED ONCE A VISIT`. */
export function folderMeta(f: FolderAnswer, browser: string, now: number): string {
	const how =
		f.way === 'kept'
			? m.folder_meta_kept({ browser })
			: f.way === 'pick'
				? m.folder_meta_pick()
				: m.folder_meta_copy();
	return [
		f.readable || f.readAt !== null ? readWhen(f.readAt, now) : rowLine(f, now).line,
		m.folder_meta_series({ count: f.series, n: num(f.series) }),
		m.folder_meta_files({ count: f.files, n: num(f.files) }),
		how
	].join(' · ');
}

/** SETTINGS' NOT READ row: `2 CBR · 1 CBZ THAT ENDS EARLY · TRIED AGAIN AT EACH RESCAN`. */
export function notReadMeta(list: NotRead[]): { name: string; meta: string } {
	if (list.length === 0) return { name: m.folder_not_read_none(), meta: m.folder_not_read_all() };
	const counts = new Map<NotReadWhy, number>();
	for (const n of list) counts.set(n.why, (counts.get(n.why) ?? 0) + 1);
	const parts = [...counts].map(([why, n]) => `${num(n)} ${whyLine(why).split(' · ')[0]}`);
	return {
		name: m.folder_not_read_name({ count: list.length, n: num(list.length) }),
		meta: [...parts, m.folder_not_read_again()].join(' · ')
	};
}
