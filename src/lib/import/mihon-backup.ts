import { Message, encode, type Msg } from './protobuf.ts';

/**
 * Mihon's `.tachibk` (gunzipped), decoded into the parts tsundoku imports.
 * Field numbers are Mihon's published `Backup` schema, checked against a
 * real backup (doc/IMPORT-MIHON.md has the table). Everything else in the
 * file -- preferences, extension repos -- is skipped. Trackers are read, for
 * catalogue links (doc/LINKS.md).
 */

/**
 * The most a backup may inflate to. A backup is foreign input, from an upload
 * or the library disk: a gzip of zeros would otherwise inflate to many
 * gigabytes in the server's memory. A real backup's protobuf packs about five
 * to one; this is ten times the largest upload taken (import/backup.ts).
 */
export const MAX_UNPACKED_BACKUP_BYTES = 1000 * 1024 * 1024;

export type MihonChapter = {
	url: string;
	name: string;
	scanlator: string;
	read: boolean;
	bookmark: boolean;
	/** 0-based. Mihon keeps it after a chapter is read, too. */
	lastPageRead: number;
	dateFetch: number;
	dateUpload: number;
	/** -1 when the source gave no number. */
	number: number;
	/** 0 is the newest chapter in the source's own list. */
	sourceOrder: number;
};

/**
 * A tracker link (BackupTracking). `service` is Mihon's tracker id: 1 is
 * MyAnimeList, 2 AniList. `status` is the tracker's own numbering, `score`
 * its own scale (0 to 10 on MAL), and 0 means none.
 */
export type MihonTracker = {
	service: number;
	mediaId: number;
	title: string;
	status: number;
	score: number;
	lastChapterRead: number;
	totalChapters: number;
};

export type MihonHistory = { url: string; lastRead: number; readDuration: number };

export type MihonManga = {
	/** A 64-bit id, kept as a decimal string. */
	source: string;
	url: string;
	title: string;
	artist: string;
	author: string;
	description: string;
	genres: string[];
	/** 0 unknown, 1 ongoing, 2 completed, 3 licensed, 4 publishing finished, 5 cancelled, 6 on hiatus. */
	status: number;
	thumbnailUrl: string;
	dateAdded: number | null;
	/** Reading mode, the low three bits of viewer_flags. */
	viewer: number;
	chapters: MihonChapter[];
	/** Category `order` values, which is how a manga refers to its categories. */
	categories: number[];
	/** In the library. False for a series only ever browsed. */
	favorite: boolean;
	history: MihonHistory[];
	trackers: MihonTracker[];
};

export type MihonCategory = { name: string; order: number };

export type MihonBackup = {
	manga: MihonManga[];
	categories: MihonCategory[];
	/** Source id -> name ("Asura Scans"). */
	sources: Map<string, string>;
};

/** A chapter (BackupChapter), and in an Aniyomi backup an episode, which mirrors it (aniyomi-backup.ts). */
export function readChapter(m: Message): MihonChapter {
	return {
		url: m.str(1),
		name: m.str(2),
		scanlator: m.str(3),
		read: m.bool(4),
		bookmark: m.bool(5),
		lastPageRead: m.num(6),
		dateFetch: m.num(7),
		dateUpload: m.num(8),
		number: m.has(9) ? m.float(9) : -1,
		sourceOrder: m.num(10)
	};
}

export function readTracker(t: Message): MihonTracker {
	return {
		service: t.num(1),
		// media_id (100) replaced the 32-bit media_id_int (3).
		mediaId: t.has(100) ? Number(t.big(100)) : t.num(3),
		title: t.str(5),
		status: t.num(9),
		score: t.float(8),
		lastChapterRead: t.float(6),
		totalChapters: t.num(7)
	};
}

/** A manga (BackupManga), and in an Aniyomi backup an anime, which mirrors it (aniyomi-backup.ts). */
export function readManga(m: Message): MihonManga {
	return {
		source: m.big(1).toString(),
		url: m.str(2),
		title: m.str(3),
		artist: m.str(4),
		author: m.str(5),
		description: m.str(6),
		genres: m.strs(7),
		status: m.num(8),
		thumbnailUrl: m.str(9),
		dateAdded: m.has(13) ? m.num(13) : null,
		// viewer_flags (103) replaced viewer (14); older backups have only 14.
		viewer: (m.has(103) ? m.num(103) : m.num(14)) & 0x7,
		chapters: m.messages(16).map(readChapter),
		categories: m.nums(17),
		// proto2 default true: absent means in the library.
		favorite: m.bool(100, true),
		history: m.messages(104).map((h) => ({
			url: h.str(1),
			lastRead: h.num(2),
			readDuration: h.num(3)
		})),
		trackers: m.messages(18).map(readTracker)
	};
}

export function decodeBackup(raw: Uint8Array): MihonBackup {
	const root = new Message(raw);
	return {
		manga: root.messages(1).map(readManga),
		categories: root.messages(2).map((c) => ({ name: c.str(1), order: c.num(2) })),
		sources: new Map(root.messages(101).map((s) => [s.big(2).toString(), s.str(1)]))
	};
}

