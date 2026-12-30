/**
 * Highlights made offline (doc/OFFLINE.md, "Writes that wait"): the highlight
 * kind of the device's outbox (`./outbox`). A highlight that can't reach the
 * workstation waits on the device, survives the app being closed, and is sent
 * at the next connection with no further press. The outbox holds the store,
 * the one classifier, the one sender and its lock, the timer and the channel;
 * this is what a highlight adds: a press that covers waiting quotes (a join),
 * a note or colour changed while it waits (`revised`), a take-back while its
 * POST is out (`superseded`, `landed`'s PATCH and DELETE), and a source that
 * failed (the 502 `later`, `SOURCE_TRIES`).
 *
 * **Nothing a reader must not leave behind is in here.** No item holds a title,
 * and a hidden series or reveal never queues (the reader's guard): a 404 is
 * hidden as well as gone, so a refusal can't say whose page it was.
 *
 * **It sends once** by two things together. One row per [key], so two
 * presses are one item. And the workstation's answer to the same thing asked
 * again is the one already made (`keepPage`'s one highlight per page), which
 * is what makes a resend safe: a tab that dies between the POST and the
 * removal, a reload mid-send, and the same page kept on a second device all
 * reach it twice and leave one row.
 */

import { mergeNotes } from '$lib/library/highlights';
import { editionHere } from '$lib/web/room';
import { refusedIt } from '$lib/web/words';
import { send } from '$lib/net/send';
import { m } from '$lib/paraglide/messages';
import {
	arrival,
	changed,
	deviceOffline,
	everything as everyItem,
	flushOutbox,
	kindOf,
	onOutboxChange,
	outboxStore,
	registerKind,
	serial,
	told as tellTabs,
	useOutboxStore,
	wrote,
	type OutboxItem,
	type QueueStore as OutboxStore,
	type RefusedWhy
} from './outbox';

export {
	ANSWER_MS,
	answerTimeout,
	arrival,
	RETRY_MS,
	SOURCE_TRIES,
	type Arrival,
	type RefusedWhy
} from './outbox';

/**
 * A quote a press took in while it waited, carried on the
 * press's item so a refusal of that press can put it back. The words are the
 * book's, so it lives only as long as the item that covers it.
 */
export interface CoveredHighlight {
	key: string;
	url: string;
	body: Record<string, unknown>;
	entry: number;
	label: string;
	/** What the reader changed while it waited, carried to the item put back. */
	revised?: string[];
	/** A covered join's own covers, so a chain of joins keeps them all. */
	covers?: CoveredHighlight[];
}

export interface QueuedHighlight extends OutboxItem {
	/** One per highlight: `keepKey` for a page, `quoteKey` for a quote. */
	key: string;
	kind?: 'highlight';
	/** Where it goes and what it says, as the online press would have sent it. */
	url: string;
	body: Record<string, unknown>;
	entry: number;
	/** What the band calls it if it comes back refused: `P. 5`, and never the series. */
	label: string;
	/** Which of the body's fields the reader changed while it waited. */
	revised?: string[];
	/** What this item took in as a join: put back if the join itself is refused. */
	covers?: CoveredHighlight[];
}

/** A quote's item, told from a page's by its key: each reader tells only its own. */
export const QUOTE_KEY_PREFIX = 'quote:';
export const isQuoteKey = (key: string) => key.startsWith(QUOTE_KEY_PREFIX);
export const quoteKey = (
	entry: number,
	block: number,
	offset: number,
	endBlock: number,
	endOffset: number
) => `${QUOTE_KEY_PREFIX}${entry}:${block}.${offset}-${endBlock}.${endOffset}`;

export type NewHighlight = Pick<QueuedHighlight, 'key' | 'url' | 'body' | 'entry' | 'label'> & {
	covers?: CoveredHighlight[];
	revised?: string[];
};

/** The outbox's store, as the highlight kind's specs see it. */
export type QueueStore = OutboxStore<QueuedHighlight>;

/** Between a source's tries, so the connection's timer doesn't spend them in a minute. */
export const SOURCE_WAIT_MS = 5 * 60_000;

/** What the reader is told of one refused on arrival. */
export function refusedDetail(why: RefusedWhy): string {
	return why === 'gone'
		? m.reader_hl_refused_gone()
		: why === 'source'
			? m.reader_image_source_did_not_send()
			: refusedIt(editionHere());
}

const store = () => outboxStore() as QueueStore;
const isHighlight = (i: OutboxItem): i is QueuedHighlight => kindOf(i) === 'highlight';

