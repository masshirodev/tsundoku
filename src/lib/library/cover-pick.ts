/**
 * What is chosen as a cover, and where it is cut (doc/COVERS.md, "Chosen" and
 * "The cut"). Pure: the edit page's picker, the server's thumbnail, the page
 * menu's answer and a library file all read a choice by these rules.
 *
 * A choice has one of two shapes, never both:
 * - **a page** (`entry`, `page`): a page of one of its own entries, read again
 *   whenever the thumbnail is made;
 * - **a kept picture** (`picture`): a picture of the reader's, an address, a
 *   frame, or one the series had, kept in the data folder under a name made of
 *   its content.
 *
 * `at` is when it was chosen, BACK TO AUTOMATIC included, so a later choice can
 * be told from the one a save made; null when nobody ever chose.
 */

export type CoverChoice = {
	entry: number | null;
	page: number | null;
	picture: string;
	/** The place of the frame along the side with room to spare, 0 to 1; null is where an unmoved one goes. */
	cut: number | null;
	/** What a kept picture was, for the line that names it (`coverFrom`). */
	from: string;
	at: number | null;
};

export const AUTOMATIC: CoverChoice = {
	entry: null,
	page: null,
	picture: '',
	cut: null,
	from: '',
	at: null
};

export const isChosen = (c: CoverChoice): boolean =>
	c.picture !== '' || (c.entry !== null && c.page !== null);

/** When it was chosen; 0 for a page chosen before that was kept, -1 for nothing ever chosen. */
export const chosenAt = (c: CoverChoice): number => c.at ?? (isChosen(c) ? 0 : -1);

/** Whether two choices draw the same cover, whenever each was made. */
export const sameCover = (a: CoverChoice, b: CoverChoice): boolean =>
	isChosen(a) === isChosen(b) &&
	(!isChosen(a) || (a.picture === b.picture && pageOf(a) === pageOf(b) && a.cut === b.cut));
const pageOf = (c: CoverChoice) => (c.picture ? '' : `${c.entry}:${c.page}`);

/** The name a kept picture may have: 40 hex digits of its content, and what its bytes are. */
const PICTURE_NAME = /^[0-9a-f]{40}\.(?:webp|png)$/;
export const isPictureName = (v: unknown): v is string =>
	typeof v === 'string' && PICTURE_NAME.test(v);
/** Every name in a text: a journal holds whole rows as JSON. */
export const pictureNamesIn = (s: string): string[] =>
	s.match(/(?<![0-9a-f])[0-9a-f]{40}\.(?:webp|png)\b/g) ?? [];

// ---- the cut -------------------------------------------------------------------------

/** A tile's shape, wide by tall. */
export const TILE = { width: 2, height: 2.9 };
export type Box = { left: number; top: number; width: number; height: number };

/** Which way the frame can move in a picture of this size; null where it fits whole. */
export function roomy(width: number, height: number): 'across' | 'down' | null {
	const box = cutBox(width, height, 0);
	return box.width < width ? 'across' : box.height < height ? 'down' : null;
}

/**
 * The piece of a picture its tile shows, in whole pixels: the largest of the
 * tile's shape, at `cut` along the side that has room. Unmoved, a tall one is
 * cut from its top, where a page's first panel is, and a wide one from its
 * middle. The page draws with it and `thumbnail()` cuts with it.
 */
export function cutBox(width: number, height: number, cut: number | null): Box {
	const across = Math.min(width, Math.max(1, Math.round((height * TILE.width) / TILE.height)));
	if (across < width)
		return { left: Math.round((width - across) * (cut ?? 0.5)), top: 0, width: across, height };
	const down = Math.min(height, Math.max(1, Math.round((width * TILE.height) / TILE.width)));
	return { left: 0, top: Math.round((height - down) * (cut ?? 0)), width, height: down };
}

/** A cut as it is kept: four places are finer than a pixel of any picture kept. Null for what isn't one. */
export function cutOf(v: unknown): number | null {
	if (typeof v !== 'number' || !Number.isFinite(v)) return null;
	return Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
}

/** The frame's place after one press of an arrow: a twentieth of the room, from where it is. */
export function nudged(width: number, height: number, cut: number | null, by: -1 | 1): number {
	const now = cut ?? (roomy(width, height) === 'across' ? 0.5 : 0);
	return cutOf(now + by * 0.05)!;
}

/** The frame's place after a drag of `moved` picture pixels from `cut`. */
export function dragged(width: number, height: number, cut: number | null, moved: number): number {
	const across = roomy(width, height) === 'across';
	const box = cutBox(width, height, 0);
	const room = across ? width - box.width : height - box.height;
	if (room <= 0) return 0;
	return cutOf((cut ?? (across ? 0.5 : 0)) + moved / room)!;
}

/** The cut as a thumbnail's name has it: nothing while unmoved, so every name from before holds. */
export const cutKey = (cut: number | null) => (cut === null ? '' : `:c${cut}`);

// ---- where a kept picture is from ------------------------------------------------------

/**
 * What a kept picture was, as it is stored: a word, and a name where one tells
 * it apart. Of an address only the host: an address can hold a key, and this
 * goes into a library file.
 */
