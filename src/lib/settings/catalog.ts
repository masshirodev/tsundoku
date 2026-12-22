/**
 * Every setting, once (doc/SETTINGS.md): where
 * it's kept, what it starts as, and how the SETTINGS page draws it. Pure, so
 * the page, the readers and the server agree on one list.
 *
 * Three places a value is kept, as the page's legend says them:
 *
 * - **library**: the workstation's `settings` table, one value everywhere
 *   (ALL DEVICES), or a default a series can differ from (DEFAULT · EVERY
 *   DEVICE).
 * - **device**: this browser's storage, mirrored on the workstation per
 *   device, so the page can show and
 *   change another device's.
 * - **episode**: SPEED, which every episode starts at 1×; listed, not set.
 */

import { ENDONYMS, LOCALES } from '../i18n/locale.ts';
import { lookSummary, readLook, TODAYS_LOOK } from '../library/player.ts';
import type { Edition } from '../library/start.ts';
import { defaultScope } from '../web/words.ts';
import { kindName } from '../i18n/kinds.ts';
import { m } from '../paraglide/messages.js';

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export type ValueDef = {
	where: 'library' | 'device';
	/** library: the `settings` key; device: the browser's storage key. */
	key: string;
	/** A field of a stored object: the text reader keeps its settings as one. */
	field?: string;
	def: Json;
	/** How the value reads in a band ("125%", "ON"), when the options don't say. */
	label?: (v: Json) => string;
	/**
	 * A key whose value stands for this one while this one is absent: an
	 * older build's shared key that a device may still hold an answer in.
	 * Such a value is never removed (`writeValue`), so its key is absent
	 * only on a device that has never stored it.
	 */
	fallbackKey?: string;
};

const pct = (v: Json) => `${Math.round(Number(v) * 100)}%`;
const onOff = (v: Json) => (v ? m.settings_on() : m.settings_off());

