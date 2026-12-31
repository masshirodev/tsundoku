import { LAST_CHOICE, SETTINGS_IN, SOURCE_SWITCHES } from './settings.ts';

/**
 * What UNDO does with each table (doc/LIBRARY-FILE.md, "UNDO"): the copy taken
 * before an open holds the whole database, and the sheet promises that the
 * extensions installed and the sign-ins made since stay.
 *
 * - `back`: made equal to the copy, rows added since included.
 * - `gone`: a fact of this disk, or something made or fetched again. It is put
 *   back for a series or an entry that isn't here any more; one that is keeps
 *   what is true of it now (a chapter downloaded since stays downloaded).
 * - `stay`: not the library's. What hangs on a series that goes still goes.
 * - `sends`: waiting to be told to a service. One made since would tell it of
 *   reading that is taken back, so it goes; none comes back, since the copy's
 *   may have been sent since.
 *
 * `tests/library-open-db.spec.ts` is red for a table this list doesn't name, so
 * whoever adds one decides. A column needs nothing unless it is this disk's:
 * then it goes in `NOW`.
 */
export type PutBack = 'back' | 'gone' | 'stay' | 'sends';

export const PUT_BACK: Record<string, PutBack> = {
	// What the library is. The order is the one it is put back in: what others
	// point at first, and the highlights last, since the triggers of a series and
	// an entry write to them.
	roots: 'back',
	tags: 'back',
	collections: 'back',
	series: 'back',
	entries: 'back',
	season_merges: 'back',
	season_reservations: 'back',
	works: 'back',
	work_series: 'back',
	series_former_keys: 'back',
	series_links: 'back',
	series_season_links: 'back',
	series_season_facts: 'back',
	series_tmdb_links: 'back',
	link_decisions: 'back',
	season_link_decisions: 'back',
	tmdb_link_searches: 'back',
	tmdb_offers_declined: 'back',
	ranobe_links: 'back',
	ranobe_decisions: 'back',
	ranobe_work_suggestions: 'gone',
	series_player: 'back',
	series_ocr: 'back',
	series_tags: 'back',
	collection_series: 'back',
	entry_origins: 'back',
	entry_former_urls: 'back',
	entry_tags: 'back',
	language_found: 'back',
	opds_books: 'back',
	history_removed: 'back',
	reading_events: 'back',
	lookups: 'back',
	not_text: 'back',
	person_favourites: 'back',
	suggestion_dismissals: 'back',
	work_dismissals: 'back',
	dupe_decisions: 'back',
	tombstones: 'back',
	remembered_series: 'back',
	import_series: 'back',
	// By its keys: `settingGoesBack`.
	settings: 'back',

	entry_pages: 'gone',
	engine_series: 'gone',
	engine_chapters: 'gone',
	anime_series: 'gone',
	anime_episodes: 'gone',
	anime_checks: 'gone',
	novel_series: 'gone',
	novel_chapters: 'gone',
	novel_checks: 'gone',
	page_crops: 'gone',
	page_hashes: 'gone',
	page_text: 'gone',
	episode_marks: 'gone',
	link_candidates: 'gone',
	link_searches: 'gone',
	season_link_candidates: 'gone',
	season_link_searches: 'gone',
	tmdb_link_candidates: 'gone',
	series_relations: 'gone',
	ranobe_candidates: 'gone',
	ranobe_searches: 'gone',
	tracker_state: 'gone',
	season_tracker_state: 'gone',

	tracker_sends: 'sends',
	season_tracker_sends: 'sends',

	// Downloads asked for since go on; none asked for before is asked for again.
	download_queue: 'stay',
	episode_failures: 'stay',
	// Found again by the next comparison, which needs the files that are here now.
	dupe_pairs: 'stay',
	// Cards already sent to Kumiko.
	mined: 'stay',
	// The extensions, the plugins, where they came from, and their own settings.
	engine_repos: 'stay',
	engine_extensions: 'stay',
	engine_sources: 'stay',
	engine_preferences: 'stay',
	engine_listings: 'stay',
	novel_repos: 'stay',
	novel_plugins: 'stay',
	novel_listings: 'stay',
	kept_answers: 'stay',
	browse_recent: 'stay',
	site_checks: 'stay',
	// Sign-ins and devices.
	opds_servers: 'stay',
	tracker_accounts: 'stay',
	cloud_source: 'stay',
	picked_folder: 'stay',
	devices: 'stay',
	paired_devices: 'stay',
	unlock_credentials: 'stay',
	// What happened here, the open and its UNDO included.
	imports: 'stay',
	scan_jobs: 'stay',
	tmdb_surroundings: 'stay',
	// What Ranobe was told, which it holds.
	ranobe_suggestions: 'stay',
	ranobe_units: 'stay',
	ranobe_work_units: 'stay',
	ranobe_works: 'stay',

	highlights: 'back',
	// Last: the Works that go on the way are written to it as they do.
	works_ended: 'back'
};

/** Columns of a series and an entry that are facts of this disk: one still here keeps them as they are now. */
export const NOW: Record<'series' | 'entries', readonly string[]> = {
	series: ['path', 'cover_key', 'cover_file_key', 'cover_at', 'cover_failed_at', 'indexed_at'],
	entries: [
		'available',
		'file',
		'bytes',
		'page_count',
		'cover_file',
		'cover_phash',
		'arrived_at',
		'thumb_at',
		'ocr_at',
		'ocr_failed_at'
	]
};

/**
 * A key of `settings` the library file could have brought: those go back. The
 * rest (a secret, bookkeeping, what this install remembers of its own files) is
 * in settings.ts' other list, and stays.
 */
export const settingGoesBack = (key: string): boolean =>
	SETTINGS_IN.includes(key) ||
	key === LAST_CHOICE ||
	SOURCE_SWITCHES.some((s) => key.startsWith(s.prefix));
