import { untrack } from 'svelte';
import type { ActionResult } from '@sveltejs/kit';
import { ANSWER_MS, send } from '$lib/net/send';
import { editionHere } from '$lib/web/room';
import { noAnswer, refusedIt } from '$lib/web/words';
import { num } from '$lib/i18n/format';
import { m } from '$lib/paraglide/messages';
import { onOutboxChange, type OutboxChange } from '$lib/cache/outbox';
import type { PrivacyFacts } from '$lib/cache/privacy';
import {
	flushSaves,
	forgetRefusedSaves,
	holdSave,
	queueSave,
	queueSaves,
	saveInit,
	savesOnOutbox,
	saveKeyOf,
	takeBackSave,
	type SaveBody
} from '$lib/cache/pending-saves';
import { seriesSaves, type Saved } from '$lib/serial-saves';
import { parseTag, type SeriesTag } from '$lib/library/series';
/**
 * Writes that failed (doc/WAITING.md). A write shows its result at once and
 * saves behind it. When the save doesn't go through, the new value stays --
 * drawn dashed, "not stored yet" -- and a band offers RETRY and PUT BACK. It
 * also tries again by itself with the next request that reaches the
 * workstation. The value only changes back when asked to.
 *
 * On the self-hosted app a save that got **no answer** waits on this device
 * instead (`saveAction`; doc/OFFLINE.md, "Saves on it"): the outbox sends it
 * when the workstation answers, in this tab or another. Its band says so,
 * RETRY sends now, and PUT BACK takes it off the outbox. What waits is read
 * from the device (`waiting`), so the mark and the band come back after a
 * reload and in every tab.
 *
 * A press that got no answer and **could not wait** (reveal, incognito, a
 * tab, a device that would not keep it) gets no band: nothing was drawn that
 * is not stored, so there is nothing to PUT BACK, and nothing will be sent, so
 * nothing to RETRY. Its key is marked `lost` instead, and the control that
 * pressed says NOT SAVED (`lostWords`) until it is pressed again.
 *
 * Failures are held per save, so a second one never takes the first one's
 * way back. They live here, not on a page, so they outlive the
 * screen that raised them.
 */
export type FailedSave = {
	/** What the band says: "RATING 4 NOT SAVED". */
	what: string;
	/**
	 * The tile it is about, when a library band names one ("FAV NOT SAVED ·
	 * FRIEREN"), kept apart from `what` so the name can go: the band outlives
	 * reveal and the screen it was raised on, and a series hidden since must not
	 * be named on it (`unname`).
	 */
	about?: { series: number; name: string };
	/** The value it would go back to: "PUT BACK 3". */
	putBackLabel: string;
	/** Which control shows it dashed: `rating:<series>`, `fav:<series>`. */
	key: string;
	retry: () => Promise<boolean>;
	putBack: () => void;
	/**
	 * It got no answer and waits on this device, to be sent when the
	 * workstation answers: RETRY sends what waits now, and PUT BACK takes it
	 * off the outbox first.
	 */
	waits?: boolean;
	/**
	 * A waiting save was sent or refused (here or by another tab): the screen
	 * has been read again, and lets go of the value it held.
	 */
	done?: () => void;
};

/**
 * The screens' keys for a save, one per field (doc/OFFLINE.md, "Saves on
 * it"): built here alone, so the series screen, the library's sheets and the
 * tile mark one field by one key, and a later change made at any of their
 * doors replaces the waiting one.
 */
export const saveKeys = {
	rating: (series: number) => `rating:${series}`,
	fav: (series: number) => `fav:${series}`,
	shelf: (series: number, shelf: number | string) => `shelf:${series}:${shelf}`,
	hide: (series: number) => `hide:${series}`,
	/** A list's STATUS, per anime season, or `all` for the series' one line. */
	tracking: (series: number, season: number | null | undefined) =>
		`tracking:${series}:${season ?? 'all'}`,
	/** A setting kept on the workstation (`/settings?/set`): one per value. */
	setting: (id: string) => `setting:${id}`,
	/** Another device's value (`/settings?/device`). */
	deviceSetting: (device: string, key: string) => `setting:${device}:${key}`,
	/**
	 * A book's own rating and FAV, in a series of books (`?/bookRate`,
	 * `?/bookFavourite`): the book sheet's and the reader's, one field.
	 */
	bookRating: (series: number, entry: number) => `book-rating:${series}:${entry}`,
	bookFav: (series: number, entry: number) => `book-fav:${series}:${entry}`,
	/** A Work's RATING and FAV on its own screen: every part at once, by the Work's id. */
	workRating: (work: number) => `work-rating:${work}`,
	workFav: (work: number) => `work-fav:${work}`,
	/**
	 * A TAG on the series (`?/tag`, `?/untag`), one per tag: an add and a
	 * remove of one tag replace each other. The tag is percent-encoded, since
	 * keys are split on `:` and a tag holds one.
	 */
	tag: (series: number, tag: SeriesTag) => `tag:${series}:${encodeURIComponent(tagText(tag))}`,
	/** A TAG on one book of a series of books (`?/bookTag`, `?/bookUntag`). */
	bookTag: (series: number, entry: number, tag: SeriesTag) =>
		`book-tag:${series}:${entry}:${encodeURIComponent(tagText(tag))}`,
	/**
	 * REMEMBER in the readers' READING sheet (`?/direction`): the image
	 * reader's DIRECTION and a novel's LAYOUT, one field, since both are
	 * `series.direction` and a series is one or the other by its kind. A
	 * series' own even in a series of books: a direction is never a book's.
	 */
	direction: (series: number) => `direction:${series}`,
	/**
	 * REMEMBER on a book of text's DIRECTION (`/read/<entry>?/textDirection`):
	 * another column, `series.text_direction`, so a field of its own.
	 */
	textDirection: (series: number) => `text-direction:${series}`
};