/** Every value a row sets, by id. */
export const VALUES = {
	// 01 — reading, images (the READING sheet's, ImageReader.svelte)
	'mode.manga': { where: 'library', key: 'mode_manga', def: 'rtl' },
	'mode.manhwa': { where: 'library', key: 'mode_manhwa', def: 'vertical' },
	'mode.doujin': { where: 'library', key: 'mode_doujin', def: 'rtl' },
	'reader.fit': { where: 'device', key: 'tsundoku.reader.fit', def: 'screen' },
	'zoom.paged.phone': {
		where: 'device',
		key: 'tsundoku.reader.zoom.paged.phone',
		def: 1,
		label: pct
	},
	'zoom.paged.wide': {
		where: 'device',
		key: 'tsundoku.reader.zoom.paged.wide',
		def: 1,
		label: pct
	},
	'zoom.double.phone': {
		where: 'device',
		key: 'tsundoku.reader.zoom.double.phone',
		def: 1,
		label: pct
	},
	'zoom.double.wide': {
		where: 'device',
		key: 'tsundoku.reader.zoom.double.wide',
		def: 1,
		label: pct
	},
	'zoom.vertical.phone': {
		where: 'device',
		key: 'tsundoku.reader.zoom.vertical.phone',
		def: 1,
		label: pct
	},
	'zoom.vertical.wide': {
		where: 'device',
		key: 'tsundoku.reader.zoom.vertical.wide',
		def: 1,
		label: pct
	},
	'reader.spreads': { where: 'device', key: 'tsundoku.reader.spreads', def: false, label: onOff },
	'reader.crop': { where: 'device', key: 'tsundoku.reader.crop', def: false, label: onOff },
	'reader.wide': { where: 'device', key: 'tsundoku.reader.wide', def: 'fit' },
	'reader.sides': { where: 'device', key: 'tsundoku.reader.sides', def: 0 },
	// The strip runs on into the next chapter, or stops at the end.
	'reader.chapters': { where: 'device', key: 'tsundoku.reader.chapters', def: 'run' },
	// A button back to the chapter's top, off unless asked for.
	'reader.top': { where: 'device', key: 'tsundoku.reader.top', def: false, label: onOff },
	// The tap zones over the page as a paged chapter opens (doc/READER.md, "Touch").
	'reader.zones': { where: 'device', key: 'tsundoku.reader.zones', def: true, label: onOff },
	'reader.blocks': { where: 'device', key: 'tsundoku.reader.blocks', def: 'controls' },
	// Both readers', off by default. The player has its own below.
	'reader.cursor': { where: 'device', key: 'tsundoku.reader.cursor', def: false, label: onOff },
	// Shared by both readers: it's about the room, not the book.
	'reader.dim': { where: 'device', key: 'tsundoku.reader.dim', def: 0, label: pct },
	// 02 — reading, novels (TextSheet.svelte; one stored object)
	'layout.novel': { where: 'library', key: 'mode_novel', def: 'paged' },
	'text.theme': { where: 'device', key: 'tsundoku.text.settings', field: 'theme', def: 'dark' },
	'text.font': { where: 'device', key: 'tsundoku.text.settings', field: 'font', def: 'serif' },
	'text.size': {
		where: 'device',
		key: 'tsundoku.text.settings',
		field: 'size',
		def: null,
		label: (v) => (v === null ? m.settings_value_devices() : m.settings_value_px({ n: String(v) }))
	},
	'text.margins': {
		where: 'device',
		key: 'tsundoku.text.settings',
		field: 'margins',
		def: 'normal'
	},
	'text.columns': {
		where: 'device',
		key: 'tsundoku.text.settings',
		field: 'columns',
		def: true,
		label: onOff
	},
	'text.justify': {
		where: 'device',
		key: 'tsundoku.text.settings',
		field: 'justify',
		def: true,
		label: onOff
	},
	'text.furigana': {
		where: 'device',
		key: 'tsundoku.text.settings',
		field: 'furigana',
		def: 'all'
	},
	// 03 — watching (VideoPlayer.svelte). '' is FOLLOW THE PLAYER, the "none set" state.
	'anime.audio': { where: 'library', key: 'anime_audio_default', def: '' },
	'anime.subs': { where: 'library', key: 'anime_subs_default', def: '' },
	// How every subtitle line looks, the TV's too: one look, the five
	// controls as an object (player.ts' SubLook), stored as JSON.
	'anime.look': {
		where: 'library',
		key: 'anime_sub_look',
		def: { ...TODAYS_LOOK },
		label: (v) => lookSummary(readLook(JSON.stringify(v)))
	},
	// Null: the highest the server offers.
	'anime.quality': { where: 'device', key: 'tsundoku:anime:quality', def: null },
	// A stall never drops to a lower quality; it waits, and only moves to a
	// server where the quality this device's cap picks is the chosen one or
	// better (a server's best above the cap is no move).
	'anime.keep': { where: 'device', key: 'tsundoku:anime:keep', def: false, label: onOff },
	'anime.dim': { where: 'device', key: 'tsundoku:anime:dim', def: 0, label: pct },
	// What the next episode starts at: 0 to 1, as a <video>'s volume. Mute
	// is never kept, so a muted episode can't leave the next one silent.
	'anime.volume': { where: 'device', key: 'tsundoku:anime:volume', def: 1, label: pct },
	// Its own key because the player's default is on and the readers' off: one key
	// with two defaults is what made SETTINGS say OFF while the player hid it.
	// The readers' key stood for the player's in older builds (src/lib/reader/cursor.ts).
	'anime.cursor': {
		where: 'device',
		key: 'tsundoku:anime:cursor',
		def: true,
		label: onOff,
		fallbackKey: 'tsundoku.reader.cursor'
	},
	// 04 — downloading
	'dl.quality': { where: 'library', key: 'anime_download_quality', def: '1080' },
	// The languages kept beside the original; '' keeps every one.
	'dl.audio': {
		where: 'library',
		key: 'anime_download_audio',
		def: '',
		label: (v) =>
			!v ? m.settings_value_all() : v === 'ORIGINAL' ? m.settings_value_original() : String(v)
	},
	'dl.subs': { where: 'library', key: 'anime_download_subs', def: 'all' },
	// 05 — library
	'edition.language': { where: 'library', key: 'edition_language', def: 'english' },
	// 08 — devices: the theme cookie, mirrored like any device value.
	theme: { where: 'device', key: 'tsundoku.theme', def: 'dark' },
	// The language, a cookie the server reads (doc/I18N.md); AUTO follows the browser.
	lang: { where: 'device', key: 'tsundoku.lang', def: 'auto' }
} as const satisfies Record<string, ValueDef>;

export type ValueId = keyof typeof VALUES;

export const valueDef = (id: ValueId): ValueDef => VALUES[id];

/** The library's keys the page may write: anything else is refused. */
export const LIBRARY_KEYS = Object.values(VALUES as Record<string, ValueDef>)
	.filter((v) => v.where === 'library')
	.map((v) => v.key);

/** Every key a device keeps, as its storage names it: what the device record mirrors. */
export const DEVICE_KEYS = [
	...new Set(
		Object.values(VALUES as Record<string, ValueDef>)
			.filter((v) => v.where === 'device')
			.map((v) => v.key)
	)
];

export const equal = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/** Off its default: what earns the accent rule and RESET. Unset is the default. */
export const isChanged = (id: ValueId, v: Json | undefined) =>
	v !== undefined && !equal(v, valueDef(id).def);

// ---- the rows ---------------------------------------------------------------------------

export type Opt = { value: Json; label: string; short?: string };

