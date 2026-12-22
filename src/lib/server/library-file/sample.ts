import type Database from 'better-sqlite3';
import { mkdirSync, writeFileSync } from 'node:fs';
import { putPicture } from '../series-covers.ts';
import { join } from '../fspath.ts';

/**
 * A made-up library that has one of everything a library file holds, and a
 * hidden one of each beside it, for the specs of this module: the unit ones,
 * the web edition's stand-ins and the browsers' (doc/LIBRARY-FILE.md,
 * "Tests"). Nothing the app runs imports it, as nothing but the seed imports
 * `fixtures.ts`.
 *
 * With `hidden: false` it is the same library that never had them. Every text
 * of a hidden one is a long made-up word of PLANTED, so a search for it
 * matches nothing by chance, and every id is one no other number here has.
 */

/** What is planted in a hidden series and whatever exists only because of one. */
export const PLANTED = {
	title: 'Qzvplant Title Umbrella',
	altTitle: 'Qzvplant Alternative Lantern',
	sourceTitle: 'Qzvplant Sourcetitle Lantern',
	description: 'Qzvplant description of nothing',
	source: 'Qzvplant Source Name',
	url: '/qzvplant-series-address',
	key: 'mihon:660102:/qzvplant-series-address',
	formerKey: 'mihon:660199:/qzvplant-former-address',
	formerSource: 'Qzvplant Former Source',
	tag: 'qzvplant-tag-moss',
	artist: 'qzvplant-artist-fern',
	shelf: 'Qzvplant Shelf',
	/** What its chosen cover was: there only with `covers`. */
	cover: 'Qzvplant Volume',
	work: 'Qzvplant Work',
	workName: 'Qzvplant Other Work Name',
	entryLabel: 'Qzvplant Ch. 1',
	entryTitle: 'Qzvplant Chapter Title',
	entryUrl: '/qzvplant-chapter-address',
	entryFile: 'Qzvplant/Ch 1.cbz',
	entryTag: 'qzvplant-entry-tag',
	link: 'Qzvplant Linked Title',
	note: 'Qzvplant note in the margin',
	quote: 'Qzvplant quoted words',
	orphanTitle: 'Qzvplant Orphaned Series',
	orphanNote: 'Qzvplant orphan note',
	browsed: 'Qzvplant Only Browsed',
	extension: 'qzvplant.extension.pkg',
	extensionName: 'Qzvplant Extension',
	sourceName: 'Qzvplant Installed Source',
	repository: 'https://qzvplant-repo.example/index',
	repositoryName: 'Qzvplant Repository',
	plugin: 'qzvplant-plugin',
	pluginName: 'Qzvplant Plugin',
	pluginRepository: 'https://qzvplant-plugins.example/list.json',
	novelKey: 'lnreader:qzvplant-plugin:a/novel',
	server: 'Qzvplant Server',
	serverAddress: 'https://qzvplant-server.example/opds/v1.2/catalog',
	serverKey: 'opds:https://qzvplant-server.example/opds/v1.2/series/4',
	switchedOff: '660104'
} as const;

/** Planted where nothing of a library file comes from, so in no file at all. */
export const NEVER = {
	root: 'Qzvnever Root Name',
	rootPath: '/home/qzvnever/Books',
	seriesPath: '/home/qzvnever/Books/A Series',
	import: 'qzvnever-import.tachibk',
	backupSaid: 'qzvnever-backup-said',
	tombstone: 'mihon:1:/qzvnever-tombstone',
	lookup: 'qzvneverlemma',
	deletedNote: 'Qzvnever deleted highlight',
	merge: 'qzvnever-merge-facts',
	cloudAccount: 'qzvnever@example.com',
	serverKey: 'Qzvneverkavitakey01',
	serverPassword: 'qzvnever-server-password',
	repositoryPassword: 'qzvnever-repository-password',
	repositoryToken: 'qzvneverrepositorytoken',
	trackerToken: 'qzvnever-access-token',
	trackerRefresh: 'qzvnever-refresh-token',
	trackerUser: 'qzvnever-user-id',
	tmdbKey: 'qzvnever-tmdb-key',
	ranobeToken: 'qzvnever-ranobe-token',
	kumikoToken: 'qzvnever-kumiko-token',
	revealKey: 'qzvnever-reveal-key',
	pairedHash: 'qzvnever-paired-token-hash',
	credential: 'qzvnever-credential-id',
	extensionPassword: 'qzvnever-extension-password',
	deviceSetting: 'qzvnever-device-setting'
} as const;

