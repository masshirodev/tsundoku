import { getDb } from './db.ts';

/**
 * The library's own preferences (the SETTINGS screen; migration 24's `settings`),
 * as opposed to a device's (the READING sheet, in each browser): the language
 * a folded book opens in (doc/EDITIONS.md), when the download queue was paused
 * from tsundoku (doc/DOWNLOADS.md; '' while it isn't), and the languages
 * BROWSE lists sources in (doc/BROWSE.md).
 */
const DEFAULTS = {
	edition_language: 'english',
	downloads_paused_at: '',
	// The languages BROWSE lists sources in, and the available extensions open
	// filtered to (doc/BROWSE.md). 'en' only until the install's first BROWSE
	// visit writes the visiting device's language beside it
	// (`seedBrowseLanguages`); an install from before migration 85 keeps
	// 'en,ja', which that rung wrote for it.
	browse_languages: 'en',
	// The height episodes download at (doc/ANIME.md, "Downloading"; default 3).
	anime_download_quality: '1080',
	// The rest are the SETTINGS page's (doc/SETTINGS.md). Where a
	// series of each kind starts reading, until it remembers its own.
	mode_manga: 'rtl',
	mode_manhwa: 'vertical',
	mode_doujin: 'rtl',
	mode_novel: 'paged',
	// What every anime starts in. '' is FOLLOW THE PLAYER: the last choice made
	// on any anime stands in (anime_last), else the source's original.
	anime_audio_default: '',
	anime_subs_default: '',
	// How every subtitle line looks, the TV's too (doc/ANIME.md, "Subtitles"):
	// JSON of the five controls, '' for today's look.
	anime_sub_look: '',
	// The player's last choice on any anime, with where and when: JSON, or ''.
	anime_last: '',
	// Audio a download keeps beside the original, comma-separated; '' keeps
	// every track. Subtitles: 'all', or 'audio' for the same languages.
	anime_download_audio: '',
	anime_download_subs: 'all',
	// GET STARTED's skipped steps (doc/ONBOARDING.md): a JSON list,
	// kept on the computer so the PC and a paired phone show the same list.
	start_skipped: '[]',
	// A TMDB key typed in SETTINGS › CATALOGUES (doc/LINKS.md, "Which
	// catalogue"): the install's own, '' for none. The environment's
	// (TMDB_API_RC_TOKEN, TMDB_API_KEY) wins when it has one, so a key the
	// environment provides is never overridden from a screen. Beside it,
	// when it last passed TMDB's check and when TMDB last refused it.
	tmdb_key: '',
	tmdb_key_checked_at: '',
	tmdb_key_refused_at: '',
	// Ranobe's token typed in SETTINGS › CATALOGUES (service-tokens.ts), '' for
	// none. The environment's RANOBE_TOKEN wins when it has one, as TMDB's does.
	ranobe_token: '',
	// Kumiko's token and the deck mined words go to, typed in SETTINGS ›
	// CATALOGUES (service-tokens.ts), '' for none. The environment's
	// KUMIKO_TOKEN, with its KUMIKO_DECK, wins as a pair when it names a token.
	kumiko_token: '',
	kumiko_deck: '',
	// The last library file saved (doc/LIBRARY-FILE.md, "What is remembered"):
	// JSON, or ''. It says how many hidden series went in, so it reaches a page
	// only through `lastSaved` (library-file/record.ts).
	library_file_saved: '',
	// Whether to remind about it (library-file/remind.ts): JSON, or ''.
	library_file_reminder: ''
} as const;
export type SettingKey = keyof typeof DEFAULTS;

export function getSetting(key: SettingKey): string {
	const row = getDb().prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
		{ value: string } | undefined;
	return row?.value ?? DEFAULTS[key];
}

/** Is this one of the library's keys? (The page posts them by name.) */
export const isSettingKey = (key: string): key is SettingKey => key in DEFAULTS;

export const settingDefault = (key: SettingKey): string => DEFAULTS[key];

/** Back to the default: the row goes, so a later change of default reaches it. */
export function clearSetting(key: SettingKey): void {
	getDb().prepare(`DELETE FROM settings WHERE key = ?`).run(key);
}

/** Whether the user set it, as opposed to it standing at its default. */
export function isSet(key: SettingKey): boolean {
	return !!getDb().prepare(`SELECT 1 FROM settings WHERE key = ?`).get(key);
}

export function setSetting(key: SettingKey, value: string): void {
	getDb()
		.prepare(
			`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`
		)
		.run(key, value);
}

/** SETTINGS' own pattern for a language BROWSE can list (`browseLanguage`), lowercased. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/;

/** The language tags an `Accept-Language` header names, best first; `*` and q=0 left out. */
function acceptedTags(header: string): string[] {
	return header
		.split(',')
		.map((part, i) => {
			const [tag, ...params] = part.split(';').map((x) => x.trim());
			const q = params.find((p) => /^q=/i.test(p));
			const weight = q ? Number(q.slice(2)) : 1;
			return { tag, weight: Number.isFinite(weight) ? weight : 0, i };
		})
		.filter((t) => t.tag && t.tag !== '*' && t.weight > 0)
		.sort((a, b) => b.weight - a.weight || a.i - b.i)
		.map((t) => t.tag);
}

/**
 * BROWSE's first languages (doc/BROWSE.md, "Which sources"), from the device
 * that first opens it: its language by doc/I18N.md's order (the APP LANGUAGE
 * cookie's choice, else the best tag of `Accept-Language`), plus `en`. The tag
 * is lowercased, and a tag with a region brings its primary language too, since
 * a source says `pt-BR` or `es-419` where another says `pt` or `es`; an English
 * tag is `en` alone; `en` comes last, once. A tag SETTINGS could not toggle
 * (not its pattern) is passed over. So `pt-BR` is `pt-br,pt,en`, `en-US` is
 * `en`, and no language at all is `en`.
 */
export function firstBrowseLanguages(
	choice: string | null | undefined,
	acceptLanguage: string | null | undefined
): string {
	const tag = [choice ?? '', ...acceptedTags(acceptLanguage ?? '')]
		.map((t) => t.trim().toLowerCase())
		.find((t) => LANGUAGE_TAG.test(t));
	const primary = tag?.split('-')[0];
	const out = !tag || primary === 'en' ? [] : [tag, primary!];
	return [...new Set([...out, 'en'])].join(',');
}

/**
 * Write BROWSE's first languages once, on the install's first visit to BROWSE or
 * EXTENSIONS, if they were never chosen. The setting is the install's, not the
 * device's, so whichever device opens either first (a paired phone, a TV)
 * decides it, until SETTINGS changes it. `DO NOTHING`, not `setSetting`'s upsert: two first
 * visits at once, or a choice made in between, keep whichever row came first.
 * Answers whether it wrote.
 */
export function seedBrowseLanguages(
	choice: string | null | undefined,
	acceptLanguage: string | null | undefined
): boolean {
	return (
		getDb()
			.prepare(
				`INSERT INTO settings (key, value) VALUES ('browse_languages', ?) ON CONFLICT (key) DO NOTHING`
			)
			.run(firstBrowseLanguages(choice, acceptLanguage)).changes > 0
	);
}
