import { untrack } from 'svelte';
import type { ActionResult } from '@sveltejs/kit';
import { send } from '$lib/net/send';
import { editionHere } from '$lib/web/room';
import { m } from '$lib/paraglide/messages';
import { onOutboxChange } from '$lib/cache/outbox';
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
import type { Saved } from '$lib/serial-saves';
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
	deviceSetting: (device: string, key: string) => `setting:${device}:${key}`
};

/** A setting's save: refused for its own reasons, told apart from a series' (`saves.refusedSettings`). */
export const isSettingKey = (key: string) => key.startsWith('setting:');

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

/** The band's words for a save that waits with no band of this tab's: from its key and fields, never a title. */
function waitingWords(key: string, fields: Record<string, string>): string {
	const [field] = key.split(':', 1);
	if (field === 'fav')
		return fields.on === '1' ? m.library_fav_not_saved() : m.library_unfav_not_saved();
	if (field === 'rating') return m.library_rating_not_saved({ rating: fields.rating ?? '0' });
	if (field === 'cover') return m.save_cover_not_saved();
	if (field === 'shelf')
		return fields.on === '1' ? m.save_shelf_on_not_saved() : m.save_shelf_off_not_saved();
	if (field === 'hide') return m.save_hide_not_saved();
	// English in place: the words of the doors that came to wait later.
	if (field === 'tracking') return 'LIST STATUS NOT SAVED';
	if (field === 'setting') return 'SETTING NOT SAVED';
	return m.save_change_not_saved();
}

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
	/** Saves the workstation refused since they waited (the series gone, or hidden since), not yet told. */
	refused = $state(0);
	/**
	 * Settings the workstation refused since they waited (a value it won't
	 * take, a device gone), not yet told: their own band, since the series'
	 * words would be false of them.
	 */
	refusedSettings = $state(0);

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

	/** Read what waits and what was refused from the device. */
	async reread(): Promise<void> {
		const all = await savesOnOutbox();
		const waits = all.filter((s) => !s.refused);
		this.#urls = new Map(waits.map((s) => [saveKeyOf(s), s.url]));
		this.waiting = new Map(
			waits.map((s) => [saveKeyOf(s), s.json ? {} : (s.body as Record<string, string>)])
		);
		const refused = all.filter((s) => s.refused).map(saveKeyOf);
		this.refusedSettings = refused.filter(isSettingKey).length;
		this.refused = refused.length - this.refusedSettings;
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
		onOutboxChange(() => void this.#changed());
		void this.reread();
	}

	async #changed() {
		const asked = this.#raises;
		const before = this.waiting;
		await this.reread();
		// Sent or refused since: a band rebuilt after a reload has no value of
		// the screen's to let go, but the screen still draws the waiting one.
		const left = [...before.keys()].some((k) => !this.waiting.has(k));
		const gone = this.failed.filter(
			(f) => f.waits && !this.waiting.has(f.key) && (this.#raised.get(f) ?? 0) <= asked
		);
		if (!left && gone.length === 0) return;
		await this.#reload();
		this.failed = this.failed.filter((f) => !gone.includes(f));
		for (const f of gone) f.done?.();
	}

	/**
	 * A refusal band's OK: the refused saves it told of go. [settings]: the
	 * settings' band, else the series' one; each forgets only its own.
	 */
	async forgetRefused(settings = false): Promise<void> {
		if (settings) this.refusedSettings = 0;
		else this.refused = 0;
		await forgetRefusedSaves((key) => isSettingKey(key) === settings);
		await this.reread();
	}
}

export const saves = new Saves();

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
	let a: Awaited<ReturnType<typeof send>>;
	try {
		const asked = send(url, saveInit(b));
		await takeBackSave(key);
		a = await asked;
	} finally {
		holdSave(key, false);
	}
	if (a.ok) return { saved: true, body: a.body };
	if (!(a.lost || a.redirected) || editionHere() !== 'self') return { saved: false, body: a.body };
	return { saved: (await queueSave(key, url, b, facts)) ? 'queued' : false, body: null };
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
 * `saveRequest` for a form posted by `use:enhance` (+ SHELF and HIDE on the
 * series screen; the next screen to wait calls it too). Call it in the submit
 * function, so the value waiting for the field is taken back as the POST
 * leaves, and give its answer to what it returns. Stored on a success or a
 * redirect; and on the self-hosted app, a POST that got **no answer**
 * (`enhance`'s error with no status: offline, or a body that was not the
 * action's) waits on the outbox under `key`, as `saveRequest`'s do. Any other
 * answer is the workstation speaking: not stored, the form's band as before.
 */
export function formSave(
	key: string
): (
	result: ActionResult,
	url: string,
	fields: Record<string, string>,
	facts: PrivacyFacts
) => Promise<Saved> {
	holdSave(key, true);
	// Released once the older value is gone: nothing then waits under the key to be held.
	const takenBack = takeBackSave(key).finally(() => holdSave(key, false));
	return async (result, url, fields, facts) => {
		await takenBack;
		if (result.type === 'success' || result.type === 'redirect') return true;
		const unanswered = result.type === 'error' && result.status === undefined;
		if (!unanswered || editionHere() !== 'self') return false;
		if (!(await queueSave(key, url, { form: fields }, facts))) return false;
		await saves.reread();
		return 'queued';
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
 * submit function, as `formSave`.
 */
export function formSaves(
	keys: readonly string[]
): (result: ActionResult, items: readonly SaveItem[]) => Promise<Saved> {
	for (const k of keys) holdSave(k, true);
	const takenBack = Promise.all(keys.map((k) => takeBackSave(k).finally(() => holdSave(k, false))));
	return async (result, items) => {
		await takenBack;
		if (result.type === 'success' || result.type === 'redirect') return true;
		const unanswered = result.type === 'error' && result.status === undefined;
		if (!unanswered || editionHere() !== 'self') return false;
		const asked = items.map((i) => ({
			key: i.key,
			url: i.url,
			body: { form: i.fields },
			facts: i.facts
		}));
		if (!(await queueSaves(asked))) return false;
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
 * device that would not keep it). The caller must not read the page again
 * then: with nobody answering, that read puts the error page up.
 */
export async function saveActions(
	url: string,
	fields: readonly [string, string][],
	items: readonly SaveItem[]
): Promise<Saved | 'lost'> {
	for (const i of items) holdSave(i.key, true);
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
	if (editionHere() !== 'self') return 'lost';
	const asked = items.map((i) => ({
		key: i.key,
		url: i.url,
		body: { form: i.fields },
		facts: i.facts
	}));
	if (!(await queueSaves(asked))) return 'lost';
	await saves.reread();
	return 'queued';
}