/** A tag as typed and as `parseTag` reads it back: `namespace:value`, or the bare value. */
export const tagText = (t: SeriesTag) => (t.namespace ? `${t.namespace}:${t.value}` : t.value);

/** A waiting TAG item adds its tag (it posts `pick`); one that removes posts `namespace` and `value`. */
const tagAdds = (fields: Record<string, string>) => 'pick' in fields;

/** A tag as drawn: stored, or waiting on the device to be added (`waits`, drawn dashed). */
export type ShownTag = SeriesTag & { waits: boolean };

/**
 * The tags a series (or, with [entry], one of its books) carries as drawn:
 * the stored ones, less each whose removal waits on the device, and each
 * whose add waits put after them, marked `waits`. The EDIT sheet's TAGS and
 * the series screen's TAGS line read it alike.
 */
export function tagsShown(
	series: number,
	entry: number | null,
	stored: readonly SeriesTag[]
): ShownTag[] {
	const own = entry === null ? `tag:${series}:` : `book-tag:${series}:${entry}:`;
	const same = (a: SeriesTag, b: SeriesTag) => a.namespace === b.namespace && a.value === b.value;
	let shown: ShownTag[] = stored.map((t) => ({ ...t, waits: false }));
	for (const [key, f] of saves.waiting) {
		if (!key.startsWith(own)) continue;
		const tag = parseTag(decodeURIComponent(key.slice(own.length)));
		if (!tag) continue;
		if (!tagAdds(f)) shown = shown.filter((t) => !same(t, tag));
		else if (!shown.some((t) => same(t, tag))) shown.push({ ...tag, waits: true });
	}
	return shown;
}

/**
 * The bands a refused save is told on, in the order they stack: each in words
 * true of what its keys name (doc/OFFLINE.md, "Saves on it"). A series' save
 * is refused for the series gone or hidden since; a Work's RATING or FAV for
 * the Work ended, hidden since or made again, or its parts no longer agreeing;
 * a book's rating, FAV or TAG for its series gone or hidden since, or the
 * book deleted or moved to another series; a setting for its own reasons (a
 * value it won't take, a device gone).
 */
export const REFUSED_BANDS = ['series', 'work', 'book', 'settings'] as const;
export type RefusedBand = (typeof REFUSED_BANDS)[number];

/**
 * Which band tells a refused save, by its key: the one rule both the counts
 * (`saves.reread`) and each band's OK (`saves.forgetRefused`) ask, so what a
 * band counts is what its OK forgets.
 */
export function refusedBand(key: string): RefusedBand {
	if (key.startsWith('setting:')) return 'settings';
	if (key.startsWith('work-')) return 'work';
	if (key.startsWith('book-')) return 'book';
	return 'series';
}

/** A refusal band's words: how many, and why, true of every key the band counts. */
export function refusedWords(band: RefusedBand, n: number): string {
	if (band === 'settings')
		// The reason in `words.ts`' own (`refusedIt`, which names the workstation on a computer).
		return m.save_settings_refused({ count: n, n: num(n), reason: refusedIt(editionHere()) });
	if (band === 'work') return m.save_refused_work({ count: n });
	if (band === 'book') return m.save_refused_book({ count: n });
	return m.save_refused({ count: n });
}

/**
 * The shelves a series is on as drawn: the stored ones, with each shelf
 * waiting on the device to be sent (`shelf:<series>:<shelf>`) put on or taken
 * off. The series screen's chips and the SHELVES sheet read it alike, so a
 * chip and a row of one shelf draw the same.
 */
export function shelvesShown(series: number, stored: Iterable<number>): Set<number> {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built whole each time, never changed after
	const on = new Set<number>(stored);
	for (const [key, f] of saves.waiting) {
		const [field, sid, shelf] = key.split(':');
		if (field !== 'shelf' || Number(sid) !== series) continue;
		if (f.on === '1') on.add(Number(shelf));
		else on.delete(Number(shelf));
	}
	return on;
}

/** A card a library page draws: a series, a Work's part (`work`), or a Work's tile (`tile`). */
export type DrawnCard = {
	id: number;
	work?: { id: number } | null;
	tile?: { parts: readonly { seriesId: number }[] };
};

/** TAKE OUT, on the series screen or the bulk bar: the series leaves its Work, which stays, shown. */
const takesOut = (url: string | undefined) => !!url && /\?\/hidePart(s)?(&|$)/.test(url);

/**
 * The series whose HIDE waits on the device (`hide:<series>`), and whether
 * it takes its Work with it: every HIDE does but TAKE OUT.
 */
