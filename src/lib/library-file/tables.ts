import { COLOURS, HIGHLIGHT_KINDS } from '../library/highlights.ts';
import { FROM_MOST } from '../library/cover-pick.ts';
import { KINDS } from '../library/kinds.ts';
import {
	count,
	countOrNull,
	flag,
	json,
	key,
	keyNeeded,
	list,
	needed,
	number,
	object,
	oneOf,
	oneOfOrNull,
	orNull,
	path,
	real,
	realOrNull,
	ref,
	some,
	text,
	time,
	timeOrNull,
	web,
	whole,
	type Field,
	type Shape
} from './fields.ts';

/**
 * Every table and column of the library's database, in a library file or out of
 * it with the reason (doc/LIBRARY-FILE.md, "What is in, and how a new column
 * gets in"). `tests/library-file-db.spec.ts` climbs a database and fails on a
 * table or a column this list doesn't name.
 *
 * **A column added to the database** is named here, in its table:
 *
 * - in `cols`, with the field it is, and it is written and read back with no
 *   other change. Its name in the file is the column's in camelCase.
 * - in `out`, with why it stays, when it is this disk's, a secret, or made
 *   again.
 * - in `by`, with which record carries it, when it is a row's place in the
 *   file rather than a value (an id, a position).
 *
 * A new field that an older tsundoku may pass over needs nothing more. One
 * whose absence changes what the rest means raises FORMAT (records.ts).
 */
export type Table =
	| { out: string }
	| {
			cols: Shape;
			by?: Record<string, string>;
			out?: Record<string, string>;
	  };

const score = whole(0, 10);
const season = orNull(whole(-1_000_000, 1_000_000));
const id = orNull(whole(0, 1e15));
const year = orNull(whole(-10_000, 10_000));

const DISK = 'a fact of this disk: the files are not in the file';
const AGAIN = 'made or fetched again';
const QUEUE = 'this install’s own work in progress';
const ID = 'the database’s own id, whose gaps say how many rows are missing';
const SECRET = 'a secret';
const HISTORY =
	'a record of this install’s own past, which names series that may be hidden or long gone';
const RANOBE = 'what was sent to and read from Ranobe, which holds it';
const TRACKER = 'the service’s to give again after signing in';
const LEGACY = 'the old 0–5 rating, read by nothing since 0–10';

const DECISIONS = ['none', 'unlinked'] as const;
const VIA = ['mihon', 'exact', 'review', 'pasted', 'list'] as const;
const lang = text(40);

/** A cover chosen here (doc/COVERS.md, "Chosen"): the columns that go with the page or the picture. */
const coverCols: Shape = {
	cover_cut: orNull(number(0, 1)),
	cover_from: text(FROM_MOST),
	cover_set_at: timeOrNull
};
const coverBy = {
	cover_picture:
		'`coverPicture` says it has one, whose bytes follow the record; the reader names the file by them'
};

const linkCols: Shape = {
	anilist_id: id,
	mal_id: id,
	title: text(2_000),
	cover_url: web,
	linked_at: time,
	resolved_at: timeOrNull,
	filled_rating: orNull(score),
	score: realOrNull,
	format: orNull(text(100)),
	year
};

/** What everyone gives an entry, beside its link (doc/RATINGS.md). */
const PUBLIC = { public_score: AGAIN, public_mean: AGAIN, public_at: AGAIN };