/**
 * A backup chosen on IMPORT A BACKUP, read as decodeBackup reads it but
 * one series at a time: a series whose bytes don't decode is refused by its
 * title (or as untitled when even that is unreadable) and the rest still
 * come in. `fields` are the top-level field numbers present, which is what
 * tells an Aniyomi backup from a Mihon one (doc/IMPORT-BACKUP.md, "Which app").
 * Throws ProtobufError when the file's top level is not a message at all.
 */
export function readBackupLenient(raw: Uint8Array): {
	backup: MihonBackup;
	damaged: string[];
	fields: Set<number>;
} {
	const root = new Message(raw);
	const { list, damaged } = readRecords(root, 1, readManga);
	return {
		backup: {
			manga: list,
			categories: readCategories(root, 2),
			sources: readSources(root, [101])
		},
		damaged,
		fields: new Set(root.fields.map((f) => f.no))
	};
}

/**
 * A top-level list of series (field `no`), each decoded on its own: one whose
 * bytes don't decode is refused by its title (3; '' when even that is
 * unreadable) and the rest still come in.
 */
export function readRecords<T>(
	root: Message,
	no: number,
	decode: (m: Message) => T
): { list: T[]; damaged: string[] } {
	const damaged: string[] = [];
	const list: T[] = [];
	for (const f of root.fields) {
		if (f.no !== no || f.wire !== 2) continue;
		let m: Message;
		try {
			m = new Message(f.value);
		} catch {
			damaged.push('');
			continue;
		}
		try {
			list.push(decode(m));
		} catch {
			let title = '';
			try {
				title = m.str(3);
			} catch {
				// Not even a title.
			}
			damaged.push(title);
		}
	}
	return { list, damaged };
}

/** A top-level list of categories (name 1, order 2): one that doesn't read is left out, and its series still come in. */
export function readCategories(root: Message, no: number): MihonCategory[] {
	const out: MihonCategory[] = [];
	for (const f of root.fields) {
		if (f.wire !== 2 || f.no !== no) continue;
		try {
			const m = new Message(f.value);
			out.push({ name: m.str(1), order: m.num(2) });
		} catch {
			// Left out.
		}
	}
	return out;
}

/**
 * Top-level lists of sources (name 1, the id 2 as a varint), id -> name. One
 * that doesn't read is left out. `whole`: keep only an entry that has both,
 * where the schema the repository knows does not say which list holds names
 * (Aniyomi's 102 and 103).
 */
export function readSources(root: Message, nos: number[], whole = false): Map<string, string> {
	const out = new Map<string, string>();
	for (const f of root.fields) {
		if (f.wire !== 2 || !nos.includes(f.no)) continue;
		try {
			const m = new Message(f.value);
			if (whole && (!m.has(1) || !m.has(2))) continue;
			out.set(m.big(2).toString(), m.str(1));
		} catch {
			// A source name that doesn't read is left out; its series still come in.
		}
	}
	return out;
}

// ---- writing ---------------------------------------------------------------------------

function encodeChapter(c: MihonChapter): Msg {
	const m: Msg = [
		[1, c.url],
		[2, c.name],
		[3, c.scanlator],
		[4, c.read],
		[5, c.bookmark],
		[6, c.lastPageRead],
		[7, c.dateFetch],
		[8, c.dateUpload]
	];
	// Absent reads back as -1, which is how Mihon says "no number".
	if (c.number !== -1) m.push([9, { f32: c.number }]);
	m.push([10, c.sourceOrder]);
	return m;
}

function encodeManga(m: MihonManga): Msg {
	const msg: Msg = [
		[1, BigInt(m.source)],
		[2, m.url],
		[3, m.title],
		[4, m.artist],
		[5, m.author],
		[6, m.description],
		...m.genres.map((g): [number, string] => [7, g]),
		[8, m.status],
		[9, m.thumbnailUrl]
	];
	if (m.dateAdded !== null) msg.push([13, m.dateAdded]);
	msg.push(
		...m.chapters.map((c): [number, Msg] => [16, encodeChapter(c)]),
		...m.categories.map((c): [number, number] => [17, c]),
		...m.trackers.map((t): [number, Msg] => [
			18,
			[
				[1, t.service],
				[100, BigInt(t.mediaId)],
				[5, t.title],
				[6, { f32: t.lastChapterRead }],
				[7, t.totalChapters],
				[8, { f32: t.score }],
				[9, t.status]
			]
		]),
		[100, m.favorite],
		// viewer_flags, the field Mihon reads since it replaced viewer (14).
		[103, m.viewer],
		...m.history.map((h): [number, Msg] => [
			104,
			[
				[1, h.url],
				[2, h.lastRead],
				[3, h.readDuration]
			]
		])
	);
	return msg;
}

/**
 * A `.tachibk` (before gzip) holding [backup]: the decoder's mirror, so what
 * tsundoku writes for its own downloads (doc/DOWNLOADS.md) is read back by
 * the same importer as a phone's, or tsundoku's own downloads.
 */
export function encodeBackup(backup: MihonBackup): Uint8Array {
	return encode([
		...backup.manga.map((m): [number, Msg] => [1, encodeManga(m)]),
		...backup.categories.map((c): [number, Msg] => [
			2,
			[
				[1, c.name],
				[2, c.order]
			]
		]),
		...[...backup.sources].map(([id, name]): [number, Msg] => [
			101,
			[
				[1, name],
				[2, BigInt(id)]
			]
		])
	]);
}