function hidesWaiting(): Map<number, boolean> {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built whole each time, never changed after
	const ids = new Map<number, boolean>();
	for (const key of saves.waiting.keys()) {
		const [field, id] = key.split(':');
		if (field === 'hide') ids.set(Number(id), !takesOut(saves.waitingUrl(key)));
	}
	return ids;
}

/**
 * The series [cards] holds that a HIDE of [id] takes off: itself, and every
 * part of its Work the page knows of (`/?/hide` on a part hides the Work
 * whole; doc/WORKS.md, "The one rule").
 */
export function partsKnown(cards: readonly DrawnCard[], id: number): number[] {
	const work = cards.find((c) => c.id === id)?.work?.id;
	const parts = cards
		.filter(
			(c) =>
				(work !== undefined && c.work?.id === work) || c.tile?.parts.some((p) => p.seriesId === id)
		)
		.flatMap((c) => [c.id, ...(c.tile?.parts.map((p) => p.seriesId) ?? [])]);
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a list made once, never kept
	return [...new Set([id, ...parts])];
}

/**
 * What a HIDE waiting on the device has taken off (doc/OFFLINE.md, "Saves on
 * it"): the device took it off the moment it waited, as a HIDE that answered
 * does, so the library and the search draw it no more until the workstation
 * has it. `series`: each series whose `hide:` waits, with every part of its
 * Work that [cards] knows of. `works`: the parts of the Works hidden whole,
 * whose Work's tile or row goes too; a TAKE OUT leaves the rest a Work, so it
 * takes off its series alone.
 */
export function takenOff(cards: readonly DrawnCard[]): {
	series: ReadonlySet<number>;
	works: ReadonlySet<number>;
} {
	const hides = [...hidesWaiting()];
	// Built whole on each read, never changed after: nothing reactive to follow.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const works = new Set(hides.flatMap(([id, whole]) => (whole ? partsKnown(cards, id) : [])));
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	return { series: new Set([...works, ...hides.map(([id]) => id)]), works };
}

/** [cards] less every one a waiting HIDE has taken off (`takenOff`). */
export function notHiding<T extends DrawnCard>(cards: readonly T[]): readonly T[] {
	const off = takenOff(cards);
	if (off.series.size === 0) return cards;
	return cards.filter(
		(c) => !off.series.has(c.id) && !c.tile?.parts.some((p) => off.works.has(p.seriesId))
	);
}

/**
 * A REMEMBER's band, by its key and the value it posts: LAYOUT NOT SAVED for a
 * novel's PAGED or SCROLL (`direction:` holds a novel's layout), DIRECTION NOT
 * SAVED otherwise. Never the value: the words are the band's, rebuilt from the
 * item or raised by the reader, one function for both.
 */
export function rememberWords(key: string, value: string | undefined): string {
	const layout = key.startsWith('direction:') && (value === 'paged' || value === 'scroll');
	return layout ? m.save_layout_not_saved() : m.save_direction_not_saved();
}

/** The band's words for a save that waits with no band of this tab's: from its key and fields, never a title. */
function waitingWords(key: string, fields: Record<string, string>): string {
	const [field] = key.split(':', 1);
	if (field === 'fav' || field === 'book-fav' || field === 'work-fav')
		return fields.on === '1' ? m.library_fav_not_saved() : m.library_unfav_not_saved();
	if (field === 'rating' || field === 'book-rating' || field === 'work-rating')
		return m.library_rating_not_saved({ rating: fields.rating ?? '0' });
	if (field === 'cover') return m.save_cover_not_saved();
	if (field === 'shelf')
		return fields.on === '1' ? m.save_shelf_on_not_saved() : m.save_shelf_off_not_saved();
	if (field === 'hide') return m.save_hide_not_saved();
	if (field === 'tracking') return m.save_list_status_not_saved();
	if (field === 'setting') return m.save_setting_not_saved();
	// Never the tag's own text: the band outlives reveal and the screen it was made on.
	if (field === 'tag' || field === 'book-tag')
		return tagAdds(fields) ? m.save_tag_on_not_saved() : m.save_tag_off_not_saved();
	if (field === 'direction' || field === 'text-direction')
		return rememberWords(key, fields.direction);
	return m.save_change_not_saved();
}

const noneRefused = (): Record<RefusedBand, number> =>
	Object.fromEntries(REFUSED_BANDS.map((b) => [b, 0])) as Record<RefusedBand, number>;

class Saves {
	/**
	 * Oldest first, one per `key`. `$state.raw`: each change replaces the list,
	 * so a failure stays the object `fail` was given, and "is this still the
	 * failure I retried?" can be asked by identity.
	 */
	failed = $state.raw<FailedSave[]>([]);
	/**
	 * What waits on the outbox, by key: the fields it sends. Read from the
	 * device (`reread`), so it holds after a reload and in a second tab, where
	 * `failed`, being memory, is empty.
	 */
	waiting = $state.raw<ReadonlyMap<string, Record<string, string>>>(new Map());
	/** Where each waiting save is sent, by key (`waitingUrl`). */
	#urls = $state.raw<ReadonlyMap<string, string>>(new Map());
	/**
	 * Saves the workstation refused since they waited, not yet told, counted
	 * by the band that tells them (`refusedBand`): one band's words would be
	 * false of another's keys.
	 */
	refused = $state.raw<Readonly<Record<RefusedBand, number>>>(noneRefused());
	/**
	 * Keys whose last press got no answer and could not wait: nothing was
	 * stored and nothing will be sent (`lost`). This tab's memory, like
	 * `failed`; marked where the doors below decide it, so every screen that
	 * draws the key can say it, and let go at the key's next press.
	 */
	#lost = $state.raw<ReadonlySet<string>>(new Set());