export type Control =
	/** Segments; several groups on one row (MODE's three kinds, SUBTITLES' track and size). */
	| { type: 'seg'; groups: { k?: string; value: ValueId; opts: Opt[] }[] }
	/** Several of a set (AUDIO KEPT, BROWSE's LANGUAGES). */
	| { type: 'chips'; value: ValueId | 'browse.languages' }
	/** − value + for each kept zoom. */
	| { type: 'zoom'; cells: { h: string; value: ValueId }[] }
	/** A − / + stepper with the value between (novel SIZE). */
	| { type: 'step'; value: ValueId }
	/** The subtitle look: SIZE's stepper, four groups and a preview, one value. */
	| { type: 'look'; value: ValueId }
	/** Shown, set elsewhere: DIM, SPEED. */
	| { type: 'info'; value: ValueId | 'speed' }
	/** A catalogue's sign-in, a device: the page's own rows, drawn from the server's data. */
	| { type: 'account'; id: string };

export type Where = 'all' | 'device' | 'default' | 'episode';

export type RowDef = {
	id: string;
	label: string;
	/**
	 * The phone's shorter label, for a word wider than its 84px column
	 * (nine letters and up). The full one stays the row's text; CSS draws this.
	 */
	short?: string;
	where: Where;
	control: Control;
	meta?: string;
	/** What RESET goes back to, when RESET alone doesn't say it. */
	reset?: string;
	/** A default a series can differ from: whose overrides are counted (N SERIES DIFFER →). */
	overrides?: 'mode' | 'audio' | 'subs' | 'edition';
};

export type SectionId =
	| 'images'
	| 'novels'
	| 'watching'
	| 'downloading'
	| 'library'
	| 'catalogues'
	| 'browse'
	| 'devices'
	| 'phone';

export type SectionDef = {
	id: SectionId;
	n: string;
	title: string;
	/** The phone's shorter name (READING · IMAGES). */
	short?: string;
	/** What `/settings <word>` lands on. */
	words: string[];
	/**
	 * Portuguese words that land here too, in every language: a reader who
	 * switches language keeps every word that worked. Matched after `words`
	 * when only the start is typed, so no alias takes a prefix an English
	 * word already answered (`l` is still LIBRARY's, not LEITURA's).
	 */
	aliases: string[];
	rows: RowDef[];
};

const modes = (): Opt[] => [
	{ value: 'rtl', label: m.settings_opt_rtl() },
	{ value: 'ltr', label: m.settings_opt_ltr() },
	{ value: 'vertical', label: m.settings_opt_vertical() }
];
const offOn = (): Opt[] => [
	{ value: false, label: m.settings_off() },
	{ value: true, label: m.settings_on() }
];

/** The languages a track can be, as the player names them. */
export const TRACK_LANGS = ['JA', 'EN', 'ES', 'PT', 'FR', 'DE', 'IT', 'AR', 'KO', 'ZH'] as const;

/** AUDIO KEPT's value for the original alone: '' already means every track. */
export const ORIGINAL_ONLY = 'ORIGINAL';

/**
 * AUDIO KEPT's value read: null keeps every track (''), [] the original
 * alone (ORIGINAL), else the languages kept beside it.
 */
export function keptOf(v: string): string[] | null {
	if (!v) return null;
	if (v.toUpperCase() === ORIGINAL_ONLY) return [];
	return parseKept(v);
}

/** AUDIO KEPT's languages, comma-separated: the known ones only. */
export function parseKept(v: string): string[] {
	return v
		.split(',')
		.map((l) => l.trim().toUpperCase())
		.filter((l) => (TRACK_LANGS as readonly string[]).includes(l));
}

/**
 * Every section and its rows, built per call: the words are the reader's
 * language, which is per request on the server (doc/I18N.md), so a list made
 * at import would be English for everyone. Everything that is not a word
 * (`id`, `n`, `where`, the controls' values, `words`) is the same on every call.
 */
