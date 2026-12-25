/**
 * What the screens say about the web edition's cloud storage
 * (doc/WEB-CLOUD.md): the answer `/api/cloud` gives, and the lines each
 * screen draws from it. Pure: the words are the reader's language
 * (doc/I18N.md), asked for when a line is made.
 */
import { m } from '../../paraglide/messages.js';
import { bytesOf, num } from '../../i18n/format.ts';
import { notReadByName, type NotRead } from '../../import/folder-plan.ts';
import { readWhen, size, whyLine } from '../folder-view.ts';
import type { BrowseEntry, FolderCount } from './browse.ts';
import { READS } from './files.ts';
import { COMPANY, RENEWS, SERVICE_NAME, type CloudService } from './services.ts';

export type CloudCopy = {
	service: string;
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

/** Whether the service can be read now with no window (web/cloud-worker.js, `signIn`). */
export type SignInNow = 'ok' | 'signin' | 'signedout' | 'none';

/** One service, as `/api/cloud` answers for the screens. */
export type CloudAnswer = {
	service: CloudService;
	/** The build has the service's OAuth app: offered at all. */
	offered: boolean;
	/** The library reads it. */
	present: boolean;
	account: string;
	way: 'cloud' | 'copy' | null;
	picked: { files: number; folders: string[] };
	addedAt: number | null;
	readAt: number | null;
	series: number;
	files: number;
	bytes: number;
	notRead: NotRead[];
	gone: { path: string; why: 'gone' }[];
	missing: string[];
	signIn: SignInNow;
	/** Files kept in this browser: copied in, or opened once. */
	kept: number;
	copy: CloudCopy | null;
};

/** A chapter's file in a service, as the ▶ asks after it. */
export type CloudEntry = {
	service: CloudService;
	/** Null when the service's listing no longer has it (gone at a RESCAN). */
	id: string | null;
	size: number;
	kept: boolean;
	signIn: SignInNow;
} | null;

export const nameOf = (s: CloudService): string => SERVICE_NAME[s];
export const upperName = (s: CloudService): string => SERVICE_NAME[s].toUpperCase();
export const companyOf = (s: CloudService): string => COMPANY[s].toUpperCase();

/** What a service lets tsundoku see, in GET STARTED's row (Main, Start-Phone). */
export function seesLine(s: CloudService, short = false): string {
	if (s === 'drive') return short ? m.cloud_sees_drive_short() : m.cloud_sees_drive();
	return short ? m.cloud_sees_browse_short() : m.cloud_sees_browse();
}

/** How long the sign-in lasts, as the sign-in sheet and SETTINGS say it (note n5). */
export function lastsLine(s: CloudService): string {
	switch (RENEWS[s]) {
		case 'hourly':
			return m.cloud_lasts_hourly({ company: companyOf(s) });
		case 'daily':
			return m.cloud_lasts_daily({ company: companyOf(s) });
		default:
			return m.cloud_lasts_kept();
	}
}

/**
 * The sidebar's row of a service, under the shelves (Settings-Desktop,
 * Later-SignIn-Desktop, Err-Gone-Desktop): when it was read and RESCAN, or
 * what stops it.
 */
export function cloudRowLine(a: CloudAnswer, now: number): { line: string; rescan: boolean } {
	if (a.missing.length > 0)
		return { line: m.cloud_row_missing({ path: a.missing[0]! }), rescan: false };
	if (a.gone.length > 0)
		return {
			line: m.cloud_row_gone({ count: a.gone.length, n: num(a.gone.length) }),
			rescan: false
		};
	if (a.signIn === 'signin' || a.signIn === 'signedout')
		return { line: m.cloud_row_sign_in(), rescan: false };
	if (a.readAt === null) return { line: m.cloud_row_reading(), rescan: false };
	return { line: readWhen(a.readAt, now), rescan: true };
}

/** SETTINGS' account line: `SIGNED IN · AN HOUR AT A TIME, RENEWED QUIETLY`. */
export function signedLine(a: CloudAnswer): string {
	if (a.signIn === 'signedout') return m.cloud_signed_out();
	if (a.signIn === 'signin') return m.cloud_signed_ran_out();
	switch (RENEWS[a.service]) {
		case 'hourly':
			return m.cloud_signed_hourly();
		case 'daily':
			return m.cloud_signed_daily();
		default:
			return m.cloud_signed_kept();
	}
}

/** SETTINGS' PICKED row: `46 files in 4 folders` and `FROM A, B, C · 38 SERIES`. */
export function pickedLines(a: CloudAnswer): { name: string; meta: string } {
	const folders = a.picked.folders;
	const series = m.folder_meta_series({ count: a.series, n: num(a.series) });
	if (a.service === 'drive') {
		const files = a.picked.files;
		const name =
			folders.length > 1
				? m.cloud_picked_files_in({ count: files, n: num(files), folders: num(folders.length) })
				: m.cloud_picked_files({ count: files, n: num(files) });
		const from =
			folders.length > 0
				? m.cloud_picked_from({ names: folders.slice(0, 3).join(', ').toUpperCase() })
				: '';
		return { name, meta: [from, series].filter(Boolean).join(' · ') };
	}
	// Files chosen on their own, and none of their folders: said as files.
	return {
		name:
			folders.length > 0
				? m.cloud_picked_folders({ count: folders.length, n: num(folders.length) })
				: m.cloud_picked_files({ count: a.picked.files, n: num(a.picked.files) }),
		meta: [...folders.slice(0, 3).map((f) => f.replace(/^\//, '').toUpperCase()), series].join(
			' · '
		)
	};
}

/** SETTINGS' KEPT row: `Copied into this browser` · `4.2 GB OF ABOUT 10 GB · READ 2 HOURS AGO`. */
export function keptLines(
	a: CloudAnswer,
	share: { quota: number; usage: number } | null,
	now: number
): { name: string; meta: string } {
	const when = readWhen(a.readAt, now);
	if (a.way === 'copy')
		return {
			name: m.cloud_kept_copy(),
			meta: [
				share ? m.cloud_kept_of({ size: size(a.bytes), quota: size(share.quota) }) : size(a.bytes),
				when
			].join(' · ')
		};
	return {
		name: m.cloud_kept_cloud({ name: nameOf(a.service) }),
		meta: [m.cloud_kept_each({ count: a.kept, n: num(a.kept) }), when].join(' · ')
	};
}

/** The scan's end, a service's: `FROM GOOGLE DRIVE · COPIED INTO THIS BROWSER · 4.2 GB`. */
export function doneDetail(a: CloudAnswer): string {
	return [
		m.cloud_done_from({ name: upperName(a.service) }),
		a.way === 'copy' ? m.cloud_done_copied() : m.cloud_done_cloud(),
		size(a.bytes)
	].join(' · ');
}

/** Whether a copy of `bytes` fits the browser's share (the folder's rule, owner's answer 3). */
export function copyFits(bytes: number, share: { quota: number; usage: number } | null): boolean {
	return !!share && share.quota > 0 && bytes <= share.quota - share.usage;
}

/**
 * How a service is kept by default (owner's answer 3): COPY IN on a phone or
 * a tablet, only when it fits the share; READ FROM THE CLOUD on a computer.
 */
export function defaultWay(
	touch: boolean,
	bytes: number,
	share: { quota: number; usage: number } | null
): 'copy' | 'cloud' {
	return touch && copyFits(bytes, share) ? 'copy' : 'cloud';
}

/**
 * The download's line over the reader (Later-Open): `14 OF 38 MB`, the part
 * in the total's unit as every pair is (`bytesOf`), so all of it reads as the
 * total. A total not listed (0) reads `14 MB OF 0 B`.
 */
export function downloadLine(done: number, total: number): string {
	const { part, total: of } = bytesOf(done, total);
	return m.cloud_download_of({ done: part, total: of });
}

/**
 * A row's second line in the browse screen (Browse-Dropbox, Browse-OneDrive):
 * a folder's contents once listed (`FOLDER · 24 FOLDERS INSIDE · 31 GB`),
 * a file's kind and size, or why it isn't read. A folder not listed yet is
 * just FOLDER: its size is only known by listing all of it, which choosing it
 * does.
 */
export function browseDetail(e: BrowseEntry, count?: FolderCount | 'listing'): string {
	if (e.folder) {
		if (count === 'listing') return m.cloud_folder_listing();
		if (!count) return m.cloud_folder();
		return count.folders > 0
			? m.cloud_folder_inside({
					count: count.folders,
					n: num(count.folders),
					size: size(count.bytes)
				})
			: m.cloud_folder_files({ count: count.files, n: num(count.files), size: size(count.bytes) });
	}
	const why = notReadByName(e.name);
	if (why) return whyLine(why);
	const ext = (/\.([^.]+)$/.exec(e.name)?.[1] ?? '').toUpperCase();
	return `${ext} · ${size(e.size)}`;
}

/** Whether a browsed file can be chosen: one the scan reads. */
export const choosable = (e: BrowseEntry): boolean => e.folder || READS.test(e.name);

/** The browse screen's foot: `2 FOLDERS · 34.4 GB`, a file chosen on its own counted beside. */
export function browseTotal(folders: number, files: number, bytes: number): string {
	const parts: string[] = [];
	if (folders > 0) parts.push(m.cloud_browse_folders({ count: folders, n: num(folders) }));
	if (files > 0) parts.push(m.cloud_browse_files({ count: files, n: num(files) }));
	if (parts.length === 0) return m.cloud_browse_none();
	return `${parts.join(' · ')} · ${size(bytes)}`;
}