/** The first of each kind of id: none of these numbers is anywhere else in the library. */
export const IDS = { series: 770_001, entries: 880_001, highlights: 990_001 };

export const T0 = Date.UTC(2026, 2, 3, 4, 5, 6);

type Options = {
	/** The hidden ones too. */
	hidden: boolean;
	/** The highlights' folder; its pictures are written there when given. */
	area?: string;
	/** The folder of pictures chosen as covers: some are chosen, and written there, when given. */
	covers?: string;
};

/** A picture's made-up bytes: not a picture, which nothing here looks at. */
export const pictureBytes = (seed: number, length: number): Uint8Array =>
	Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 17 + (i >> 8)) & 255);

const COVER = (end: string) =>
	Buffer.from(`UklGRjQAAABXRUJQVlA4ICgAAACQAQCdASoIAAwAA${end}`, 'base64');
/** Pictures of 8 × 12, real ones: a chosen cover is looked at before it is kept. */
export const COVERS = {
	series: COVER('oBCJZgCdLoAA5gA/vAb3+SR6uY6D8VvqBmkAAAA'),
	entry: COVER('oBCJaACdLoAA5gA/u7T313i0o1/8lP67vKLl4AA'),
	hidden: COVER('oBCJaACdLoAA5gA/teV9eU+Jtv/kGO3nt53YAAA')
};