export function sections(): SectionDef[] {
	return [
		{
			id: 'images',
			n: '01',
			title: m.settings_s_images(),
			short: m.settings_s_images_short(),
			words: ['reading', 'images', 'manga', 'manhwa', 'reader'],
			aliases: ['leitura', 'imagens', 'mangá', 'leitor'],
			rows: [
				{
					id: 'mode',
					label: m.settings_row_mode(),
					where: 'default',
					overrides: 'mode',
					control: {
						type: 'seg',
						groups: [
							{ k: kindName('manga'), value: 'mode.manga', opts: modes() },
							{ k: kindName('manhwa'), value: 'mode.manhwa', opts: modes() },
							{ k: kindName('doujin'), value: 'mode.doujin', opts: modes() }
						]
					},
					meta: m.settings_meta_mode()
				},
				{
					id: 'fit',
					label: m.settings_row_fit(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.fit',
								opts: [
									{ value: 'width', label: m.settings_opt_width() },
									{ value: 'height', label: m.settings_opt_height() },
									{ value: 'screen', label: m.settings_opt_screen() }
								]
							}
						]
					},
					meta: m.settings_meta_fit()
				},
				{
					id: 'zoom',
					label: m.settings_row_zoom(),
					where: 'device',
					control: {
						type: 'zoom',
						cells: [
							{ h: m.settings_zoom_paged_phone(), value: 'zoom.paged.phone' },
							{ h: m.settings_zoom_paged_wide(), value: 'zoom.paged.wide' },
							{ h: m.settings_zoom_double_phone(), value: 'zoom.double.phone' },
							{ h: m.settings_zoom_double_wide(), value: 'zoom.double.wide' },
							{ h: m.settings_zoom_vertical_phone(), value: 'zoom.vertical.phone' },
							{ h: m.settings_zoom_vertical_wide(), value: 'zoom.vertical.wide' }
						]
					},
					meta: m.settings_meta_zoom(),
					reset: m.settings_reset_zoom()
				},
				{
					id: 'spreads',
					label: m.settings_row_spreads(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'reader.spreads', opts: offOn() }] },
					meta: m.settings_meta_landscape_paged()
				},
				{
					id: 'crop',
					label: m.settings_row_crop(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'reader.crop', opts: offOn() }] },
					meta: m.settings_meta_crop()
				},
				{
					id: 'wide',
					label: m.settings_row_wide(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.wide',
								opts: [
									{ value: 'fit', label: m.settings_opt_whole() },
									{ value: 'split', label: m.settings_opt_split() },
									{ value: 'rotate', label: m.settings_opt_rotate() }
								]
							}
						]
					}
				},
				{
					id: 'sides',
					label: m.settings_row_sides(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.sides',
								opts: [
									{ value: 0, label: m.settings_opt_none() },
									{ value: 10, label: '10%' },
									{ value: 20, label: '20%' },
									{ value: 30, label: '30%' }
								]
							}
						]
					},
					meta: m.settings_meta_vertical_only()
				},
				{
					id: 'chapters',
					label: m.settings_row_chapters(),
					short: m.settings_row_chapters_short(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.chapters',
								opts: [
									{ value: 'run', label: m.settings_opt_run_on() },
									{
										value: 'stop',
										label: m.settings_opt_stop(),
										short: m.settings_opt_stop_short()
									}
								]
							}
						]
					},
					meta: m.settings_meta_chapters()
				},
				{
					id: 'top',
					label: m.settings_row_top(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.top',
								opts: [
									{ value: false, label: m.settings_off() },
									{ value: true, label: m.settings_on() }
								]
							}
						]
					},
					meta: m.settings_meta_top()
				},
				{
					id: 'zones',
					label: m.settings_row_zones(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.zones',
								opts: [
									{ value: false, label: m.settings_off() },
									{ value: true, label: m.settings_on() }
								]
							}
						]
					},
					meta: m.settings_meta_zones()
				},
				{
					id: 'blocks',
					label: m.settings_row_blocks(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'reader.blocks',
								opts: [
									{
										value: 'controls',
										label: m.settings_opt_with_controls(),
										short: m.settings_opt_controls_short()
									},
									{ value: 'always', label: m.settings_opt_always() },
									{ value: 'never', label: m.settings_opt_never() }
								]
							}
						]
					},
					meta: m.settings_meta_blocks()
				},
				{
					id: 'cursor',
					label: m.settings_row_cursor(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'reader.cursor', opts: offOn() }] },
					meta: m.settings_meta_cursor()
				},
				{
					id: 'dim',
					label: m.settings_row_dim(),
					where: 'device',
					control: { type: 'info', value: 'reader.dim' },
					meta: m.settings_meta_dim()
				}
			]
		},
		{
			id: 'novels',
			n: '02',
			title: m.settings_s_novels(),
			words: ['novels', 'novel', 'text', 'books'],
			aliases: ['texto', 'livros'],
			rows: [
				{
					id: 'layout',
					label: m.settings_row_layout(),
					where: 'default',
					overrides: 'mode',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'layout.novel',
								opts: [
									{ value: 'paged', label: m.settings_opt_paged() },
									{ value: 'scroll', label: m.settings_opt_scroll() }
								]
							}
						]
					},
					meta: m.settings_meta_layout()
				},
				{
					id: 'page',
					label: m.settings_row_page(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'text.theme',
								opts: [
									{ value: 'dark', label: m.settings_opt_dark() },
									{ value: 'paper', label: m.settings_opt_paper() }
								]
							}
						]
					}
				},
				{
					id: 'typeface',
					label: m.settings_row_typeface(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'text.font',
								opts: [
									{ value: 'serif', label: 'PLEX SERIF' },
									{ value: 'sans', label: 'PLEX SANS' },
									// The text reader's TEXT_FONTS, in its order.
									{ value: 'opendyslexic', label: 'OPENDYSLEXIC' }
								]
							}
						]
					}
				},
				{
					id: 'size',
					label: m.settings_row_size(),
					where: 'device',
					control: { type: 'step', value: 'text.size' },
					meta: m.settings_meta_size(),
					reset: m.settings_reset_size()
				},
				{
					id: 'margins',
					label: m.settings_row_margins(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'text.margins',
								opts: [
									{ value: 'narrow', label: m.settings_opt_narrow() },
									{ value: 'normal', label: m.settings_opt_normal() },
									{ value: 'wide', label: m.settings_opt_wide() }
								]
							}
						]
					}
				},
				{
					id: 'columns',
					label: m.settings_row_columns(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'text.columns', opts: offOn() }] },
					meta: m.settings_meta_landscape_paged()
				},
				{
					id: 'justify',
					label: m.settings_row_justify(),
					short: m.settings_row_justify_short(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'text.justify', opts: offOn() }] },
					meta: m.settings_meta_justify()
				},
				{
					id: 'furigana',
					label: m.settings_row_furigana(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'text.furigana',
								opts: [
									{ value: 'all', label: m.settings_opt_all() },
									{
										value: 'unknown',
										label: m.settings_opt_unknown(),
										short: m.settings_opt_unknown_short()
									},
									{ value: 'none', label: m.settings_opt_none() }
								]
							}
						]
					},
					meta: m.settings_meta_furigana()
				}
			]
		},
		{
			id: 'watching',
			n: '03',
			title: m.settings_s_watching(),
			words: ['watching', 'anime', 'player', 'video'],
			aliases: ['assistir', 'vídeo', 'legendas'],
			rows: [
				{
					id: 'audio',
					label: m.settings_row_audio(),
					where: 'default',
					overrides: 'audio',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'anime.audio',
								opts: [
									{
										value: '',
										label: m.settings_opt_follow(),
										short: m.settings_opt_follow_short()
									},
									{ value: 'JA', label: 'JA' },
									{ value: 'EN', label: 'EN' },
									{ value: 'ES', label: 'ES' }
								]
							}
						]
					},
					reset: m.settings_reset_follow()
				},
				{
					id: 'subtitles',
					label: m.settings_row_subtitles(),
					short: m.settings_row_subtitles_short(),
					where: 'default',
					overrides: 'subs',
					control: {
						type: 'seg',
						groups: [
							{
								k: m.settings_group_track(),
								value: 'anime.subs',
								opts: [
									{
										value: '',
										label: m.settings_opt_follow(),
										short: m.settings_opt_follow_short()
									},
									{ value: 'off', label: m.settings_off() },
									{ value: 'EN', label: 'EN' },
									{ value: 'JA', label: 'JA' }
								]
							}
						]
					},
					reset: m.settings_reset_follow()
				},
				{
					id: 'look',
					label: m.settings_row_look(),
					where: 'all',
					control: { type: 'look', value: 'anime.look' },
					meta: m.settings_meta_look(),
					reset: m.settings_reset_look()
				},
				{
					id: 'quality',
					label: m.settings_row_quality(),
					short: m.settings_row_quality_short(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'anime.quality',
								opts: [
									{ value: null, label: m.settings_opt_highest() },
									{ value: 1080, label: '1080P' },
									{ value: 720, label: '720P' },
									{ value: 360, label: '360P' }
								]
							}
						]
					},
					meta: m.settings_meta_quality()
				},
				{
					id: 'keep-quality',
					label: m.settings_row_never_lower(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'anime.keep', opts: offOn() }] },
					meta: m.settings_meta_never_lower()
				},
				{
					id: 'speed',
					label: m.settings_row_speed(),
					short: m.settings_row_speed_short(),
					where: 'episode',
					control: { type: 'info', value: 'speed' },
					meta: m.settings_meta_speed()
				},
				{
					id: 'player-dim',
					label: m.settings_row_dim(),
					where: 'device',
					control: { type: 'info', value: 'anime.dim' },
					meta: m.settings_meta_player_dim()
				},
				{
					id: 'player-volume',
					label: m.settings_row_volume(),
					where: 'device',
					control: { type: 'info', value: 'anime.volume' },
					meta: m.settings_meta_volume()
				},
				{
					id: 'player-cursor',
					label: m.settings_row_cursor(),
					where: 'device',
					control: { type: 'seg', groups: [{ value: 'anime.cursor', opts: offOn() }] },
					meta: m.settings_meta_player_cursor()
				}
			]
		},
		{
			id: 'downloading',
			n: '04',
			title: m.settings_s_downloading(),
			words: ['downloading', 'downloads', 'download'],
			aliases: ['baixados'],
			rows: [
				{
					id: 'episodes-at',
					label: m.settings_row_episodes_at(),
					short: m.settings_row_episodes_at_short(),
					where: 'all',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'dl.quality',
								opts: [
									{ value: '1080', label: '1080P' },
									{ value: '720', label: '720P' },
									{ value: '360', label: '360P' }
								]
							}
						]
					},
					meta: m.settings_meta_episodes_at()
				},
				{
					id: 'audio-kept',
					label: m.settings_row_audio_kept(),
					where: 'all',
					control: { type: 'chips', value: 'dl.audio' },
					meta: m.settings_meta_audio_kept(),
					reset: m.settings_reset_all_kept()
				},
				{
					id: 'subs-kept',
					label: m.settings_row_subs_kept(),
					short: m.settings_row_subs_kept_short(),
					where: 'all',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'dl.subs',
								opts: [
									{ value: 'all', label: m.settings_opt_all() },
									{ value: 'audio', label: m.settings_opt_as_audio() }
								]
							}
						]
					},
					meta: m.settings_meta_subs_kept()
				}
			]
		},
		{
			id: 'library',
			n: '05',
			title: m.name_library(),
			words: [
				'library',
				'editions',
				'languages',
				'report',
				'logs',
				'log',
				'bug',
				'import',
				'backup',
				'mihon',
				'save',
				'open',
				'file'
			],
			aliases: [
				'biblioteca',
				'edições',
				'edicoes',
				'relatório',
				'relatorio',
				'importar',
				'arquivo',
				'salvar'
			],
			rows: [
				{
					id: 'books-open-in',
					label: m.settings_row_books_open_in(),
					where: 'default',
					overrides: 'edition',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'edition.language',
								opts: [
									{ value: 'english', label: m.settings_opt_english(), short: 'EN' },
									{ value: 'japanese', label: m.settings_opt_japanese(), short: 'JA' },
									{ value: 'chinese', label: m.settings_opt_chinese(), short: 'ZH' },
									{ value: 'korean', label: m.settings_opt_korean(), short: 'KO' }
								]
							}
						]
					},
					meta: m.settings_meta_books_open_in()
				},
				// This library to a file (doc/LIBRARY-FILE.md, "The rows"); on a TV, no button.
				{
					id: 'save',
					label: m.settings_row_save(),
					where: 'all',
					control: { type: 'account', id: 'save' }
				},
				// A library file, or a phone app's backup, with when the last came in; on
				// a TV, no button (the TV never imports). The page draws its words.
				{
					id: 'import',
					label: m.settings_row_import(),
					where: 'all',
					control: { type: 'account', id: 'import' }
				}
			]
		},
		{
			id: 'catalogues',
			n: '06',
			title: m.settings_s_catalogues(),
			words: [
				'catalogues',
				'anilist',
				'mal',
				'ranobe',
				'tracking',
				'tmdb',
				'key',
				'films',
				'shows',
				'kumiko',
				'words'
			],
			aliases: ['catálogos', 'catalogos'],
			rows: [
				// TMDB first: films and shows, a key and no sign-in.
				{ id: 'tmdb', label: 'TMDB', where: 'all', control: { type: 'account', id: 'tmdb' } },
				{
					id: 'anilist',
					label: 'ANILIST',
					where: 'all',
					control: { type: 'account', id: 'anilist' }
				},
				{ id: 'mal', label: 'MAL', where: 'all', control: { type: 'account', id: 'mal' } },
				{ id: 'ranobe', label: 'RANOBE', where: 'all', control: { type: 'account', id: 'ranobe' } },
				// Where WORDS sends mined words: a token and a deck, no sign-in.
				{ id: 'kumiko', label: 'KUMIKO', where: 'all', control: { type: 'account', id: 'kumiko' } }
			]
		},
		{
			id: 'browse',
			n: '07',
			title: m.name_browse(),
			words: ['browse', 'sources', 'extensions', 'extensoes', 'extensões'],
			aliases: ['explorar', 'fontes'],
			rows: [
				{
					id: 'languages',
					label: m.settings_row_languages(),
					short: m.settings_row_languages_short(),
					where: 'all',
					control: { type: 'chips', value: 'browse.languages' },
					meta: m.settings_meta_languages()
				}
			]
		},
		{
			id: 'devices',
			n: '08',
			title: m.settings_s_devices(),
			words: ['devices', 'device', 'theme', 'language', 'idioma', 'wifi', 'wi-fi', 'phone', 'pair'],
			aliases: ['dispositivos', 'dispositivo', 'tema', 'celular', 'parear'],
			rows: [
				{
					id: 'theme',
					label: m.settings_row_theme(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'theme',
								opts: [
									{ value: 'dark', label: m.settings_opt_dark() },
									{ value: 'light', label: m.settings_opt_light() }
								]
							}
						]
					},
					meta: m.settings_meta_theme()
				},
				{
					id: 'lang',
					// Not LANGUAGE: 05 — LIBRARY has that row, the language folded books open in.
					label: m.settings_row_lang(),
					where: 'device',
					control: {
						type: 'seg',
						groups: [
							{
								value: 'lang',
								// Each language in its own words, so it's found by someone who can't read this page's.
								opts: [
									{ value: 'auto', label: m.settings_opt_auto() },
									...LOCALES.map((l) => ({ value: l, label: ENDONYMS[l] }))
								]
							}
						]
					},
					meta: m.settings_meta_lang()
				}
			]
		},
		{
			// The phone app's own: what it keeps of a computer's series. No rows
			// of the catalogue's, as nothing here is a stamped value: the app
			// holds the limit and the data choice, and the page draws the section
			// only where the app answers (doc/OFFLINE.md, "Kept on the phone").
			id: 'phone',
			n: '09',
			title: m.settings_s_phone(),
			words: ['kept', 'keep', 'limit', 'tablet'],
			aliases: ['guardados', 'limite'],
			rows: []
		}
	];
}