/**
 * Items a later press covers, and which incarnation of each: its key and the
 * `at` that names that very item. A take-back is not always "not wanted":
 * a selection joining a waiting quote removes it because the press that covers
 * it is sent by its own request. The POST already out for the removed item
 * may still make a row, and the workstation folds that row into the covering
 * one, keeping its id — so a DELETE there would take the join, note and all.
 */
const superseded = new Map<string, number>();
/**
 * The item the queue last knew waiting under each key, kept past a take-back
 * that a covering press made (`supersedeHighlight` removes the item but what a
 * joining press needs to carry on is still here), and repopulated by every read
 * so a reload's press finds what the page before it queued. A take-back that
 * wants the item gone clears it.
 */
const remembered = new Map<string, QueuedHighlight>();
function remember(item: QueuedHighlight) {
	if (item.refused) remembered.delete(item.key);
	else remembered.set(item.key, item);
}
/** What the queue last knew under [key]: a joining press carries its fields on. */
export function carriedBy(key: string): QueuedHighlight | undefined {
	return remembered.get(key);
}
/** Tests only: the rules without a browser's IndexedDB, and none of the last case's trying. */
export function useQueueStore(s: QueueStore) {
	useOutboxStore(s as OutboxStore);
	superseded.clear();
	remembered.clear();
}

/** Tests only: which keys still carry a take-back record, so its clearing can be seen. */
export function supersededKeys(): string[] {
	return [...superseded.keys()];
}

/** What a change names of an item: all another tab hears. */
export type QueueItemRef = Pick<QueuedHighlight, 'key' | 'entry'>;
export type QueueChange = {
	/**
	 * The workstation's answer. Another tab's send carries it for a page (its
	 * `{ highlight }` is the same for every tab) and null for a quote (`told`).
	 */
	sent: { item: QueueItemRef; answer: unknown }[];
	/** Refused by this pass: told once, where what was refused before was told on opening. */
	refused: QueueItemRef[];
};
const mine = (i: { kind?: string }) => (i.kind ?? 'highlight') === 'highlight';
/**
 * Told after anything changes; [sent] are the highlights the workstation just
 * took. A pass in another tab of this app is told too, where the browser can
 * say so. Another kind's send is not a highlight's change, and isn't told here.
 */
export function onQueueChange(fn: (c: QueueChange) => void): () => void {
	return onOutboxChange((c) => {
		const sent = c.sent.filter((s) => mine(s.item)) as QueueChange['sent'];
		const refused = c.refused.filter(mine) as QueueItemRef[];
		if ((c.sent.length || c.refused.length) && !sent.length && !refused.length) return;
		fn({ sent, refused });
	});
}

/**
 * A pass's sent and refused, here and in the other tabs. A sent page goes with
 * its answer: `{ highlight }` is the kept row, the same for every tab, so the
 * tab that pressed it draws it kept (✓ and its tick) though another tab sent
 * it. A sent quote goes with none: its answer's `folded` names marks only the
 * sending tab drew, so the other tabs have nothing of it to draw from, and a
 * re-read of the device ends their KEEPING….
 */
function told(sent: QueueChange['sent'], refused: QueuedHighlight[] = []) {
	// No kind named: an item that names none is a highlight (`kindOf`).
	tellTabs(
		sent,
		refused.map((i) => ({ key: i.key, entry: i.entry })),
		(s) => (isQuoteKey(s.item.key) ? null : s.answer)
	);
}

/**
 * Waits on the device until the next connection. `false`: this browser won't
 * keep it (storage refused), and the press must say so. The same key twice is
 * the one item, so a second press changes nothing and asks nothing; but a page
 * refused and pressed again is a new request, and its row starts over.
 */
export function queueHighlight(h: NewHighlight, now = Date.now()): Promise<boolean> {
	return serial(h.key, async () => {
		try {
			const had = await store().get(h.key);
			if (!had || had.refused) {
				// This key now names this very item: a record left by an earlier
				// take-back is not about the POST it will have.
				superseded.delete(h.key);
				const item: QueuedHighlight = {
					...h,
					kind: 'highlight',
					// Only what the caller says this press changed: a `remembered`
					// entry can outlive the item it was (a join sent, then its span
					// pressed afresh), and a fresh press must not inherit it.
					revised: h.revised,
					at: now,
					tries: 0,
					refused: null
				};
				await store().put(item);
				remember(item);
			} else remember(had);
			wrote();
			changed();
			return true;
		} catch {
			return false;
		}
	});
}