	/** Failures whose retry is out, so a nudge or a second tap does not double it. */
	#out = new Set<FailedSave>();
	/** Series this device hid since: a band about one says its words without the name. */
	#unnamed = $state(new Set<number>());
	/** When each band was raised, by count: a re-read begun before it can't say it went. */
	#raised = new WeakMap<FailedSave, number>();
	#raises = 0;
	/** A band per waiting key with none of this tab's, kept while the item is the same. */
	#rebuilt = new Map<string, { fields: Record<string, string>; band: FailedSave }>();
	/** Reads the screen again (`refreshInBackground`), given by the layout. */
	#reload: () => Promise<unknown> = async () => {};
	#watching = false;
	/** Reads of the device begun (`reread`), and the newest one `waiting` was last set from. */
	#reads = 0;
	#readShown = 0;

	/**
	 * Every band: this tab's, then one for each save that waits with none here
	 * (made before a reload, or in another tab), worded from the item.
	 */
	get bands(): FailedSave[] {
		const own = new Set(this.failed.map((f) => f.key));
		const rebuilt: FailedSave[] = [];
		for (const [key, fields] of this.waiting) {
			if (own.has(key)) continue;
			const had = this.#rebuilt.get(key);
			if (had && had.fields === fields) {
				rebuilt.push(had.band);
				continue;
			}
			const band: FailedSave = {
				what: waitingWords(key, fields),
				putBackLabel: m.save_put_back(),
				key,
				waits: true,
				retry: () => this.sendNow(key),
				putBack: () => {}
			};
			this.#rebuilt.set(key, { fields, band });
			rebuilt.push(band);
		}
		return [...this.failed, ...rebuilt];
	}

	/** The band's words, `what`, and the tile's name while it may still be said. */
	words(f: FailedSave): string {
		return f.about && !this.#unnamed.has(f.about.series) ? `${f.what} · ${f.about.name}` : f.what;
	}

