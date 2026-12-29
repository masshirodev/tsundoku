/**
 * Saves on the outbox (doc/OFFLINE.md, "Saves on it"): a rating, FAV, a
 * chosen cover, + SHELF to a shelf that exists, a TAG, HIDE, a list's STATUS,
 * a setting kept on the workstation and the readers' REMEMBER, made on the
 * self-hosted app while the workstation could not be reached. Each is the
 * request the online save posts (`saves.svelte.ts`, `saveRequest`): a form
 * action's fields, or a cover's JSON to `/api/covers`, so the workstation
 * takes it as it would have then.
 *
 * Only a save that got **no answer** waits: one the workstation answered with
 * a failure keeps its NOT SAVED band, as it always did. And only what sets a
 * value: those actions store the value they are given, so a save sent twice
 * (a pass cut after the workstation took it) stores the same thing. + NEW
 * SHELF creates a shelf, two of them if sent twice, so it never waits.
 *
 * One item per field, under the key the screens already mark it by
 * (`fav:<series>`, `rating:<series>`, `cover:<which>:<entry>`,
 * `shelf:<series>:<collection>`, `hide:<series>`,
 * `tracking:<series>:<season or all>`, `setting:<id>`,
 * `setting:<device>:<key>`, a book's `book-rating:<series>:<entry>` and
 * `book-fav:<series>:<entry>`, a Work's `work-rating:<work>` and
 * `work-fav:<work>`, a TAG's `tag:<series>:<tag>` and
 * `book-tag:<series>:<entry>:<tag>`, the tag percent-encoded, and the
 * readers' REMEMBER's `direction:<series>` (a comic's DIRECTION or a novel's
 * LAYOUT, one column) and `text-direction:<series>`; `saveKeys` in
 * `saves.svelte.ts` builds them): a
 * later change replaces the waiting one, so FAV on then off sends one save,
 * the last. A press over several series or values is one item each
 * (`queueSaves`), each a one-field request to the same action.
 *
 * No item holds a title: what a band says of it is worded from its key and
 * its fields (`saves.svelte.ts`).
 */

import { send } from '$lib/net/send';
import {
	arrival,
	everything,
	flushOutbox,
	kindOf,
	mayQueue,
	outboxStore,
	registerKind,
	sendingItself,
	serial,
	told,
	changed,
	wrote,
	type Arrival,
	type ItemRef,
	type OutboxChange,
	type OutboxItem,
	type PrivacyFacts,
	type Went
} from './outbox';

export interface QueuedSave extends OutboxItem {
	kind: 'save';
	/** The form's fields, as the online save posted them; or, with `json`, the JSON it posted. */
	body: unknown;
	/** Posted as JSON (a cover to `/api/covers`), not as a form action's fields. */
	json?: boolean;
}

/** What a save posts: a form action's fields, or JSON to an endpoint. */
export type SaveBody = { form: Record<string, string> } | { json: unknown };

/** The request a save makes, as the online save and the outbox's pass both send it. */
export function saveInit(b: SaveBody): RequestInit {
	if ('json' in b)
		return {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(b.json)
		};
	const body = new FormData();
	for (const [k, v] of Object.entries(b.form)) body.set(k, v);
	return { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } };
}

/** The outbox's key for the save the screens mark as [key]: kept apart from the other kinds'. */
const itemKey = (key: string) => `save:${key}`;
/** The screens' key for an item's (`fav:12`). */
export const saveKeyOf = (item: Pick<OutboxItem, 'key'>) => item.key.replace(/^save:/, '');

const isSave = (i: OutboxItem): i is QueuedSave => kindOf(i) === 'save';

/**
 * + NEW SHELF, at any of its doors (`?/shelf` with a `name`, `?/newShelf`,
 * `?/newShelfAdded`): it creates the shelf, so sent twice it makes two, and
 * two devices offline would each make one. It never waits.
 */
const createsShelf = (url: string, body: SaveBody) =>
	/\?\/newShelf(Added)?(&|$)/.test(url) ||
	('form' in body && 'name' in body.form && /\?\/shelf(&|$)/.test(url));

/** Whether this save may wait on the device at all: `mayQueue`, and never a NEW SHELF. */
const mayWait = (url: string, body: SaveBody, facts: PrivacyFacts) =>
	mayQueue(facts) && !createsShelf(url, body);

/**
 * Put a save that got no answer on the outbox, replacing one waiting for the
 * same field. False when it may not wait (a hidden series, reveal or
 * incognito: `mayQueue`), or the device would not keep it: the caller shows
 * its NOT SAVED band then, as before. Never a NEW SHELF.
 */
export async function queueSave(
	key: string,
	url: string,
	body: SaveBody,
	facts: PrivacyFacts
): Promise<boolean> {
	if (!mayWait(url, body, facts)) return false;
	const item: QueuedSave = {
		key: itemKey(key),
		kind: 'save',
		url,
		...('json' in body ? { body: body.json, json: true } : { body: body.form }),
		at: Date.now(),
		tries: 0,
		refused: null
	};
	try {
		await serial(item.key, () => outboxStore().put(item));
	} catch {
		return false;
	}
	wrote();
	changed();
	return true;
}