/**
 * A press that covers waiting items goes on the device, and only then do they
 * leave it: a device that will not keep the press keeps what
 * it covers, so nothing waiting is lost to a refused write. `covered` are the
 * keys the press takes in; the press's own key among them is the exact re-press
 * of that item, which this write replaces whole (one `put`, so the item is never
 * absent) rather than finding it there and keeping the older one. `false`: the
 * press was not kept, and every covered item is still on the device.
 */
export async function queueCovering(
	h: NewHighlight,
	covered: string[],
	now = Date.now()
): Promise<boolean> {
	const kept = covered.includes(h.key)
		? await replaceHighlight(h, now)
		: await queueHighlight(h, now);
	if (!kept) return false;
	for (const key of covered) if (key !== h.key) await supersedeHighlight(key);
	return true;
}

/** [h] written over whatever waits under its key: the exact re-press's one write. */
function replaceHighlight(h: NewHighlight, now: number): Promise<boolean> {
	return serial(h.key, async () => {
		try {
			// The key names this press now; a record a take-back left is an older item's.
			superseded.delete(h.key);
			const item: QueuedHighlight = {
				...h,
				kind: 'highlight',
				revised: h.revised,
				at: now,
				tries: 0,
				refused: null
			};
			await store().put(item);
			remember(item);
			wrote();
			changed();
			return true;
		} catch {
			return false;
		}
	});
}

/**
 * A change to something still waiting (its note and colour can be
 * changed before it goes): the item's body, merged. Nothing is told to the
 * workstation, since it hasn't heard of the highlight yet. `false`: nothing
 * took the change (it was sent in the moment, or storage refused), so the
 * caller doesn't claim it.
 */
export function reviseHighlight(key: string, patch: Record<string, unknown>): Promise<boolean> {
	return serial(key, async () => {
		const had = await store()
			.get(key)
			.catch(() => undefined);
		if (!had || had.refused) return false;
		const revised = [...new Set([...(had.revised ?? []), ...Object.keys(patch)])];
		return store()
			.put({ ...had, body: { ...had.body, ...patch }, revised })
			.then(
				() => {
					remember({ ...had, body: { ...had.body, ...patch }, revised });
					return true;
				},
				() => false
			);
	});
}

/**
 * Taken back before it was sent, and not wanted. Nothing was asked of the
 * workstation. Hands back the item it removed: an UNDO has to restore what the
 * DELETE took, covers and `revised` included, not a body rebuilt from
 * the page, which cannot say what waited inside it.
 */
export function takeBackHighlight(key: string): Promise<QueuedHighlight | undefined> {
	return serial(key, async () => {
		const item = await store()
			.get(key)
			.catch(() => undefined);
		await store()
			.remove(key)
			.catch(() => undefined);
		remembered.delete(key);
		changed();
		return item;
	});
}

/**
 * Taken back because a later press covers it: a selection joined a quote still
 * waiting on the device. Nothing is owed to the workstation for this item, and
 * a POST already on its way must not DELETE what it made (`landed`).
 */
export function supersedeHighlight(key: string): Promise<void> {
	return serial(key, async () => {
		const item = await store()
			.get(key)
			.catch(() => undefined);
		if (item) {
			superseded.set(key, item.at);
			// What it was waits here for the press that covers it: that press puts
			// it on its own item and hands it back if the press is refused.
			remember(item);
		}
		await store()
			.remove(key)
			.catch(() => undefined);
		changed();
	});
}

/**
 * The highlights on the outbox, oldest first, and nothing of another kind: a
 * reading event or a save waiting beside them is no page for a reader to draw.
 */
async function everything(): Promise<QueuedHighlight[]> {
	const list = (await everyItem()).filter(isHighlight);
	for (const item of list) remember(item);
	return list;
}

export const waitingHighlights = async () => (await everything()).filter((i) => !i.refused);
export const refusedHighlights = async () => (await everything()).filter((i) => i.refused);

/**
 * The reader has been told, or the page has been kept online since: a refused
 * one is gone for good. Only while it is still refused: a band left on screen
 * can be older than a press that made it wait again.
 */
export async function dismissRefused(keys: string[]): Promise<void> {
	for (const key of keys) {
		await serial(key, async () => {
			const item = await store()
				.get(key)
				.catch(() => undefined);
			if (item?.refused) {
				await store()
					.remove(key)
					.catch(() => undefined);
				remembered.delete(key);
			}
		});
	}
	changed();
}

