import { KINDS } from '../library/kinds.ts';
import { validLook } from '../library/player.ts';
import {
	flag,
	needed,
	oneOf,
	oneOfOrNull,
	orNull,
	text,
	type Field,
	type Shape
} from './fields.ts';
import { damaged } from './refusal.ts';

/**
 * The library's settings a file holds: a list of names, never a copy of the
 * `settings` table, which also holds keys, sources' ids and bookkeeping
 * (doc/LIBRARY-FILE.md, "Settings"). A value that its row would not take is
 * passed over in both directions, as if it were never set.
 */

const READING = /^(rtl|ltr|vertical|paged|scroll)$/;
/** A track's language, as the player keeps it (anime/choices.ts, `isLang`). */
const LANG = /^[A-Z]{2,3}(-[A-Z0-9]{1,4}){0,2}$/;

/**
 * Every key of `settings` that goes in as it is, and what it may be: the ALL
 * DEVICES rows, and BROWSE's languages, which its own panel sets. Spelled here
 * rather than read from settings/catalog.ts, which brings the app's words with
 * it; `tests/library-file-domain.spec.ts` holds the two together.
 */
const IN: Record<string, (v: string) => boolean> = {
	mode_manga: (v) => READING.test(v),
	mode_manhwa: (v) => READING.test(v),
	mode_doujin: (v) => READING.test(v),
	mode_novel: (v) => READING.test(v),
	anime_audio_default: (v) => v === '' || LANG.test(v),
	anime_subs_default: (v) => v === '' || v === 'off' || LANG.test(v),
	anime_sub_look: (v) => {
		try {
			return validLook(JSON.parse(v)) !== null;
		} catch {
			return false;
		}
	},
	anime_download_quality: (v) => /^\d{3,4}$/.test(v),
	anime_download_audio: (v) => /^$|^[A-Z-]{2,10}(,[A-Z-]{2,10}){0,30}$/.test(v),
	anime_download_subs: (v) => v === 'all' || v === 'audio',
	edition_language: (v) => /^[a-z]{2,30}$/.test(v),
	browse_languages: (v) =>
		/^[a-z]{2,3}(-[a-z0-9]{2,8})*(,[a-z]{2,3}(-[a-z0-9]{2,8})*){0,199}$/.test(v)
};
export const SETTINGS_IN: readonly string[] = Object.keys(IN);

/** The player's last choice goes in too, without the series it was made on (`lastChoice`). */
export const LAST_CHOICE = 'anime_last';

/** The other keys the table holds by name, and why each stays. A source's are in SOURCE_SWITCHES. */
export const SETTINGS_OUT: Record<string, string> = {
	tmdb_key: 'a secret',
	tmdb_key_checked_at: 'about the key',
	tmdb_key_refused_at: 'about the key',
	ranobe_token: 'a secret',
	kumiko_token: 'a secret',
	kumiko_deck: 'about the token',
	reveal_key: 'a secret',
	downloads_paused_at: 'this install’s own queue',
	library_file_saved: 'about this install’s own files, and it tells of hidden series',
	library_file_reminder: 'this install’s own reminder',
	start_skipped: 'this install’s own first steps',
	link_pass_until: 'bookkeeping',
	ranobe_pass_at: 'bookkeeping'
};

export const settingFits = (key: string, value: string): boolean =>
	Object.hasOwn(IN, key) && IN[key](value);

type Choice = { v: string | null; at: number };
export type LastChoice = { audio?: Choice; subs?: Choice };

/** The player's last choices that are ones, by the player's own rule (anime/choices.ts, `cleanChoice`). */
export function lastChoice(v: unknown): LastChoice {
	const out: LastChoice = {};
	if (typeof v !== 'object' || v === null) return out;
	for (const what of ['audio', 'subs'] as const) {
		const c = Object.hasOwn(v, what) ? (v as Record<string, Choice | undefined>)[what] : undefined;
		if (typeof c !== 'object' || c === null || !Number.isInteger(c.at)) continue;
		const fits = typeof c.v === 'string' ? LANG.test(c.v) : c.v === null && what === 'subs';
		if (fits) out[what] = { v: c.v, at: c.at };
	}
	return out;
}

/** The `settings` record's values: names and text, checked one by one by the reader. */
export const settingsField: Field<Record<string, string>> = {
	def: {},
	read(v) {
		if (typeof v !== 'object' || v === null || Array.isArray(v))
			throw damaged('settings that aren’t an object');
		const out: Record<string, string> = {};
		for (const key of SETTINGS_IN) {
			const value = Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined;
			if (typeof value === 'string' && value.length <= 10_000 && settingFits(key, value))
				out[key] = value;
		}
		return out;
	},
	mend: (v) => v as Record<string, string>
};

/**
 * A source's own rows of `settings`, whose key ends in its id, and the name
 * each has on the `source` record. `telling` ones say something of hidden
 * series, so they go only in a file that holds those.
 */
export const SOURCE_SWITCHES = [
	{ prefix: 'source.hidden:', as: 'hidden', telling: true },
	{ prefix: 'source.added-hidden:', as: 'addedHidden', telling: true },
	{ prefix: 'source.off-history:', as: 'offHistory', telling: false },
	{ prefix: 'source.never-tracked:', as: 'neverTracked', telling: false },
	{ prefix: 'source.pinned:', as: 'pinned', telling: false },
	{ prefix: 'source.kind:', as: 'serves', telling: false }
] as const;

const SOURCE_ID = /^(ln:)?[A-Za-z0-9._-]{1,400}$/;
export const isSourceId = (v: string) => SOURCE_ID.test(v);
const sourceId: Field<string> = {
	...needed(text(500)),
	read(v) {
		if (typeof v !== 'string' || !isSourceId(v)) throw damaged('a source’s id');
		return v;
	}
};

export const SOURCE: Shape = {
	id: sourceId,
	name: text(1_000),
	lang: text(40),
	/** Its extension's package; null for an LNReader plugin's, and for one no longer installed. */
	extension: orNull(text(500)),
	...Object.fromEntries(SOURCE_SWITCHES.map((s) => [s.as, flag])),
	serves: oneOfOrNull(KINDS)
};

export const EDITIONS = ['self', 'web', 'local'] as const;
export const edition = oneOf(EDITIONS);