	/** These series are hidden now (a HIDE answered on this device): bands about them drop the name. */
	unname(series: readonly number[]) {
		// Called from effects (the library's, on a HIDE answer): read without
		// depending on it, and write only when something is new, or the effect
		// that calls it would run itself again for good.
		const now = untrack(() => this.#unnamed);
		const add = series.filter((id) => !now.has(id));
		if (add.length === 0) return;
		this.#unnamed = new Set([...now, ...add]);
	}

	fail(f: FailedSave) {
		this.#raised.set(f, ++this.#raises);
		this.failed = [...this.failed.filter((x) => x.key !== f.key), f];
	}

	/** The control `key` holds a value that isn't stored: failed here, or waiting on the device. */
	unsaved(key: string): boolean {
		return this.failed.some((x) => x.key === key) || this.waiting.has(key);
	}

	/**
	 * `key`'s last press got no answer and nothing waits for it: no band (no
	 * value to PUT BACK, nothing that would be sent), the control's own word.
	 */
	lost(key: string): boolean {
		return this.#lost.has(key);
	}

	/** These keys' press got no answer and could not wait. */
	lose(keys: readonly string[]) {
		const now = untrack(() => this.#lost);
		if (keys.every((k) => now.has(k))) return;
		this.#lost = new Set([...now, ...keys]);
	}

	/** A press of these keys leaves: what was said of the last one goes. */
	pressing(keys: readonly string[]) {
		// Read without depending on it: a press can start inside an effect.
		const now = untrack(() => this.#lost);
		if (!keys.some((k) => now.has(k))) return;
		this.#lost = new Set([...now].filter((k) => !keys.includes(k)));
	}

	/** `key`'s value waits on the device: read from it, or this tab's band for it says so. */
	waits(key: string): boolean {
		return this.waiting.has(key) || this.failed.some((x) => x.key === key && x.waits === true);
	}

	/** The address a save waiting for `key` is sent to, if one waits. */
	waitingUrl(key: string): string | undefined {
		return this.#urls.get(key);
	}

	/** The fields a save waiting for `key` sends (a value the screen draws, dashed), if one waits. */
	waitingValue(key: string): Record<string, string> | undefined {
		return this.waiting.get(key);
	}

	async retry(key: string) {
		const f = this.bands.find((x) => x.key === key);
		if (!f || this.#out.has(f)) return;
		this.#out.add(f);
		try {
			// Only this failure: by the time it lands the list may hold others,
			// or a newer failure of this same key, which still has its own say.
			// A waiting save's band goes once the outbox says it went, after the
			// screen is read again (`watch`), so its value is never drawn stale.
			if ((await f.retry()) && !f.waits) this.failed = this.failed.filter((x) => x !== f);
		} finally {
			this.#out.delete(f);
		}
	}

	/**
	 * PUT BACK. A save that waits is taken off the outbox first, so it can
	 * never be sent after the value was put back.
	 */
	putBack(key: string): Promise<void> | void {
		const f = this.bands.find((x) => x.key === key);
		if (!f) return;
		this.failed = this.failed.filter((x) => x !== f);
		if (!f.waits && !this.waiting.has(key)) return f.putBack();
		this.waiting = new Map([...this.waiting].filter(([k]) => k !== key));
		return takeBackSave(key).then(() => {
			f.putBack();
			return this.reread();
		});
	}

	/** Something reached the workstation: try each failed save again, once, and send what waits. */
	nudge() {
		const bands = this.bands;
		if (bands.some((f) => f.waits)) void flushSaves();
		for (const f of bands) if (!f.waits) void this.retry(f.key);
	}

	/**
	 * A newer save of the field `key`, from any door, takes back the value
	 * waiting for it: let go of it here first, as PUT BACK does, so the screen
	 * stops drawing the older value, dashed, while the newer one is out. This
	 * tab's waiting band for the key goes with it, at the press, and its `done`
	 * runs, so the control that raised it stops drawing the older value too: no
	 * change names a take-back, so `#changed` never would (a send is read only
	 * when a pass names its key), and a door that is not the raising control's
	 * (the library sheet over the tile, the book sheet over the reader, the
	 * bulk bar) would leave both up for good. If the newer save waits in its
	 * turn, the next read puts the key back, and its band is the one rebuilt
	 * from the newer item. A NOT SAVED band (not waiting) stays: its own RETRY
	 * passes here too, and cannot be told from a newer press.
	 */
	replacing(key: string) {
		if (this.waiting.has(key)) this.waiting = new Map([...this.waiting].filter(([k]) => k !== key));
		const older = this.failed.filter((f) => f.key === key && f.waits === true);
		if (older.length === 0) return;
		this.failed = this.failed.filter((f) => !older.includes(f));
		for (const f of older) f.done?.();
	}

	/** Its control saved something newer: this failure no longer matters. */
	clear(key: string) {
		this.failed = this.failed.filter((x) => x.key !== key);
	}

	/** Send what waits now (a waiting band's RETRY); true once `key` no longer waits. */
	async sendNow(key: string): Promise<boolean> {
		await flushSaves();
		await this.reread();
		return !this.waiting.has(key);
	}

	/**
	 * Read what waits and what was refused from the device. Two reads out at
	 * once may land out of order: one begun before a take-back and landing
	 * after a newer read would put the taken-back value back, so only the
	 * newest read begun is drawn from.
	 */
	async reread(): Promise<void> {
		const read = ++this.#reads;
		const all = await savesOnOutbox();
		if (read < this.#readShown) return;
		this.#readShown = read;
		const waits = all.filter((s) => !s.refused);
		this.#urls = new Map(waits.map((s) => [saveKeyOf(s), s.url]));
		this.waiting = new Map(
			waits.map((s) => [saveKeyOf(s), s.json ? {} : (s.body as Record<string, string>)])
		);
		const refused = noneRefused();
		for (const s of all) if (s.refused) refused[refusedBand(saveKeyOf(s))]++;
		this.refused = refused;
	}

	/**
	 * Follow the outbox from the layout, once: on every change, what waits is
	 * read again, and a band of this tab's that no longer waits (sent or
	 * refused, here or in another tab) goes, after the screen has been read
	 * again so it draws what the workstation has.
	 */
	watch(reload: () => Promise<unknown>) {
		this.#reload = reload;
		if (this.#watching) return;
		this.#watching = true;
		onOutboxChange((c) => void this.#changed(c));
		void this.reread();
	}

	/**
	 * A change on the outbox, this tab's or another's. A save has gone only
	 * when the change names it, sent or refused by a pass in any tab
	 * (doc/OFFLINE.md, "Every tab hears it"): a key missing from a read is
	 * never taken for one, since a newer press's take-back, PUT BACK and a put
	 * name nothing, and a read begun for any reason, in this tab or another,
	 * can fall between a take-back and the newer value's put. A named key not
	 * waiting once read again goes though `waiting` no longer held it: a read
	 * of this tab's own between a pass's removal and its word may have seen it
	 * go first. `anyKey`: a pass's end in a browser with no BroadcastChannel,
	 * which cannot name what another tab sent, so any key that left is read as
	 * gone, as before.
	 */
	async #changed(c: OutboxChange) {
		const asked = this.#raises;
		const before = this.waiting;
		await this.reread();
		const named = new Set(
			[...c.sent.map((s) => s.item), ...c.refused]
				.filter((i) => i.kind === 'save')
				.map((i) => saveKeyOf(i))
		);
		const went = (key: string) => !this.waiting.has(key) && (c.anyKey === true || named.has(key));
		// Sent or refused since: a band rebuilt after a reload has no value of
		// the screen's to let go, but the screen still draws the waiting one.
		const left = c.anyKey ? [...before.keys()].some(went) : [...named].some(went);
		const gone = this.failed.filter(
			(f) => f.waits && went(f.key) && (this.#raised.get(f) ?? 0) <= asked
		);
		if (!left && gone.length === 0) return;
		await this.#reload();
		this.failed = this.failed.filter((f) => !gone.includes(f));
		for (const f of gone) f.done?.();
	}

	/** A refusal band's OK: the refused saves [band] told of go, and only those. */
	async forgetRefused(band: RefusedBand): Promise<void> {
		this.refused = { ...this.refused, [band]: 0 };
		await forgetRefusedSaves((key) => refusedBand(key) === band);
		await this.reread();
	}
}

export const saves = new Saves();

/**
 * The word beside a control whose last press is `saves.lost`: NOT SAVED and
 * why, built as the NOT SAVED band builds its words (the head in the reader's
 * language, the reason `noAnswer`'s), with no TRIES AGAIN: nothing tries
 * again. Here, not in words.ts, whose self-hosted sentences are English
 * whole (tests/web/words.spec.ts).
 */
export const lostWords = (): string => `${m.save_not_saved()} · ${noAnswer(editionHere())}`;

/**
 * POST a form action and say whether it was stored. A network failure, no
 * answer within `send`'s limit (a hung save must not hold the field with no
 * band), a 5xx or an action's `fail()` are all "not stored".
 */
export async function postAction(url: string, fields: Record<string, string>): Promise<boolean> {
	return (await send(url, saveInit({ form: fields }))).ok;
}

/**
 * A save of the field `key` (doc/OFFLINE.md, "Saves on it"): the request,
 * and on the self-hosted app, when it got no answer (offline, `send`'s limit,
 * a page answering for the address), it waits on the outbox and answers
 * `queued`. Never for a hidden series, reveal or incognito (`facts`), and
 * never in a tab or on THIS PHONE, whose server is never out of reach. A
 * value waiting for the same field is taken back: this one is newer, and the
 * outbox must not send the older one after it. The POST still leaves in the
 * tap's own task (a page closed just after the tap still sends it): the
 * waiting one is held from any pass while this one is out, and taken back
 * beside it. `body`: the answer's, when stored (a cover's `was`).
 */
export async function saveRequest(
	key: string,
	url: string,
	b: SaveBody,
	facts: PrivacyFacts
): Promise<{ saved: Saved; body: unknown }> {
	holdSave(key, true);
	saves.replacing(key);
	saves.pressing([key]);
	let a: Awaited<ReturnType<typeof send>>;
	try {
		const asked = send(url, saveInit(b));
		await takeBackSave(key);
		a = await asked;
	} finally {
		holdSave(key, false);
	}
	if (a.ok) return { saved: true, body: a.body };
	if (!(a.lost || a.redirected)) return { saved: false, body: a.body };
	if (editionHere() === 'self' && (await queueSave(key, url, b, facts)))
		return { saved: 'queued', body: null };
	saves.lose([key]);
	return { saved: false, body: editionHere() === 'self' ? null : a.body };
}

/**
 * Whether `saveRequest`'s [body] is the workstation saying the series is
 * gone: deleted since, or hidden from this viewer since (an action's
 * `fail(404)`, as the library's actions answer, `seenIds`). The workstation
 * answered, so it is neither WORKSTATION DID NOT ANSWER nor anything a RETRY
 * would change: the screen reads its list again instead.
 */
export function answeredGone(body: unknown): boolean {
	const b = body as { type?: unknown; status?: unknown } | null;
	return b?.type === 'failure' && b.status === 404;
}

/** `saveRequest` of a form action's fields: stored, not stored, or waiting on the device. */
export async function saveAction(
	key: string,
	url: string,
	fields: Record<string, string>,
	facts: PrivacyFacts
): Promise<Saved> {
	return (await saveRequest(key, url, { form: fields }, facts)).saved;
}

/**
 * Why an enhanced save form's POST was given up: a `TimeoutError`, never an
 * `AbortError`. SvelteKit's `enhance` returns without calling the submit
 * function's callback when its fetch rejects with an `AbortError` (what a
 * plain `abort()` gives), so the save would never be settled, queued or told;
 * any other error becomes `{ type: 'error' }` with no status, which a
 * `formSave` reads as no answer, as it reads a dropped connection.
 */
const noAnswerInTime = () => new DOMException('No answer in time', 'TimeoutError');

/**
 * `send`'s limit for a POST `use:enhance` makes (doc/WAITING.md, "One request:
 * `send`"): [controller], the submit function's own, is aborted ANSWER_MS
 * after the press with `noAnswerInTime`'s reason, so a workstation that takes
 * the POST and never answers leaves the save waiting on the device rather
 * than held for good. Returns the clear, called once the answer is in.
 *
 * Started only where a POST given up can wait: on the self-hosted app. In a
 * tab and on THIS PHONE the server is the browser itself and never out of
 * reach, and a slow action given up there would put the error page up while
 * it still lands. Nor on an engine whose `AbortSignal` has no `reason`: there
 * the fetch rejects with an `AbortError` whatever is passed, so `enhance`
 * would drop a slow answer cut off at the limit without a word, where with no
 * limit it still lands and is told.
 */
function answerLimit(controller: AbortController): () => void {
	if (editionHere() !== 'self' || !('reason' in AbortSignal.prototype)) return () => undefined;
	const t = setTimeout(() => controller.abort(noAnswerInTime()), ANSWER_MS);
	return () => clearTimeout(t);
}

/**
 * Taken at a press whose answer can come late (an enhanced save form's, up to
 * ANSWER_MS: `answerLimit`): whether, when it comes, the window still shows
 * the screen that pressed. The reader may have left it meanwhile by a push (a
 * link, ← BACK), or a push may be on its way. The answer's screen effects
 * (`goto`, `update`, `invalidateAll`, the screen's own callbacks) are then
 * skipped, so a late answer neither takes the reader off the screen they went
 * to nor puts the error page up over it; what it does on the device (the save
 * waiting, kept copies forgotten) still happens. A screen is its path: a push
 * shows in [navigating] (`$app/state`'s, read when asked) before the address
 * moves, and a popstate in the address first. A whole page load takes the POST
 * and its timer with the document, so it never reaches this.
 */
export function stillShown(navigating: { to: { url: URL } | null }): () => boolean {
	const at = location.pathname;
	return () => location.pathname === at && (navigating.to?.url.pathname ?? at) === at;
}

/**
 * `saveRequest` for a form posted by `use:enhance` (+ SHELF and HIDE on the
 * series screen; the next screen to wait calls it too). Call it in the submit
 * function, with the submit function's own [controller], so the value waiting
 * for the field is taken back as the POST leaves and the POST is given up at
 * `send`'s limit (`answerLimit`), and give its answer to what it returns.
 * Stored on a success or a redirect; and on the self-hosted app, a POST that
 * got **no answer** (`enhance`'s error with no status: offline, none within
 * ANSWER_MS, or a body that was not the action's) waits on the outbox under
 * `key`, as `saveRequest`'s do. Any other answer is the workstation speaking:
 * not stored, the form's band as before. A POST nobody answered that cannot
 * wait (reveal, incognito, a tab) answers `false` too, and marks `key`
 * `saves.lost`, for the control's screen to say so beside it.
 */
export function formSave(
	key: string,
	controller: AbortController
): (
	result: ActionResult,
	url: string,
	fields: Record<string, string>,
	facts: PrivacyFacts
) => Promise<Saved> {
	const answered = answerLimit(controller);
	holdSave(key, true);
	saves.replacing(key);
	saves.pressing([key]);
	// Released once the older value is gone: nothing then waits under the key to be held.
	const takenBack = takeBackSave(key).finally(() => holdSave(key, false));
	return async (result, url, fields, facts) => {
		answered();
		await takenBack;
		if (result.type === 'success' || result.type === 'redirect') return true;
		const unanswered = result.type === 'error' && result.status === undefined;
		if (!unanswered) return false;
		if (editionHere() !== 'self' || !(await queueSave(key, url, { form: fields }, facts))) {
			saves.lose([key]);
			return false;
		}
		await saves.reread();
		return 'queued';
	};
}

/**
 * `formSave` for a press that may only undo what waits (a TAG: one added
 * offline, then taken off): [undoes] is the screen's word, at the press, that
 * the item waiting for [key] did the opposite and the stored value is already
 * what this press asks for (the tag removed is drawn only because its add
 * waits; the stored list lacks it). The waiting item is taken back as the POST
 * leaves, as `formSave` takes it; and if nobody answers, nothing waits in its
 * place: there is nothing to send, since the workstation already holds what
 * was asked. `'undone'` then, and the caller skips `update` as for
 * `'queued'`. A rating or FAV never undoes: an item that goes back to the
 * stored value is still sent (doc/OFFLINE.md, "One item per field").
 * [controller]: the submit function's, given up at the limit as `formSave`'s.
 */
export function formSaveOrUndo(
	key: string,
	undoes: boolean,
	controller: AbortController
): (
	result: ActionResult,
	url: string,
	fields: Record<string, string>,
	facts: PrivacyFacts
) => Promise<Saved | 'undone'> {
	if (!undoes) return formSave(key, controller);
	const answered = answerLimit(controller);
	holdSave(key, true);
	saves.replacing(key);
	saves.pressing([key]);
	const takenBack = takeBackSave(key).finally(() => holdSave(key, false));
	return async (result) => {
		answered();
		await takenBack;
		if (result.type === 'success' || result.type === 'redirect') return true;
		const unanswered = result.type === 'error' && result.status === undefined;
		if (!unanswered || editionHere() !== 'self') return false;
		await saves.reread();
		return 'undone';
	};
}

/** A form's own fields, as the outbox sends them again (a file field never is one). */
export const formFields = (f: FormData): Record<string, string> =>
	Object.fromEntries([...f].filter((e): e is [string, string] => typeof e[1] === 'string'));

/**
 * A tap on a screen that holds its value itself and reads nothing again
 * after a save (the readers' rating, FAV and REMEMBER): saved in the field's turn, one
 * at a time per key behind the series screen's and the tile's
 * (`seriesSaves`), so a drag on the slider never lands out of order. Stored:
 * the screen keeps drawing its value. Waiting on the device: a band that
 * says so, whose end ([done]) lets the value go once the outbox has sent it
 * and the screen was read again. Answered with a failure: NOT SAVED, RETRY
 * and PUT BACK, as at every other door.
 */
export async function saveHeld(o: {
	key: string;
	save: () => Promise<Saved>;
	band: () => Pick<FailedSave, 'what' | 'putBackLabel' | 'putBack'>;
	done: () => void;
}): Promise<void> {
	const waiting = (): FailedSave => ({
		...o.band(),
		key: o.key,
		waits: true,
		retry: () => saves.sendNow(o.key),
		done: o.done
	});
	saves.clear(o.key);
	const turn = await seriesSaves.run(o.key, o.save);
	if (!turn.latest) return;
	// Nothing is read again here: the turn ends with its answer.
	seriesSaves.settle(o.key);
	if (turn.newer() || turn.ok) return;
	if (turn.queued) return saves.fail(waiting());
	saves.fail({
		...o.band(),
		key: o.key,
		retry: async () => {
			const again = await seriesSaves.run(o.key, o.save);
			if (!again.latest) return again.ok;
			seriesSaves.settle(o.key);
			if (again.queued && !again.newer()) {
				saves.fail(waiting());
				return false;
			}
			return again.ok;
		}
	});
}

/**
 * Who may leave a save waiting, for one series of a selection, taken at the
 * press: never a hidden series, reveal or incognito. Its hidden-ness is the
 * page's ([onPage]), else what a read of it brought ([read]: SELECT ALL's,
 * for a series the page does not draw); a series neither can tell is taken
 * as hidden, so it never waits.
 */
export function selectionFacts(
	onPage: boolean | undefined,
	read: boolean | undefined,
	screen: { reveal?: unknown; incognito?: unknown }
): PrivacyFacts {
	return {
		hidden: (onPage ?? read) !== false,
		reveal: screen.reveal === true,
		incognito: screen.incognito === true
	};
}

/** One series' or one value's part of a press over several: its own field, posted to the same action. */
export type SaveItem = {
	key: string;
	url: string;
	fields: Record<string, string>;
	facts: PrivacyFacts;
};

/**
 * `formSave` for a press over several series (+ SHELF over a selection, HIDE
 * ALL, TAKE OUT): the press still posts once, as it always did. Only when it
 * got no answer does it become one waiting item per key, each the one-series
 * request to the same action (`queueSaves`), and only when every one of them
 * may wait: one that may not (a hidden series among them, reveal, incognito)
 * keeps the whole press's failure, so a press never half-waits. Call it in the
 * submit function with its [controller], as `formSave`: the POST is given up
 * at the same limit.
 */
export function formSaves(
	keys: readonly string[],
	controller: AbortController
): (result: ActionResult, items: readonly SaveItem[]) => Promise<Saved> {
	const answered = answerLimit(controller);
	for (const k of keys) {
		holdSave(k, true);
		saves.replacing(k);
	}
	saves.pressing(keys);
	const takenBack = Promise.all(keys.map((k) => takeBackSave(k).finally(() => holdSave(k, false))));
	return async (result, items) => {
		answered();
		await takenBack;
		if (result.type === 'success' || result.type === 'redirect') return true;
		const unanswered = result.type === 'error' && result.status === undefined;
		if (!unanswered) return false;
		const asked = items.map((i) => ({
			key: i.key,
			url: i.url,
			body: { form: i.fields },
			facts: i.facts
		}));
		if (editionHere() !== 'self' || !(await queueSaves(asked))) {
			saves.lose(keys);
			return false;
		}
		await saves.reread();
		return 'queued';
	};
}

/**
 * `saveAction` for a plain `fetch` press that posts several values at once
 * (a settings press: `id`/`v` pairs, RESET SECTION's ids): [fields] is the one
 * request, repeated names kept, sent as before. On no answer on the
 * self-hosted app it becomes [items], one waiting save per value, all or none
 * (`queueSaves`). The values waiting for those keys are held and taken back
 * as the request leaves, as `saveRequest`'s.
 *
 * `'lost'`: nobody answered and nothing waits (reveal, incognito, a tab, or a
 * device that would not keep it); each key is `saves.lost`, for its row to say
 * so. The caller must not read the page again then: with nobody answering,
 * that read puts the error page up.
 */
export async function saveActions(
	url: string,
	fields: readonly [string, string][],
	items: readonly SaveItem[]
): Promise<Saved | 'lost'> {
	for (const i of items) {
		holdSave(i.key, true);
		saves.replacing(i.key);
	}
	saves.pressing(items.map((i) => i.key));
	let a: Awaited<ReturnType<typeof send>>;
	try {
		const body = new FormData();
		for (const [k, v] of fields) body.append(k, v);
		const asked = send(url, { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
		await Promise.all(items.map((i) => takeBackSave(i.key)));
		a = await asked;
	} finally {
		for (const i of items) holdSave(i.key, false);
	}
	if (a.ok) return true;
	if (!(a.lost || a.redirected)) return false;
	const asked = items.map((i) => ({
		key: i.key,
		url: i.url,
		body: { form: i.fields },
		facts: i.facts
	}));
	if (editionHere() !== 'self' || !(await queueSaves(asked))) {
		saves.lose(items.map((i) => i.key));
		return 'lost';
	}
	await saves.reread();
	return 'queued';
}