/** `/settings watching`: the section a word names, else none (the top of the page). */
export function sectionFor(word: string): SectionId | null {
	const w = word.trim().toLowerCase();
	if (!w) return null;
	const all = sections();
	return (
		all.find((s) => s.words.includes(w) || s.aliases.includes(w))?.id ??
		all.find((s) => s.words.some((x) => x.startsWith(w)))?.id ??
		all.find((s) => s.aliases.some((x) => x.startsWith(w)))?.id ??
		null
	);
}

/** The values a row sets. */
export function rowValues(row: RowDef): ValueId[] {
	const c = row.control;
	if (c.type === 'seg') return c.groups.map((g) => g.value);
	if (c.type === 'zoom') return c.cells.map((z) => z.value);
	if (c.type === 'step' || c.type === 'look') return [c.value];
	if (c.type === 'chips' && c.value !== 'browse.languages') return [c.value];
	// DIM and SPEED are shown, not set here; the accounts and BROWSE's languages
	// have their own actions and no default to go back to.
	return [];
}

export type Values = Partial<Record<ValueId, Json>>;

export const rowChanged = (row: RowDef, values: Values) =>
	rowValues(row).some((id) => isChanged(id, values[id]));

export const sectionChanged = (s: SectionDef, values: Values) =>
	s.rows.filter((r) => rowChanged(r, values)).length;