type RowAnswer = {
	highlight?: { id?: number; note?: string; colour?: string };
	made?: boolean;
};

/** A highlight's own address, beside the address that made it: `/api/highlights/<id>`. */
const rowUrl = (item: QueuedHighlight, id: number) => item.url.replace(/\/[^/]*$/, `/${id}`);

/**
 * What the reader changed that the answer doesn't say (a note typed during the
 * POST, a colour chosen for a row that was already there): the row's fields
 * to set. A note the POST itself wrote is replaced, since that's still the
 * reader's draft; a note the row had first is merged with it, as the server would.
 */
function unsaid(
	posted: QueuedHighlight,
	latest: QueuedHighlight,
	row: NonNullable<RowAnswer['highlight']>
): Record<string, string> {
	const was = posted.body as { note?: string };
	const now = latest.body as { note?: string; colour?: string };
	const patch: Record<string, string> = {};
	if (latest.revised?.includes('colour') && now.colour && now.colour !== row.colour)
		patch.colour = now.colour;
	if (typeof now.note === 'string' && now.note !== was.note) {
		const had = row.note ?? '';
		const note = had === (was.note ?? '').trim() ? now.note : mergeNotes(had, now.note);
		if (note.trim() !== had) patch.note = note.trim();
	}
	return patch;
}

/** A POST that landed but whose item stays or has gone: nothing to tell the reader yet. */
const NOT_DONE = Symbol('not done');

/**
 * The answer to a POST that landed, with whatever was revised while it was out
 * sent after it. `NOT_DONE`: a change couldn't be sent, so the item goes on
 * waiting and the next pass carries it; or it was taken back meanwhile, and
 * what the press made has been set aside again. (`null` is a real answer: a
 * body that wasn't JSON, from an address that kept the highlight.)
 */
async function landed(item: QueuedHighlight, answer: unknown): Promise<unknown> {
	const a = answer as RowAnswer | null;
	const id = a?.highlight?.id;
	let posted = item;
	let row = a?.highlight;
	// Bounded: each round needs the reader to have typed during the last PATCH.
	for (let round = 0; round < 4; round++) {
		const latest = await store()
			.get(item.key)
			.catch(() => undefined);
		if (!latest) {
			// The item went while its POST was out. Two meanings, and only one of
			// them is a DELETE: DON'T SEND or DELETE takes back what this POST made
			// (`made: true`, which a quote's repeat whose first answer was lost is
			// told too where its body carries its press's id, `postBody`), while a
			// press covering it (`supersedeHighlight`) has had this row folded into
			// the covering one, whose id it kept. Without the outbox's lock there is
			// a third: another tab sent the same item and landed it first, which a
			// repeat without the id is told `made: false` for.
			const covered = superseded.get(item.key) === item.at;
			superseded.delete(item.key);
			if (!covered && id && a?.made) {
				await send(rowUrl(item, id), { method: 'DELETE' });
			}
			return NOT_DONE;
		}
		// The item is here: whatever a record said of this key is an older item's.
		superseded.delete(item.key);
		if (!id || !row) return answer;
		const patch = unsaid(posted, latest, row);
		if (Object.keys(patch).length === 0) break;
		const { ok } = await send(rowUrl(item, id), {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(patch)
		});
		if (!ok) return NOT_DONE;
		posted = latest;
		row = { ...row, ...patch };
	}
	return { ...a, highlight: row };
}

/**
 * The body a pass POSTs for [item]. A quote's body carries its press's id
 * (`press`), so that press's repeat after a lost answer is told `made: true`
 * and `landed` sets the row aside if the quote was taken back meanwhile. But
 * `landed` reads an item gone as taken back, and that holds only with one
 * sender: the outbox's lock across tabs, which a browser has only in a secure
 * context (`pass` in `./outbox`). A plain-http address has none (a phone
 * reading a computer's app), so two tabs can send one item at once, and the
 * tab whose answer is read second finds the item landed by the other: told
 * `made: true`, it would DELETE the row just kept. There the id is left off,
 * and the repeat gets the answer a body without one gets (doc/HIGHLIGHTS.md,
 * "One per place").
 */
function postBody(item: QueuedHighlight): Record<string, unknown> {
	const locks = (globalThis.navigator as { locks?: unknown } | undefined)?.locks;
	if (locks || !('press' in item.body)) return item.body;
	const body = { ...item.body };
	delete body.press;
	return body;
}