export const TABLES = {
	// ---- a series, in its own record -----------------------------------------------------
	series: {
		cols: {
			title: text(2_000),
			kind: needed(oneOf(KINDS)),
			favourite: flag,
			hue: whole(0, 1_000_000),
			added_at: time,
			indexed_at: timeOrNull,
			alt_titles: json(list(text(2_000), 500)) as Field,
			source: text(500),
			status: text(200),
			description: text(100_000),
			direction: oneOfOrNull(['rtl', 'ltr', 'vertical', 'paged', 'scroll']),
			text_direction: oneOfOrNull(['ltr', 'rtl']),
			source_url: ref,
			origin_key: key,
			scanlator: orNull(text(1_000)),
			cover_url: web,
			cover_page: countOrNull,
			...coverCols,
			edition_lang: orNull(text(200)),
			edition_read: orNull(text(200)),
			rating: score,
			arrived_at: timeOrNull,
			followed_at: timeOrNull,
			browsed_at: timeOrNull,
			pruned_at: timeOrNull,
			former_key: key,
			former_at: timeOrNull,
			former_source: text(500),
			former_offset: whole(-1e9, 1e9, 1),
			move_dismissed_at: timeOrNull,
			// Whose each fact is (doc/SERIES.md, "How a fact is kept").
			title_set_at: timeOrNull,
			names_set_at: timeOrNull,
			description_set_at: timeOrNull,
			status_set_at: timeOrNull,
			source_title: orNull(text(2_000)),
			source_description: orNull(text(100_000)),
			source_status: orNull(text(200)),
			seen_title: orNull(text(2_000)),
			seen_description: orNull(text(100_000)),
			seen_status: orNull(text(200)),
			names_old: json(list(object({ name: text(2_000), at: time }), 500)) as Field,
			names_removed: json(list(text(2_000), 500)) as Field,
			kind_set_at: timeOrNull,
			source_kind: oneOfOrNull(KINDS),
			link_asks: flag
		},
		by: {
			hidden: '`hidden`, by the one rule: the series’ own or its root’s',
			in_library: '`browsed`, when it is 0',
			cover_entry: '`coverEntry`, the entry’s number in the series',
			...coverBy
		},
		out: {
			id: ID,
			root_id: 'a folder of this machine',
			public: 'says that a root is hidden; `hidden` is already the answer',
			path: 'a folder of this machine, and a person’s home in it',
			rating5: LEGACY,
			scan_job_id: HISTORY,
			cover_key: DISK,
			cover_file_key: DISK,
			cover_at: DISK,
			cover_failed_at: DISK,
			backup_said: 'what the backup in this install’s folder said last',
			reserve_at: 'set on a merge’s placeholders, which are never written',
			add_claim_at:
				'an ADD’s own moment on this install, which only an ADD band drawn here names (doc/UNDO.md)'
		}
	},
	series_former_keys: {
		cols: { origin_key: keyNeeded, source: text(500), left_at: time },
		by: { series_id: 'its series’ record' }
	},
	series_links: {
		cols: { ...linkCols, via: needed(oneOf(VIA)), country: orNull(text(100)) },
		by: { series_id: 'its series’ record' },
		out: PUBLIC
	},
	series_season_links: {
		cols: {
			season: whole(-1_000_000, 1_000_000),
			part: whole(1, 2, 1),
			...linkCols,
			via: needed(oneOf([...VIA, 'relations'])),
			episodes: countOrNull
		},
		by: { series_id: 'its series’ record' },
		out: PUBLIC
	},
	series_season_facts: {
		cols: {
			season: whole(-1_000_000, 1_000_000),
			origin_key: key,
			source_title: text(2_000)
		},
		by: { series_id: 'its series’ record' },
		out: { folder: DISK, cover_file: DISK }
	},
	series_tmdb_links: {
		cols: {
			tmdb_id: needed(whole(0, 1e15)),
			media: needed(oneOf(['movie', 'tv'])),
			via: needed(oneOf(['exact', 'review', 'pasted'])),
			title: text(2_000),
			original_title: text(2_000),
			year,
			overview: text(50_000),
			poster_url: web,
			backdrop_url: web,
			runtime: countOrNull,
			seasons: countOrNull,
			collection_id: id,
			collection_name: text(2_000),
			linked_at: time
		},
		by: { series_id: 'its series’ record' },
		out: { public_score: AGAIN, public_votes: AGAIN, public_at: AGAIN }
	},
	link_decisions: {
		cols: { decision: needed(oneOf(DECISIONS)), at: time },
		by: { series_id: 'its series’ record' }
	},
	season_link_decisions: {
		cols: {
			season: whole(-1_000_000, 1_000_000),
			part: whole(1, 2, 1),
			decision: needed(oneOf(DECISIONS)),
			at: time
		},
		by: { series_id: 'its series’ record' }
	},
	tmdb_link_searches: {
		cols: {
			query: text(2_000),
			year,
			searched_at: timeOrNull,
			found: count,
			decision: oneOfOrNull(DECISIONS),
			decided_at: timeOrNull
		},
		by: { series_id: 'its series’ record, only when the reader decided something' }
	},
	tmdb_offers_declined: {
		cols: { offer: text(500), at: time },
		by: { series_id: 'its series’ record' }
	},
	ranobe_links: {
		cols: {
			work: text(500),
			edition: orNull(text(500)),
			lang,
			volume: orNull(text(500)),
			via: needed(oneOf(['lookup', 'review', 'pasted'])),
			title: text(2_000),
			linked_at: time,
			mapped_at: timeOrNull
		},
		by: { series_id: 'its series’ record' }
	},
	ranobe_decisions: {
		cols: { decision: needed(oneOf(DECISIONS)), at: time },
		by: { series_id: 'its series’ record' }
	},
	series_player: {
		cols: {
			choice: needed(json(some({ audio: lang, subs: orNull(lang) })) as Field),
			chosen_at: time
		},
		by: { series_id: 'its series’ record' }
	},
	series_ocr: {
		cols: { pack: text(100), ocr: flag },
		by: { series_id: 'its series’ record' }
	},
	history_removed: {
		cols: { day: text(20) },
		by: { series_id: 'its series’ record' }
	},
	series_tags: { cols: {}, by: { series_id: 'its series’ `tags`', tag_id: 'its series’ `tags`' } },
	collection_series: {
		cols: {},
		by: { series_id: 'its series’ `shelves`', collection_id: 'its series’ `shelves`' }
	},

	// ---- an entry, in a record after its series’ -------------------------------------------
	entries: {
		cols: {
			position: real,
			label: text(1_000),
			added_at: time,
			read_at: timeOrNull,
			last_position: orNull(whole(-1e12, 1e12)),
			last_opened_at: timeOrNull,
			title: text(4_000),
			page_count: count,
			file: path,
			bytes: count,
			source_url: ref,
			favourite: flag,
			cover_page: countOrNull,
			...coverCols,
			scanlator: text(1_000),
			shadowed: flag,
			locator: text(4_000),
			matter: text(200),
			last_offset: orNull(whole(-1e12, 1e12)),
			volume: text(1_000),
			language: orNull(text(200)),
			edition_rows: json(orNull(list(object({ a: countOrNull, b: countOrNull }), 50_000))) as Field,
			unread_at: timeOrNull,
			rating: score,
			ranobe_unit: orNull(text(500)),
			arrived_at: timeOrNull,
			duration_s: realOrNull,
			season,
			episode_number: realOrNull,
			episode_note: oneOf(['', 'filler', 'recap'], ''),
			thumb_url: web,
			ending_at: realOrNull,
			origin_source: text(500),
			former_url: ref
		},
		by: {
			series_id: 'the series record before it',
			edition_of: '`editionOf`, an entry’s number in the same series',
			...coverBy
		},
		out: {
			id: ID,
			cover_phash: AGAIN,
			rating5: LEGACY,
			available: `${DISK}, so an opened entry is not downloaded`,
			cover_file: DISK,
			ocr_at: AGAIN,
			ocr_failed_at: AGAIN,
			thumb_at: DISK
		}
	},
	entry_origins: {
		cols: { origin_key: keyNeeded, source_title: text(2_000) },
		by: { entry_id: 'its entry’s record' },
		out: { engine_url: AGAIN, engine_title: AGAIN, resolved_at: AGAIN }
	},
	entry_former_urls: {
		cols: { former_url: ref, left_at: time },
		by: { entry_id: 'its entry’s record' }
	},
	language_found: {
		cols: {
			language: text(200),
			how: oneOf(['copy', 'site'], 'copy'),
			gallery: text(200),
			at: time
		},
		by: { entry_id: 'its entry’s record' }
	},
	opds_books: {
		cols: {
			stream: oneOf(['', 'pse', 'manifest'], ''),
			pages_href: web,
			page_count: countOrNull,
			files: json(
				list(
					object({ href: web, type: text(500), format: text(50), size: countOrNull }),
					200
				) as Field<unknown>
			) as Field,
			seen_at: time
		},
		by: { entry_id: 'its entry’s record' }
	},
	entry_tags: { cols: {}, by: { entry_id: 'its entry’s `tags`', tag_id: 'its entry’s `tags`' } },
	tags: {
		cols: { namespace: text(200), value: text(1_000) },
		out: { id: ID }
	},

	// ---- what was read ---------------------------------------------------------------------
	reading_events: {
		cols: {
			at: time,
			kind: needed(oneOf(['open', 'page', 'finish', 'close', 'mark_read', 'mark_unread'])),
			page: orNull(whole(-1e12, 1e12)),
			duration_ms: count,
			// The writer's local day. Left out, the reader's own zone would name it.
			day: orNull(text(20))
		},
		by: { series_id: 'the series record before it', entry_id: '`entry`, its number in the series' },
		out: {
			id: ID,
			client_id:
				'one device’s mark against sending an event twice; a file’s events are already matched by entry, kind and moment'
		}
	},
	highlights: {
		cols: {
			kind: needed(oneOf(HIGHLIGHT_KINDS)),
			origin_key: key,
			number: realOrNull,
			season,
			block: countOrNull,
			block_offset: countOrNull,
			end_block: countOrNull,
			end_offset: countOrNull,
			page: countOrNull,
			page_end: countOrNull,
			clip_in: realOrNull,
			clip_out: realOrNull,
			series_title: text(2_000),
			series_kind: needed(oneOf(KINDS)),
			entry_label: text(1_000),
			entry_title: text(4_000),
			volume: text(1_000),
			quote: text(200_000),
			quote_before: text(10_000),
			quote_after: text(10_000),
			paragraph: text(500_000),
			context: text(500_000),
			colour: oneOfOrNull(COLOURS),
			note: text(20_000),
			made_at: time,
			copy_width: countOrNull,
			copy_height: countOrNull,
			quality: text(200),
			tracks: json(list(text(200), 200)) as Field,
			track: orNull(text(200)),
			state: oneOf(['ok', 'orphan_series', 'orphan_entry', 'detached'], 'ok'),
			orphaned_at: timeOrNull,
			rejoin: flag
		},
		by: {
			series_id: 'the series record before it, or none',
			entry_id: '`entry`, its number in the series',
			hidden: '`hidden`, or its series’'
		},
		out: {
			id: ID,
			cover: 'written by nothing',
			copy_path: 'the copy’s bytes follow the record; the reader names the file',
			still_path: 'the still’s bytes follow the record; the reader names the file',
			copy_bytes: 'counted from the copy’s bytes',
			deleted_at: 'a deleted highlight waits to be purged, and is never written',
			press_id:
				'one device’s mark against sending one press twice; a file’s highlights are already one per place'
		}
	},

	// ---- what stands apart from any one series --------------------------------------------------
	collections: {
		cols: { name: needed(text(1_000)) },
		by: { position: 'the order of the `shelf` records' },
		out: { id: ID }
	},
	works: {
		cols: {
			name: text(2_000),
			created_at: time,
			order_mode: needed(oneOf(['hand', 'added', 'title'])),
			other_names: json(list(text(2_000), 500)) as Field,
			name_set_at: timeOrNull,
			names_set_at: timeOrNull,
			...coverCols
		},
		by: {
			...coverBy,
			cover_part: '`coverPart`, the number of the series it was taken from'
		},
		out: { id: ID, reserve_at: 'set on a merge’s placeholders, which are never written' }
	},
	works_ended: { out: 'what an UNDO of a Work’s end puts back, for a week' },
	work_series: {
		cols: {},
		by: {
			work_id: 'the `work` record’s `series`',
			series_id: 'the `work` record’s `series`',
			position: 'the order of the `work` record’s `series`, numbered afresh'
		}
	},
	person_favourites: {
		cols: {
			namespace: needed(oneOf(['artist', 'circle', 'author'])),
			value: text(1_000),
			added_at: time
		}
	},
	suggestion_dismissals: {
		cols: { dismissed_at: time },
		by: { series_ids: 'the `not-a-group` record’s `series`, when every one is in the file' }
	},
	work_dismissals: {
		cols: { dismissed_at: time },
		by: { series_ids: 'the `not-a-part` record’s `work` and `series`, when both are in the file' }
	},
	dupe_decisions: {
		cols: {
			decision: needed(oneOf(['keep', 'both', 'group', 'fold', 'apart'])),
			at: time,
			applied_at: time
		},
		by: { pair: 'the `settled` record’s `a` and `b`, when both are in the file' },
		out: {
			keep: 'the copy kept when one was deleted: then the pair is not in the file',
			moves: 'the series that copy ended in, as `keep`',
			batch: 'which decisions share an UNDO, until they are carried out: only those are in the file'
		}
	},
	settings: {
		cols: {},
		by: {
			key: 'the `settings` record for the ones listed (settings.ts), a source’s own on its `source` record',
			value: 'beside its key'
		}
	},
	engine_repos: {
		cols: {
			base: needed(web),
			name: text(1_000),
			fingerprint: text(500),
			website: web,
			added_at: time
		},
		out: { id: ID, checked_at: AGAIN, failed_at: AGAIN, error: AGAIN }
	},
	novel_repos: {
		cols: { url: needed(web), name: text(1_000), added_at: time },
		out: { id: ID, checked_at: AGAIN, failed_at: AGAIN, error: AGAIN }
	},
	engine_extensions: {
		cols: {
			pkg: needed(text(500)),
			name: text(1_000),
			kind: needed(oneOf(['manga', 'anime'])),
			version_code: count,
			version_name: text(200)
		},
		by: { repo_id: '`repo`, a repository’s number in the file' },
		out: {
			lib: AGAIN,
			adult: AGAIN,
			handle: DISK,
			previous_handle: DISK,
			previous_version: DISK,
			previous_until: DISK,
			installed_at: 'when this install got it',
			updated_at: 'when this install got it',
			failed: AGAIN,
			webview: AGAIN
		}
	},
	engine_sources: {
		cols: { id: needed(text(500)), name: text(1_000), lang },
		by: { pkg: '`extension`, its package' },
		out: { base_url: AGAIN }
	},
	novel_plugins: {
		cols: {
			id: needed(text(500)),
			name: text(1_000),
			lang,
			version: text(200)
		},
		by: { repo_id: '`repo`, a repository’s number in the file' },
		out: {
			site: AGAIN,
			hash: DISK,
			previous_hash: DISK,
			previous_version: DISK,
			previous_until: DISK,
			installed_at: 'when this install got it',
			updated_at: 'when this install got it',
			failed: AGAIN
		}
	},
	opds_servers: {
		cols: {
			name: text(1_000),
			catalog: needed(web),
			version: needed(oneOf(['1.2', '2.0'])),
			sign_in: oneOf(['none', 'basic', 'key'], 'none'),
			user_name: text(1_000)
		},
		out: {
			id: ID,
			secret: SECRET,
			pages: AGAIN,
			libraries: 'a count that holds hidden series too',
			series: 'a count that holds hidden series too',
			added_at: 'when this install got it',
			answered_at: AGAIN,
			failed_at: AGAIN
		}
	},
	tracker_accounts: {
		cols: { service: needed(oneOf(['anilist', 'mal'])), user_name: text(1_000) },
		out: {
			user_id: TRACKER,
			access_token: SECRET,
			refresh_token: SECRET,
			expires_at: TRACKER,
			signed_in_at: TRACKER,
			list_read_at: TRACKER
		}
	},
	cloud_source: {
		cols: { service: needed(oneOf(['drive', 'dropbox', 'onedrive'])) },
		out: {
			account: 'an address of a person’s, which the opener isn’t told',
			way: 'how this browser keeps it',
			picked: 'names this account’s folders',
			added_at: 'when this install got it',
			read_at: AGAIN,
			files: 'a count that holds hidden series too',
			bytes: 'a count that holds hidden series too',
			not_read: 'names files, hidden series’ too',
			gone: 'names files, hidden series’ too',
			missing: 'names files, hidden series’ too'
		}
	},

	// ---- out, whole -----------------------------------------------------------------------------
	roots: { out: 'folders of this machine, and a hidden root’s name gives it away' },
	picked_folder: {
		out: 'this browser’s folder; its name is in its series’ keys, and its counts hold hidden ones'
	},
	devices: { out: 'a device’s own settings belong to the device' },
	paired_devices: { out: SECRET },
	unlock_credentials: { out: SECRET },
	engine_preferences: {
		out: 'an extension’s own settings can hold an address, a password or a key, and nothing says which'
	},
	season_merges: {
		out: 'UNGROUP’s way back: whole rows of other series, database ids and hidden marks included'
	},
	season_reservations: { out: 'a merge’s placeholders, for UNGROUP' },
	imports: { out: HISTORY },
	import_series: { out: HISTORY },
	scan_jobs: { out: HISTORY },
	tombstones: { out: HISTORY },
	remembered_series: { out: HISTORY },
	lookups: { out: HISTORY },
	mined: { out: HISTORY },
	browse_recent: { out: HISTORY },
	site_checks: { out: HISTORY },
	kept_answers: { out: AGAIN },
	engine_listings: { out: AGAIN },
	novel_listings: { out: AGAIN },
	engine_series: { out: AGAIN },
	engine_chapters: { out: AGAIN },
	anime_series: { out: DISK },
	anime_episodes: { out: DISK },
	anime_checks: { out: AGAIN },
	novel_series: { out: DISK },
	novel_chapters: { out: DISK },
	novel_checks: { out: AGAIN },
	entry_pages: { out: DISK },
	page_crops: { out: AGAIN },
	page_hashes: { out: AGAIN },
	page_text: { out: AGAIN },
	not_text: { out: 'marks on the text a page was read as, which is read again' },
	dupe_pairs: { out: AGAIN },
	download_queue: { out: QUEUE },
	episode_failures: { out: QUEUE },
	episode_marks: { out: AGAIN },
	link_candidates: { out: AGAIN },
	link_searches: { out: AGAIN },
	season_link_candidates: { out: AGAIN },
	season_link_searches: { out: AGAIN },
	tmdb_link_candidates: { out: AGAIN },
	tmdb_surroundings: { out: AGAIN },
	series_relations: { out: AGAIN },
	ranobe_candidates: { out: AGAIN },
	ranobe_searches: { out: AGAIN },
	ranobe_suggestions: { out: RANOBE },
	ranobe_units: { out: RANOBE },
	ranobe_work_suggestions: { out: RANOBE },
	ranobe_work_units: { out: RANOBE },
	ranobe_works: { out: RANOBE },
	tracker_state: { out: TRACKER },
	tracker_sends: { out: TRACKER },
	season_tracker_state: { out: TRACKER },
	season_tracker_sends: { out: TRACKER }
} as const satisfies Record<string, Table>;

export type TableName = keyof typeof TABLES;

const names = new Map<string, string>();
/** A column's name in the file: `added_at` is `addedAt`. Kept, since it is asked for every value of every row. */
export function camel(column: string): string {
	let name = names.get(column);
	if (name === undefined) {
		name = column.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
		names.set(column, name);
	}
	return name;
}

/** The columns of a table that are in, and the shape they take in the file. */
export type Columns = { names: string[]; shape: Shape; sql: string };
export function columnsOf(table: TableName): Columns {
	const t: Table = TABLES[table];
	if (!('cols' in t)) throw new Error(`${table} is not in a library file`);
	const names = Object.keys(t.cols);
	return {
		names,
		shape: Object.fromEntries(names.map((n) => [camel(n), t.cols[n]])),
		sql: names.join(', ')
	};
}