/** How a value reads in RESET's band: its option's label, else the row's own way. */
export function valueLabel(id: ValueId, v: Json | undefined): string {
	const val = v === undefined ? valueDef(id).def : v;
	for (const s of sections())
		for (const r of s.rows)
			if (r.control.type === 'seg')
				for (const g of r.control.groups)
					if (g.value === id) {
						const o = g.opts.find((o) => equal(o.value, val));
						if (o) return o.label;
					}
	const def = valueDef(id);
	if (def.label) return def.label(val);
	if (Array.isArray(val)) return val.length ? val.join(', ') : m.settings_value_all();
	return val === '' || val === null ? m.settings_value_none() : String(val).toUpperCase();
}

export type Move = { id: ValueId; label: string; from: string; to: string };

/**
 * What RESET (a row's) or RESET SECTION moves back to the default, for the
 * band that says so: "ZOOM 125% → 100% · CROP BORDERS ON → OFF". UNDO puts
 * these values back.
 */
export function resetMoves(rows: RowDef[], values: Values): Move[] {
	const out: Move[] = [];
	for (const r of rows)
		for (const id of rowValues(r))
			if (isChanged(id, values[id]))
				out.push({
					id,
					label: rowValues(r).length > 1 && r.control.type === 'seg' ? groupLabel(r, id) : r.label,
					from: valueLabel(id, values[id]),
					to: valueLabel(id, undefined)
				});
	return out;
}