/**
 * One pass's highlights, each sent as the outbox lists it. Where the server
 * runs in this very browser (a tab, THIS PHONE) the outbox passes with the
 * network off too: a passage goes at once, and a page, which may have to come
 * from its source, waits for the network rather than spend its tries.
 */
function highlightPass() {
	const refused: QueuedHighlight[] = [];
	let moved = false;
	const offline = deviceOffline();
	return {
		async send(listed: OutboxItem): Promise<'moved' | 'stop' | 'skip'> {
			if (offline && !isQuoteKey(listed.key)) return 'skip';
			if (listed.after && Date.now() < listed.after) return 'skip';
			// Read again: taken back or revised since the list was.
			const item = await store()
				.get(listed.key)
				.catch(() => undefined);
			if (!item || item.refused) return 'skip';
			// No answer in time is no answer, a body cut off by the time limit
			// included (the POST may have landed, and the resend is the same
			// highlight), and a redirect to the sign-in page answers for the
			// address with a page, not a highlight: the item stays for the next pass.
			const res = await send(item.url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(postBody(item))
			});
			const status = res.redirected ? null : res.status;
			const answer = res.ok ? res.body : null;
			const a = arrival(status, item.tries);
			if (a.do === 'stop') {
				// A taken-back item is gone, and nothing will ever read its record: this
				// POST's own end is the last chance to clear it.
				superseded.delete(item.key);
				return 'stop';
			}
			moved = true;
			if (a.do === 'sent') {
				const settled = await landed(item, answer);
				if (settled === NOT_DONE) return 'moved';
				await store()
					.remove(item.key)
					.catch(() => undefined);
				remembered.delete(item.key);
				// At once and not at the pass's end: the reader's copy stops being `waiting`
				// the moment its row in the store does, so a late note finds the real row.
				told([{ item, answer: settled }]);
				return 'moved';
			}
			// DON'T SEND during the POST: writing the answer down would bring it back.
			const latest = await store()
				.get(item.key)
				.catch(() => undefined);
			if (!latest) {
				superseded.delete(item.key);
				remembered.delete(item.key);
				return 'moved';
			}
			if (a.do === 'later') {
				const after = Date.now() + SOURCE_WAIT_MS;
				const later: QueuedHighlight = { ...latest, tries: latest.tries + 1, after };
				await store()
					.put(later)
					.catch(() => undefined);
				remember(later);
			} else {
				// A join covers the waiting quotes it took in: a refusal of the join
				// must not lose them, notes included. Each goes back as
				// `queueHighlight` puts it (which clears the record its take-back
				// left), and only once every one is on the device is the join stored
				// refused, its covers gone with its body. A device that will not
				// write one, or the refused join, keeps the join as it was, waiting
				// and carrying them all, and the next pass meets the refusal again;
				// what this pass put back is taken off again, so no words wait twice.
				// A cover under the item's own key is the press itself, not
				// something it covers.
				const putBack: { key: string; had: QueuedHighlight | undefined }[] = [];
				let kept = true;
				for (const c of latest.covers ?? []) {
					if (c.key === item.key) continue;
					const had = await store()
						.get(c.key)
						.catch(() => undefined);
					if (!(await queueHighlight(c).catch(() => false))) {
						kept = false;
						break;
					}
					// One already waiting there is not this pass's to take off.
					if (!had || had.refused) putBack.push({ key: c.key, had });
				}
				// Nothing to resend, and a quote's body is the book's words: gone with the refusal.
				const marked: QueuedHighlight = {
					...latest,
					body: {},
					covers: undefined,
					revised: undefined,
					refused: a.why
				};
				kept &&= await store()
					.put(marked)
					.then(
						() => true,
						() => false
					);
				if (!kept) {
					for (const { key, had } of putBack) {
						if (had)
							await store()
								.put(had)
								.catch(() => undefined);
						else await takeBackHighlight(key);
					}
					return 'moved';
				}
				remembered.delete(item.key);
				refused.push(marked);
			}
			return 'moved';
		},
		end() {
			if (moved) told([], refused);
		}
	};
}

registerKind('highlight', { pass: () => highlightPass() });

/**
 * Send what waits on the outbox, highlights and every other kind, oldest
 * first, one sender at a time (`flushOutbox`). Whatever is left when it ends
 * keeps the trying going, and nothing left ends it.
 */
export const flushHighlights = (): Promise<void> => flushOutbox();