export function sampleLibrary(db: Database.Database, { hidden, area, covers }: Options): void {
	const insert = (table: string, row: Record<string, unknown>): number => {
		const names = Object.keys(row);
		return Number(
			db
				.prepare(
					`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
				)
				.run(...names.map((n) => row[n])).lastInsertRowid
		);
	};
	const file = (rel: string, seed: number, length: number) => {
		if (!area) return rel;
		mkdirSync(join(area, rel.split('/')[0]), { recursive: true });
		writeFileSync(join(area, rel), pictureBytes(seed, length));
		return rel;
	};

	const main = insert('roots', { name: NEVER.root, path: NEVER.rootPath, hidden: 0 });
	const secret = hidden
		? insert('roots', { name: `${NEVER.root} 2`, path: `${NEVER.rootPath} 2`, hidden: 1 })
		: main;

	/** A chosen picture, on its series or its entry. */
	const choose = (
		table: 'series' | 'entries' | 'works',
		id: number,
		bytes: Uint8Array,
		from: string,
		at: number
	) => {
		if (covers === undefined) return;
		db.prepare(
			`UPDATE ${table} SET cover_picture = ?, cover_cut = 0.75, cover_from = ?, cover_set_at = ? WHERE id = ?`
		).run(putPicture(bytes, covers), from, at, id);
	};

	let nextSeries = IDS.series;
	let nextEntry = IDS.entries;
	let nextHighlight = IDS.highlights;
	// Two clocks, so the visible ones' times are the same with and without the hidden.
	const clocks = { seen: T0, hidden: T0 + 500 };
	let clock: keyof typeof clocks = 'seen';
	const tick = () => (clocks[clock] += 61_000);

	const tagId = (namespace: string, value: string) =>
		(
			db.prepare(`SELECT id FROM tags WHERE namespace = ? AND value = ?`).get(namespace, value) as
				{ id: number } | undefined
		)?.id ?? insert('tags', { namespace, value });
	const series = (row: Record<string, unknown>, tags: [string, string][] = []): number => {
		const id = nextSeries++;
		insert('series', {
			id,
			root_id: main,
			kind: 'manga',
			added_at: T0,
			path: `${NEVER.seriesPath} ${id}`,
			...row
		});
		for (const [ns, v] of tags) insert('series_tags', { series_id: id, tag_id: tagId(ns, v) });
		return id;
	};
	const entry = (seriesId: number, position: number, row: Record<string, unknown> = {}): number => {
		const id = nextEntry++;
		insert('entries', {
			id,
			series_id: seriesId,
			position,
			label: `Ch. ${position}`,
			added_at: T0 + Math.floor(position),
			...row
		});
		return id;
	};
	const read = (seriesId: number, entryId: number | null, kind = 'page', page: number | null = 3) =>
		insert('reading_events', {
			at: tick(),
			series_id: seriesId,
			entry_id: entryId,
			kind,
			page,
			duration_ms: 40_000,
			day: '2026-03-02'
		});
	const highlight = (row: Record<string, unknown>) =>
		insert('highlights', {
			id: nextHighlight++,
			kind: 'quote',
			series_title: '',
			series_kind: 'manga',
			made_at: tick(),
			...row
		});
	const only = <T>(make: () => T): T | null => {
		if (!hidden) return null;
		clock = 'hidden';
		const made = make();
		clock = 'seen';
		return made;
	};

	db.transaction(() => {
		// Shelves: one of both, one of hidden series only, one with none at all.
		const quay = insert('collections', { name: 'Quay', position: 0 });
		const hiddenShelf = only(() => insert('collections', { name: PLANTED.shelf, position: 1 }));
		const late = insert('collections', { name: 'Late trains', position: hidden ? 2 : 1 });
		insert('collections', { name: 'Nothing yet', position: hidden ? 3 : 2 });
		const shelve = (shelf: number, id: number) =>
			insert('collection_series', { collection_id: shelf, series_id: id });

		// The hidden one comes first, so every visible id has one missing before it.
		const gone = only(() => {
			const id = series(
				{
					title: PLANTED.title,
					alt_titles: JSON.stringify([PLANTED.altTitle]),
					description: PLANTED.description,
					source: PLANTED.source,
					source_url: PLANTED.url,
					origin_key: PLANTED.key,
					former_key: PLANTED.formerKey,
					former_source: PLANTED.formerSource,
					title_set_at: T0 + 8,
					source_title: PLANTED.sourceTitle,
					seen_title: PLANTED.sourceTitle,
					names_removed: JSON.stringify([PLANTED.sourceTitle]),
					hidden: 1,
					rating: 9,
					favourite: 1
				},
				[
					['', PLANTED.tag],
					['artist', PLANTED.artist]
				]
			);
			const e = entry(id, 1, {
				label: PLANTED.entryLabel,
				title: PLANTED.entryTitle,
				source_url: PLANTED.entryUrl,
				file: PLANTED.entryFile,
				read_at: T0 + 9
			});
			insert('entry_tags', { entry_id: e, tag_id: tagId('', PLANTED.entryTag) });
			insert('series_former_keys', { series_id: id, origin_key: PLANTED.formerKey, left_at: T0 });
			insert('series_links', {
				series_id: id,
				anilist_id: 31,
				via: 'exact',
				title: PLANTED.link,
				linked_at: T0
			});
			read(id, e);
			choose('series', id, COVERS.hidden, `epub:${PLANTED.cover}`, T0 + 16);
			// The shown one's picture too: shared, it is in once, and says nothing of this one.
			choose('entries', e, COVERS.series, `files:${PLANTED.cover}`, T0 + 17);
			highlight({
				series_id: id,
				entry_id: e,
				origin_key: PLANTED.key,
				number: 1,
				series_title: PLANTED.title,
				quote: PLANTED.quote,
				note: PLANTED.note,
				hidden: 1
			});
			shelve(quay, id);
			shelve(hiddenShelf!, id);
			return id;
		});

		// 1: a manga with its whole life.
		const harbour = series(
			{
				title: 'Harbour of Glass',
				alt_titles: JSON.stringify(['Garasu no Minato', 'The Glass Quay']),
				source: 'Made-up Comics (EN)',
				status: 'Ongoing',
				description: 'A town whose sea froze over.\nTwo lines.',
				direction: 'rtl',
				source_url: 'https://comics.example/harbour',
				origin_key: 'mihon:660101:/harbour',
				scanlator: 'Quiet Group',
				cover_url: 'https://comics.example/harbour.webp',
				rating: 8,
				favourite: 1,
				hue: 211,
				arrived_at: T0 + 5,
				followed_at: T0 + 6,
				indexed_at: T0 + 7,
				former_key: 'mihon:660150:/old-harbour',
				former_at: T0 + 1,
				former_source: 'Older Comics',
				former_offset: 2,
				cover_page: 4,
				cover_cut: 0.25,
				cover_set_at: T0 + 14,
				rating5: 4,
				move_dismissed_at: T0 + 2,
				title_set_at: T0 + 10,
				names_set_at: T0 + 11,
				description_set_at: T0 + 12,
				status_set_at: T0 + 13,
				source_title: 'Harbour of Glass (Official)',
				source_description: 'A frozen sea.',
				source_status: 'completed',
				seen_title: 'Harbour of Glass',
				seen_description: 'A sea.',
				seen_status: 'hiatus',
				names_old: JSON.stringify([{ name: 'The Glass Quay', at: T0 + 10 }]),
				names_removed: JSON.stringify(['Glass Harbor']),
				backup_said: NEVER.backupSaid
			},
			[
				['', 'drama'],
				['artist', 'hana mizuno'],
				['language', 'english']
			]
		);
		const h1 = entry(harbour, 1, {
			title: 'Ice',
			file: 'Vol 1/Ch 1.cbz',
			bytes: 1234,
			page_count: 20,
			source_url: '/harbour/1',
			read_at: T0 + 100,
			last_position: 19,
			last_opened_at: T0 + 99,
			rating: 7,
			favourite: 1,
			scanlator: 'Quiet Group',
			volume: '1',
			former_url: '/old/1',
			ranobe_unit: 'u-1'
		});
		const h2 = entry(harbour, 2, {
			title: 'Thaw',
			source_url: 'novel:2',
			last_position: 3,
			last_opened_at: T0 + 200,
			last_offset: 12,
			unread_at: T0 + 150,
			cover_page: 2,
			cover_cut: 0.5,
			cover_set_at: T0 + 15,
			available: 0
		});
		const twin = entry(harbour, 2.5, {
			label: 'Ch. 2',
			shadowed: 1,
			edition_of: h2,
			language: 'japanese',
			edition_rows: JSON.stringify([
				{ a: 1, b: 1 },
				{ a: null, b: 2 }
			])
		});
		insert('entry_tags', { entry_id: twin, tag_id: tagId('', 'raw') });
		insert('entry_former_urls', { entry_id: h1, former_url: '/old/1', left_at: T0 });
		insert('language_found', {
			entry_id: h1,
			language: 'english',
			how: 'copy',
			gallery: '1002',
			at: T0
		});
		db.prepare(`UPDATE series SET cover_entry = ? WHERE id = ?`).run(h1, harbour);
		insert('series_links', {
			series_id: harbour,
			anilist_id: 41,
			mal_id: 42,
			via: 'review',
			title: 'Glass Harbour',
			linked_at: T0,
			resolved_at: T0 + 1,
			filled_rating: 8,
			cover_url: 'https://pictures.example/glass.jpg',
			score: 7.5,
			format: 'MANGA',
			country: 'JP',
			year: 2019
		});
		insert('series_former_keys', {
			series_id: harbour,
			origin_key: 'mihon:660150:/old-harbour',
			source: 'Older Comics',
			left_at: T0
		});
		insert('ranobe_decisions', { series_id: harbour, decision: 'none', at: T0 });
		insert('series_ocr', { series_id: harbour, pack: 'ja', ocr: 0 });
		insert('series_ocr', { series_id: harbour, pack: 'zh', ocr: 1 });
		insert('history_removed', { series_id: harbour, day: '2026-02-01' });
		shelve(quay, harbour);
		shelve(late, harbour);
		read(harbour, h1, 'open', 0);
		read(harbour, h1, 'finish', 19);
		read(harbour, null, 'mark_read', null);
		highlight({
			series_id: harbour,
			entry_id: h1,
			origin_key: 'mihon:660101:/harbour',
			number: 1,
			page: 4,
			page_end: 5,
			kind: 'page',
			series_title: 'Harbour of Glass',
			entry_label: 'Ch. 1',
			entry_title: 'Ice',
			volume: '1',
			note: 'The pier, before.',
			copy_path: file('pages/1.webp', 1, 3_000),
			copy_bytes: 3_000,
			copy_width: 30,
			copy_height: 40,
			quality: 'webp 90'
		});
		highlight({
			series_id: harbour,
			state: 'orphan_entry',
			orphaned_at: T0 + 3,
			rejoin: 1,
			origin_key: 'mihon:660101:/harbour',
			number: 9,
			series_title: 'Harbour of Glass',
			note: 'Its chapter left.'
		});
		highlight({ series_id: harbour, note: NEVER.deletedNote, deleted_at: T0 });

		// 2: a novel, read from a plugin.
		const salt = series({
			title: 'Salt Road',
			kind: 'novel',
			origin_key: 'lnreader:made-up-plugin:salt/road',
			text_direction: 'ltr',
			edition_lang: 'english',
			edition_read: 'english'
		});
		const s1 = entry(salt, 1, {
			locator: 'ch1.xhtml#a',
			matter: 'front',
			arrived_at: T0 + 11,
			last_position: 12
		});
		choose('series', salt, COVERS.series, 'web:pictures.example', T0 + 18);
		choose('entries', s1, COVERS.entry, 'mine', T0 + 19);
		insert('ranobe_links', {
			series_id: salt,
			work: 'w-77',
			edition: 'e-1',
			lang: 'en',
			volume: 'v-2',
			mapped_at: T0 + 3,
			via: 'lookup',
			title: 'Salt Road',
			linked_at: T0
		});
		highlight({
			series_id: salt,
			entry_id: s1,
			number: 1,
			block: 3,
			block_offset: 4,
			end_block: 3,
			end_offset: 20,
			series_title: 'Salt Road',
			series_kind: 'novel',
			quote: 'every mile had a price',
			quote_before: 'said that ',
			quote_after: ', and paid it',
			paragraph: 'She said that every mile had a price, and paid it.',
			context: 'The road was white.',
			colour: 'orange',
			note: 'Page one.'
		});
		read(salt, s1, 'close', 12);

		// 3: a show merged from two seasons.
		const lamps = series({
			title: 'Lamps Over Water',
			kind: 'anime',
			origin_key: 'aniyomi:660103:/lamps',
			// Named by the reader as it was grouped: its first season is called something else.
			title_set_at: T0 + 14
		});
		for (const [n, season, number] of [
			[1, 1, 1],
			[2, 1, 2],
			[3, 2, 1]
		] as const)
			entry(lamps, n, {
				label: `Ep. ${number}`,
				season,
				episode_number: number,
				duration_s: 1440.5,
				ending_at: 1300.25,
				episode_note: n === 2 ? 'recap' : '',
				thumb_url: `https://video.example/${n}.jpg`,
				origin_source: 'Made-up Video (EN)'
			});
		for (const season of [1, 2]) {
			insert('series_season_facts', {
				series_id: lamps,
				season,
				origin_key: `aniyomi:660103:/lamps-${season}`,
				folder: `${NEVER.seriesPath} season ${season}`,
				cover_file: `${NEVER.seriesPath} season ${season}.webp`,
				source_title: `Lamps ${season}`
			});
			insert('series_season_links', {
				series_id: lamps,
				season,
				part: 1,
				anilist_id: 50 + season,
				via: 'relations',
				title: `Lamps season ${season}`,
				linked_at: T0,
				resolved_at: T0 + 2,
				filled_rating: 6,
				mal_id: 60 + season,
				cover_url: `https://pictures.example/lamps-${season}.jpg`,
				score: 8.25,
				format: 'TV',
				episodes: 12,
				year: 2020 + season
			});
		}
		insert('season_link_decisions', {
			series_id: lamps,
			season: 2,
			part: 2,
			decision: 'unlinked',
			at: T0
		});
		insert('season_merges', { series_id: lamps, made_at: T0, facts: `{"x":"${NEVER.merge}"}` });
		insert('series_player', {
			series_id: lamps,
			choice: JSON.stringify({ audio: 'JA', subs: null }),
			chosen_at: T0
		});
		const clipOn = nextEntry - 1;
		highlight({
			series_id: lamps,
			entry_id: clipOn,
			kind: 'clip',
			number: 1,
			season: 2,
			clip_in: 10.5,
			clip_out: 14,
			series_title: 'Lamps Over Water',
			series_kind: 'anime',
			copy_path: file('clips/3.mkv', 3, 5_000),
			still_path: file('stills/3.webp', 4, 700),
			copy_bytes: 5_000,
			quality: 'mkv h264',
			tracks: JSON.stringify(['JA', 'EN']),
			track: 'JA'
		});

		// 4 and 5: two books, judged not to be one.
		const books = ['Tea for Two Foxes', 'Tea for Two Foxes [Digital]'].map((title, i) => {
			const id = series({ title, kind: 'doujin', origin_key: `hentoid:made-up:/g/${i}/` }, [
				['circle', 'fox press']
			]);
			return { id, entry: entry(id, 1, { label: 'Book' }) };
		});
		insert('dupe_decisions', {
			pair: `${books[0].entry},${books[1].entry}`,
			decision: 'both',
			at: T0,
			applied_at: T0 + 1
		});
		insert('entry_origins', {
			entry_id: books[1].entry,
			origin_key: 'hentoid:made-up:/g/other/',
			source_title: 'Tea, for Two Foxes'
		});
		const dismiss = (ids: number[], at: number) =>
			insert('suggestion_dismissals', {
				series_ids: [...ids].sort((a, b) => a - b).join(','),
				dismissed_at: at
			});
		dismiss([books[0].id, books[1].id], T0);

		// 6: made public inside a hidden root, whose name nothing may tell.
		const out = series({
			title: 'The Open Window',
			root_id: secret,
			public: hidden ? 1 : 0,
			origin_key: 'folder:Comics/The Open Window'
		});
		entry(out, 1);
		insert('link_decisions', { series_id: out, decision: 'none', at: T0 });
		// Hidden by that root alone.
		const inside = only(() => {
			const id = series({
				title: `${PLANTED.title} 2`,
				root_id: secret,
				kind: 'doujin',
				origin_key: PLANTED.novelKey
			});
			const e = entry(id, 1);
			insert('dupe_decisions', {
				pair: `${books[0].entry},${e}`,
				decision: 'both',
				at: T0,
				applied_at: T0
			});
			dismiss([books[0].id, id], T0);
			dismiss([gone!, id], T0);
			return id;
		});

		// 7: a server's, its key in its address.
		const onServer = series({
			title: 'Served Cold',
			origin_key: 'opds:https://nas.example/api/opds/{key}/series/4',
			cover_url: 'https://nas.example/api/opds/{key}/cover/4'
		});
		const served = entry(onServer, 1, {
			source_url: 'opds:https://nas.example/api/opds/{key}/series/4#b1'
		});
		insert('opds_books', {
			entry_id: served,
			stream: 'pse',
			pages_href: 'https://nas.example/api/opds/{key}/image?page={pageNumber}',
			page_count: 30,
			// Written whole, as an older app might have: the file never has it.
			files: JSON.stringify([
				{
					href: `https://nas.example/api/opds/${NEVER.serverKey}/file/1`,
					type: 'application/zip',
					format: 'cbz',
					size: 99
				}
			]),
			seen_at: T0
		});

		// 8: from a cloud's folder.
		series({
			title: 'Cloud Atlas of Nowhere',
			path: '/cloud/drive/Cloud Atlas of Nowhere',
			origin_key: 'folder:cloud:drive/Cloud Atlas of Nowhere'
		});
		insert('cloud_source', { service: 'drive', account: NEVER.cloudAccount, added_at: T0 });
		only(() =>
			insert('cloud_source', { service: 'dropbox', account: NEVER.cloudAccount, added_at: T0 })
		);

		// 9: a film, linked by hand to its own catalogue.
		const film = series({ title: 'A Film of Rain', kind: 'movie' });
		entry(film, 1, { label: 'Film' });
		insert('series_tmdb_links', {
			series_id: film,
			tmdb_id: 71,
			media: 'movie',
			via: 'pasted',
			title: 'Rain',
			original_title: 'Pluie',
			year: 2004,
			overview: 'It rains.',
			poster_url: 'https://pictures.example/rain.jpg',
			backdrop_url: 'https://pictures.example/rain-wide.jpg',
			runtime: 94,
			seasons: 1,
			collection_id: 72,
			collection_name: 'Weathers',
			linked_at: T0,
			public_score: 7.8,
			public_votes: 12_345,
			public_at: T0
		});
		insert('tmdb_link_searches', {
			series_id: film,
			query: 'rain film',
			year: 2004,
			searched_at: T0,
			found: 3,
			decision: 'unlinked',
			decided_at: T0 + 1
		});
		insert('tmdb_offers_declined', { series_id: film, offer: 'season:4', at: T0 });

		// 10 and 11: opened without ADD. The second was never read, so it is in no log.
		const passing = series({
			title: 'Passing By',
			in_library: 0,
			browsed_at: T0 + 4,
			pruned_at: T0 + 5
		});
		read(passing, entry(passing, 1));
		series({ title: 'Never Opened', in_library: 0, browsed_at: T0 + 4 });

		only(() => {
			const id = series({ title: PLANTED.browsed, in_library: 0, browsed_at: T0, hidden: 1 });
			read(id, entry(id, 1));
			const more = series({
				title: `${PLANTED.title} 3`,
				hidden: 1,
				origin_key: PLANTED.serverKey,
				source: PLANTED.source
			});
			const other = series({
				title: `${PLANTED.title} 4`,
				hidden: 1,
				path: '/cloud/dropbox/Secret',
				origin_key: 'folder:cloud:dropbox/Qzv'
			});
			const work = insert('works', {
				name: PLANTED.work,
				created_at: T0 - 5,
				order_mode: 'hand',
				other_names: JSON.stringify([PLANTED.workName])
			});
			[more, other].forEach((s, i) =>
				insert('work_series', { work_id: work, series_id: s, position: i + 1 })
			);
			insert('work_dismissals', { series_ids: `work:${T0 - 5}:${harbour}`, dismissed_at: T0 });
			insert('work_dismissals', { series_ids: `work:${T0 + 77}:${gone}`, dismissed_at: T0 });
			insert('person_favourites', { namespace: 'artist', value: PLANTED.artist, added_at: T0 - 1 });
			highlight({
				state: 'orphan_series',
				series_title: PLANTED.orphanTitle,
				note: PLANTED.orphanNote,
				hidden: 1
			});
		});

		// A Work whose middle part is hidden, as an older version could leave one.
		const work = insert('works', {
			name: 'The Sea Books',
			created_at: T0 + 77,
			order_mode: 'hand',
			other_names: JSON.stringify(['Umi no Hon']),
			name_set_at: T0 + 78,
			names_set_at: T0 + 79
		});
		[salt, ...(inside ? [inside] : []), harbour].forEach((id, i) =>
			insert('work_series', { work_id: work, series_id: id, position: i + 1 })
		);
		choose('works', work, COVERS.series, 'part:Salt Road', T0 + 80);
		db.prepare(`UPDATE works SET cover_part = ? WHERE id = ? AND cover_picture != ''`).run(
			salt,
			work
		);
		insert('work_dismissals', { series_ids: `work:${T0 + 77}:${out}`, dismissed_at: T0 + 8 });

		insert('person_favourites', { namespace: 'artist', value: 'hana mizuno', added_at: T0 });
		insert('person_favourites', { namespace: 'circle', value: 'fox press', added_at: T0 + 1 });

		highlight({
			state: 'orphan_series',
			orphaned_at: T0 + 2,
			origin_key: 'mihon:660101:/long-gone',
			series_title: 'A Series That Left',
			note: 'It was good.',
			kind: 'page',
			copy_path: file('pages/9.webp', 9, 1_100),
			copy_bytes: 1_100
		});

		// Repositories, extensions and what was set on their sources.
		const repo = (base: string, name: string, at: number) =>
			insert('engine_repos', {
				base,
				name,
				fingerprint: 'ab'.repeat(32),
				website: base.includes('@') ? 'https://repo.example' : '',
				added_at: at
			});
		const hiddenRepo = only(() => repo(PLANTED.repository, PLANTED.repositoryName, T0 - 9));
		const firstRepo = repo(
			`https://someone:${NEVER.repositoryPassword}@repo.example/one?token=${NEVER.repositoryToken}`,
			'Repository One',
			T0
		);
		repo('https://repo.example/two', 'Repository Two', T0 + 1);
		const extension = (pkg: string, name: string, kind: string, from: number | null) =>
			insert('engine_extensions', {
				pkg,
				repo_id: from,
				name,
				kind,
				version_code: 7,
				version_name: '1.4.7',
				lib: '1.4',
				handle: `handle-${pkg}`,
				installed_at: T0,
				updated_at: T0
			});
		const source = (id: string, pkg: string, name: string) =>
			insert('engine_sources', { id, pkg, name, lang: 'en' });
		extension('made.up.comics', 'Made-up Comics', 'manga', firstRepo);
		source('660101', 'made.up.comics', 'Made-up Comics');
		extension('made.up.video', 'Made-up Video', 'anime', firstRepo);
		source('660103', 'made.up.video', 'Made-up Video');
		extension('made.up.broken', 'Failed to Load', 'manga', null);
		only(() => {
			// Its one source has only hidden series.
			extension(PLANTED.extension, PLANTED.extensionName, 'manga', hiddenRepo);
			source('660102', PLANTED.extension, PLANTED.sourceName);
			// HIDDEN SOURCE is on, whatever its series are.
			source(PLANTED.switchedOff, 'made.up.comics', `${PLANTED.sourceName} 2`);
		});
		const pluginRepo = insert('novel_repos', {
			url: 'https://plugins.example/list.json',
			name: 'Plugins',
			added_at: T0
		});
		const plugin = (id: string, name: string, from: number) =>
			insert('novel_plugins', {
				id,
				repo_id: from,
				name,
				lang: 'English',
				version: '2.0.1',
				hash: `hash-${id}`,
				installed_at: T0,
				updated_at: T0
			});
		plugin('made-up-plugin', 'Made-up Plugin', pluginRepo);
		only(() =>
			plugin(
				PLANTED.plugin,
				PLANTED.pluginName,
				insert('novel_repos', { url: PLANTED.pluginRepository, name: 'Q', added_at: T0 - 3 })
			)
		);

		const server = (row: Record<string, unknown>) =>
			insert('opds_servers', { version: '1.2', added_at: T0, ...row });
		only(() =>
			server({ name: PLANTED.server, catalog: PLANTED.serverAddress, added_at: T0 - 2, series: 1 })
		);
		server({
			name: 'The NAS',
			catalog: `https://nas.example/api/opds/${NEVER.serverKey}`,
			sign_in: 'basic',
			user_name: 'reader',
			secret: NEVER.serverPassword,
			series: hidden ? 12 : 1,
			libraries: hidden ? 3 : 1
		});
		insert('tracker_accounts', {
			service: 'anilist',
			user_id: NEVER.trackerUser,
			user_name: 'made-up-reader',
			access_token: NEVER.trackerToken,
			refresh_token: NEVER.trackerRefresh,
			signed_in_at: T0
		});

		const set = (key: string, value: string) => insert('settings', { key, value });
		set('mode_manga', 'ltr');
		set('browse_languages', 'pt-br,pt,en');
		set(
			'anime_last',
			JSON.stringify({
				audio: { v: 'JA', seriesId: lamps, at: T0 },
				...(hidden ? { subs: { v: 'EN', seriesId: gone, at: T0 } } : {})
			})
		);
		set('tmdb_key', NEVER.tmdbKey);
		set('ranobe_token', NEVER.ranobeToken);
		set('kumiko_token', NEVER.kumikoToken);
		set('reveal_key', NEVER.revealKey);
		set('source.pinned:660101', '1');
		set('source.off-history:ln:made-up-plugin', '1');
		set('source.kind:660101', 'manhwa');
		only(() => {
			set('source.hidden:660104', '1');
			set('source.added-hidden:660101', '1');
			set('source.never-tracked:660102', '1');
			set('source.pinned:660177', '1');
		});

		// Where nothing of a file comes from.
		insert('engine_preferences', {
			source_id: '660101',
			key: 'password',
			entry: NEVER.extensionPassword
		});
		insert('paired_devices', {
			token_hash: NEVER.pairedHash,
			label: NEVER.pairedHash,
			address: NEVER.pairedHash,
			paired_at: T0,
			seen_at: T0
		});
		insert('unlock_credentials', {
			id: NEVER.credential,
			public_key: new Uint8Array([1, 2]),
			created_at: T0
		});
		insert('devices', {
			id: 'device-1',
			kind: 'phone',
			label: NEVER.deviceSetting,
			seen_at: T0,
			settings: JSON.stringify({ x: NEVER.deviceSetting })
		});
		insert('imports', { created_at: T0, file_name: NEVER.import, state: 'done' });
		insert('tombstones', { key: NEVER.tombstone, title: NEVER.tombstone, deleted_at: T0 });
		insert('lookups', { at: T0, series_id: harbour, lemma: NEVER.lookup, surface: NEVER.lookup });
	})();
}