function groupLabel(r: RowDef, id: ValueId): string {
	const g = r.control.type === 'seg' ? r.control.groups.find((g) => g.value === id) : undefined;
	return g?.k ? `${r.label} ${g.k}` : r.label;
}

export const movesLine = (moves: Move[]) =>
	moves.map((mv) => `${mv.label} ${mv.from} → ${mv.to}`).join(' · ');

// ---- where it applies ----------------------------------------------------------------------

export type DeviceKind = 'phone' | 'tablet' | 'desktop' | 'tv';

/** Every kind a device may be: what `/api/devices/sync` accepts and `devices.kind` allows (migration 59). */
export const DEVICE_KINDS: readonly DeviceKind[] = ['phone', 'tablet', 'desktop', 'tv'];

/** THIS TABLET, or THE DESKTOP when the page shows another device's. */
export const deviceName = (kind: DeviceKind, own: boolean) => (own ? THIS : THE)[kind]();

/** Each kind's own message: Portuguese says ESTE CELULAR but ESTA TV, O CELULAR but A TV. */
const THIS: Record<DeviceKind, () => string> = {
	phone: m.settings_this_phone,
	tablet: m.settings_this_tablet,
	desktop: m.settings_this_desktop,
	tv: m.settings_this_tv
};
const THE: Record<DeviceKind, () => string> = {
	phone: m.settings_the_phone,
	tablet: m.settings_the_tablet,
	desktop: m.settings_the_desktop,
	tv: m.settings_the_tv
};
const KIND_WORD: Record<DeviceKind, () => string> = {
	phone: m.settings_kind_phone,
	tablet: m.settings_kind_tablet,
	desktop: m.settings_kind_desktop,
	tv: m.settings_kind_tv
};