/**
 * A newer save of the field is out (`saveAction`): a pass leaves what waits
 * for it alone meanwhile, so the older value can't be sent after it.
 */
export const holdSave = (key: string, on: boolean) => sendingItself(itemKey(key), on);

/** Take a waiting save back: a newer value is being sent, or PUT BACK. Never throws. */
export async function takeBackSave(key: string): Promise<void> {
	try {
		const had = await serial(itemKey(key), async () => {
			const it = await outboxStore().get(itemKey(key));
			if (it) await outboxStore().remove(itemKey(key));
			return !!it;
		});
		if (had) changed();
	} catch {
		// Nothing could be read: nothing waits that could be taken back.
	}
}

/** Every save on the outbox, waiting or refused, oldest first. */
export async function savesOnOutbox(): Promise<QueuedSave[]> {
	return (await everything()).filter(isSave);
}

/**
 * One press's saves, one item each (a press over several series, a settings
 * press over several values), all or none: if any may not wait, or the device
 * would not keep one, the ones already put are taken back and it answers
 * false, so a press never half-waits. Each is `queueSave`'s item, the shape
 * every build that opens the store sends.
 */
export async function queueSaves(
	items: ReadonlyArray<{ key: string; url: string; body: SaveBody; facts: PrivacyFacts }>
): Promise<boolean> {
	if (items.length === 0 || !items.every((i) => mayWait(i.url, i.body, i.facts))) return false;
	const put: string[] = [];
	for (const i of items) {
		if (await queueSave(i.key, i.url, i.body, i.facts)) {
			put.push(i.key);
			continue;
		}
		for (const k of put) await takeBackSave(k);
		return false;
	}
	return true;
}

/** The refused saves have been told: they go. [which]: only those whose screens' key it takes. */
export async function forgetRefusedSaves(
	which: (key: string) => boolean = () => true
): Promise<void> {
	for (const s of await savesOnOutbox())
		if (s.refused && which(saveKeyOf(s)))
			await serial(s.key, () => outboxStore().remove(s.key)).catch(() => undefined);
	changed();
}

/** Send what waits now (RETRY on a waiting save's band, and the layout's nudge). */
export const flushSaves = () => flushOutbox();

/** Whether a change names a save: one sent or refused, here or in another tab. */
export const namesSave = (c: OutboxChange): boolean =>
	[...c.sent.map((s) => s.item), ...c.refused].some((i) => i.kind === 'save');

/**
 * What the workstation's answer to a save means, as a status for the
 * outbox's one table (`arrival`): an action's own failure is its status
 * (`fail(400)`), its `error(404)` (the series gone, or hidden since) is the
 * answer's, and a redirect is taken (HIDE answers one). No answer, or a page
 * that answered for the address, is null.
 */
function statusOf(a: Awaited<ReturnType<typeof send>>): number | null {
	if (a.lost || a.redirected) return null;
	if (a.ok) return 200;
	const body = a.body as { type?: unknown; status?: unknown } | null;
	if (body?.type === 'failure' && typeof body.status === 'number') return body.status;
	return a.status;
}

/**
 * A HIDE answered "gone" asked for what is already so: the series is hidden
 * (a HIDE the workstation took, whose answer was lost with the page, sent
 * again) or deleted. Nothing to tell: it went.
 */
function gonePutHidden(s: QueuedSave, went: Arrival): Arrival {
	const hide = saveKeyOf(s).startsWith('hide:');
	return hide && went.do === 'refused' && went.why === 'gone' ? { do: 'sent' } : went;
}

function savePass() {
	const sent: OutboxChange['sent'] = [];
	const refused: ItemRef[] = [];
	return {
		async send(item: OutboxItem): Promise<Went> {
			const s = item as QueuedSave;
			const a = await send(
				s.url,
				saveInit(s.json ? { json: s.body } : { form: s.body as Record<string, string> })
			);
			const went = gonePutHidden(s, arrival(statusOf(a), s.tries + 1, false));
			if (went.do === 'stop') {
				await serial(s.key, async () => {
					// Replaced or taken back while it was out: the newer one stands.
					const now = await outboxStore().get(s.key);
					if (now?.at === s.at) await outboxStore().put({ ...s, tries: s.tries + 1 });
				}).catch(() => undefined);
				return 'stop';
			}
			const ref: ItemRef = { key: s.key, kind: 'save' };
			await serial(s.key, async () => {
				const now = await outboxStore().get(s.key);
				// A newer value for the field came in while this one was out: it still waits.
				if (now?.at !== s.at) return;
				if (went.do === 'refused') await outboxStore().put({ ...s, refused: went.why });
				else await outboxStore().remove(s.key);
			}).catch(() => undefined);
			if (went.do === 'refused') refused.push(ref);
			else sent.push({ item: ref, answer: null });
			return 'moved';
		},
		end() {
			// Told only when one moved: a pass's closing word is the highlights'.
			if (sent.length || refused.length) told(sent, refused);
		}
	};
}

registerKind('save', { pass: () => savePass() });