export const FROM = ['mine', 'web', 'source', 'link', 'files', 'epub', 'first', 'frame', 'part'];
export type CoverFrom = { what: string; name: string };
export const FROM_MOST = 300;
export const fromText = (what: string, name = '') =>
	(name ? `${what}:${name}` : what).replace(/[\0\r\n]/g, ' ').slice(0, FROM_MOST);
export function coverFrom(s: string): CoverFrom | null {
	const at = s.indexOf(':');
	const what = at < 0 ? s : s.slice(0, at);
	return FROM.includes(what) ? { what, name: at < 0 ? '' : s.slice(at + 1) } : null;
}

/** An address's host, as it is named and kept; null when it isn't an http address. */
export function hostOf(address: string): string | null {
	try {
		const u = new URL(address);
		return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
	} catch {
		return null;
	}
}

// ---- a save and its UNDO ---------------------------------------------------------------

/** Which cover: the series' own, or that of a book or a volume, by one of its entries. */
export type CoverOf = number | null;

/** What a cover was when the page opened: enough to tell it changed since. */
export type CoverSign = {
	picture: string;
	entry: number | null;
	page: number | null;
	cut: number | null;
	at: number | null;
};
export const coverSign = ({ picture, entry, page, cut, at }: CoverChoice): CoverSign => ({
	picture,
	entry,
	page,
	cut,
	at
});

export type CoverChange = { of: CoverOf; was: CoverSign; to: CoverChoice };
/** A cover as a save found it and as it left it. */
export type CoverUndo = {
	of: CoverOf;
	was: CoverChoice;
	now: CoverChoice;
	/** A single's one book, whose cover is its series' too, and what was chosen for it. */
	book?: { entry: number; was: CoverChoice };
};
export type CoverConflict = { of: CoverOf; yours: CoverChoice; theirs: CoverChoice };

const stood = (now: CoverChoice, was: CoverSign) =>
	sameCover(now, { ...was, from: '' }) && (now.at ?? null) === (was.at ?? null);

/**
 * A save's covers, against what is there now: the ones to write, or the ones
 * another device changed since the page opened. `at` is the save's own moment.
 */
export function saveCovers(
	changes: readonly CoverChange[],
	now: (of: CoverOf) => CoverChoice,
	at: number
): { undo: CoverUndo[]; conflicts: CoverConflict[] } {
	const undo: CoverUndo[] = [];
	const conflicts: CoverConflict[] = [];
	for (const c of changes) {
		const is = now(c.of);
		// Both devices want the same, or it is so already.
		if (sameCover(is, c.to)) continue;
		if (!stood(is, c.was)) conflicts.push({ of: c.of, yours: c.to, theirs: is });
		else undo.push({ of: c.of, was: is, now: { ...c.to, at } });
	}
	return { undo, conflicts };
}

/**
 * UNDO of them: each as it was, unless it was chosen again since, from this page
 * or from the reader's menu. `lost` are the ones whose picture is gone: they
 * stay as they are.
 */
export function putBackCovers(
	undo: readonly CoverUndo[],
	now: (of: CoverOf) => CoverChoice | null,
	has: (picture: string) => boolean
): { back: CoverUndo[]; not: CoverUndo[]; lost: CoverUndo[]; already: boolean } {
	const back: CoverUndo[] = [];
	const not: CoverUndo[] = [];
	const lost: CoverUndo[] = [];
	let already = undo.length > 0;
	for (const u of undo) {
		const is = now(u.of);
		if (is && sameCover(is, u.was) && (is.at ?? null) === (u.was.at ?? null)) continue;
		already = false;
		if (!is || (is.at ?? null) !== (u.now.at ?? null) || !sameCover(is, u.now)) not.push(u);
		else if (u.was.picture !== '' && !has(u.was.picture)) lost.push(u);
		else back.push(u);
	}
	return { back, not, lost, already };
}

/** Of two choices for one cover, the later one: a fold, a season leaving its show. */
export const laterCover = (a: CoverChoice, b: CoverChoice): CoverChoice =>
	chosenAt(b) > chosenAt(a) ? b : a;

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isWhen = (v: unknown): v is number | null => v === null || isCount(v);

/** A choice someone posted, read field by field; null for one that isn't whole, or is of both shapes. */
export function choiceFrom(v: unknown): CoverChoice | null {
	if (typeof v !== 'object' || v === null) return null;
	const c = v as Record<string, unknown>;
	const at = c.at ?? null;
	const cut = c.cut ?? null;
	const from = c.from ?? '';
	if (!isWhen(at) || typeof from !== 'string') return null;
	if (cut !== null && (typeof cut !== 'number' || cutOf(cut) !== cut)) return null;
	const entry = c.entry ?? null;
	const page = c.page ?? null;
	const picture = c.picture ?? '';
	if (picture !== '') {
		if (!isPictureName(picture) || entry !== null || page !== null) return null;
		if (from !== '' && (!coverFrom(from) || from !== fromText(from))) return null;
		return { entry: null, page: null, picture, cut, from, at };
	}
	if (entry === null && page === null) return { ...AUTOMATIC, at };
	if (!isCount(entry) || entry === 0 || !isCount(page)) return null;
	return { entry, page, picture: '', cut, from: '', at };
}