/** The scope cell's first words; `on`, the edition, says what a default is the default of. */
export function scopeLabel(row: RowDef, device: string, on: Edition = 'self'): string {
	if (row.where === 'all') return m.settings_scope_all();
	if (row.where === 'default') return defaultScope(on);
	if (row.where === 'episode') return m.settings_scope_episode();
	return row.control.type === 'zoom' ? m.settings_scope_per_screen({ device }) : device;
}

/**
 * The TV app (doc/ANDROID.md) appends `TsundokuTV/<version>` to its WebView's
 * user agent: the one sure sign a browser is a TV, since a page alone can't
 * tell a TV from a pointerless desktop.
 */
export const isTvApp = (ua: string) => /TsundokuTV\//i.test(ua);

/**
 * tsundoku's own Android app, on a TV (`TsundokuTV/<version>`) or on a phone or
 * tablet (`TsundokuApp/<version>`; doc/ANDROID.md). Being the app is a
 * flag beside the device's kind, never a kind of its own: a phone in the app
 * is still a phone, as its screen says.
 */
export const isTsundokuApp = (ua: string) => /Tsundoku(?:TV|App)\//i.test(ua);

/**
 * Which device the app's own pages are talking to, for their words and layout:
 * `/pair/tv` is both the TV's and the phone app's. Only the phone
 * app's token makes a phone or a tablet, told apart as `pairedLabel` does (an
 * Android WebView says Mobile on a phone, never on a tablet); the TV app, and
 * anything else that opens the page, is the TV the page was drawn for.
 */
export function appDevice(ua: string): 'tv' | 'phone' | 'tablet' {
	if (!/TsundokuApp\//i.test(ua)) return 'tv';
	return /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))
		? 'tablet'
		: 'phone';
}

/** The app's version from its user agent token ("2026.11.05"), or "" for a browser. */
export const appVersion = (ua: string) => /Tsundoku(?:TV|App)\/([^\s;)]+)/i.exec(ua)?.[1] ?? '';

/**
 * Whether a DEVICES row's stored label is the app's: what deviceLabel writes
 * for it ("Android phone · app 2026.11.05"). The label is the server's own
 * words, so this reads back exactly what it wrote, and an older row (a
 * browser's, or the TV's "Android TV · Chrome") is not.
 */
export const isAppLabel = (label: string) => / · app(?: |$)/.test(label);

/** A DEVICES row's label cell: the kind, plus · APP for the app's (PHONE · APP, TV · APP). */
export const deviceWord = (kind: DeviceKind, label: string) =>
	isAppLabel(label) ? m.settings_kind_app({ kind: KIND_WORD[kind]() }) : KIND_WORD[kind]();

/**
 * The kind of device a browser is: what its row in DEVICES is called. The
 * screen says phone, tablet or desktop; only the app's own user agent says TV
 * (doc/ANDROID.md). A wide page with no pointer is not enough — an unplugged
 * mouse reads the same — so `ua` is what makes a TV.
 */
export function deviceKind(o: { width: number; coarse: boolean; ua?: string }): DeviceKind {
	if (o.ua && isTvApp(o.ua)) return 'tv';
	if (o.width < 600) return 'phone';
	return o.coarse ? 'tablet' : 'desktop';
}

/**
 * "Android tablet · Chrome", from the browser's own words. `tv` is the TV
 * app's own user agent (doc/ANDROID.md), so a paired or synced TV reads as a TV
 * in DEVICES. The app, on any screen, says the app and its version where a
 * browser's name would be: "Android phone · app 2026.11.05", since inside the
 * app the browser is the WebView, which is no browser anybody chose.
 */
export function deviceLabel(ua: string, kind: DeviceKind): string {
	const os = /Android/i.test(ua)
		? 'Android'
		: /iPhone|iPad|iOS/i.test(ua)
			? 'iOS'
			: /Mac OS X/i.test(ua)
				? 'Mac'
				: /Windows/i.test(ua)
					? 'Windows'
					: /Linux/i.test(ua)
						? 'Linux'
						: '';
	const browser = /Firefox\//.test(ua)
		? 'Firefox'
		: /Edg\//.test(ua)
			? 'Edge'
			: /Chrome\//.test(ua)
				? 'Chrome'
				: /Safari\//.test(ua)
					? 'Safari'
					: 'browser';
	// A TV is an initialism, not a word: "Android TV", never "Android tv".
	const word = kind === 'tv' ? 'TV' : kind;
	const version = appVersion(ua);
	const by = isTsundokuApp(ua) ? (version ? `app ${version}` : 'app') : browser;
	return `${os ? `${os} ${word}` : word[0].toUpperCase() + word.slice(1)} · ${by}`;
}

/** How many of a device's own rows are off their defaults: "4 CHANGED HERE", a DEVICES row's count. */
export const deviceChanged = (values: Values) =>
	sections()
		.flatMap((s) => s.rows)
		.filter((r) => r.where === 'device' && rowChanged(r, values)).length;
