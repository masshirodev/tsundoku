import { KINDS, type Kind } from '$lib/library/kinds';
import { choiceFrom } from '$lib/library/cover-pick';
import type { KindChanged, KindFact, KindUndo, SeriesUndo } from '$lib/library/series-edit';
import { editUndo } from '../posted-facts';

/**
 * A kind posted by the edit page or by its UNDO, read field by field as
 * `posted-facts.ts` reads the rest: what may be written with it is the writer's
 * to say (`saveSeries`, `undoSave`).
 */
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isKind = (v: unknown): v is Kind => KINDS.includes(v as Kind);
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The kind the form posts: undefined for none, null for one that isn't whole. */
export function postedKind(v: unknown): KindChanged | undefined | null {
	if (v === undefined) return undefined;
	return isObj(v) && isKind(v.was) && isKind(v.to) ? { was: v.was, to: v.to } : null;
}

function kindFact(v: unknown): KindFact | null {
	if (!isObj(v) || !isKind(v.is)) return null;
	if (v.set !== null && !isWhole(v.set)) return null;
	if (v.source !== null && !isKind(v.source)) return null;
	return { is: v.is, set: v.set as number | null, source: v.source as Kind | null };
}

function kindUndo(v: unknown): KindUndo | null {
	const was = isObj(v) ? kindFact(v.was) : null;
	const now = isObj(v) ? kindFact(v.now) : null;
	if (!was || !now) return null;
	const { book } = v as Obj;
	if (book === undefined) return { was, now };
	const had = isObj(book) && isWhole(book.entry) ? choiceFrom(book.was) : null;
	return had ? { was, now, book: { entry: (book as { entry: number }).entry, was: had } } : null;
}

const none = (v: unknown) => v === undefined || (isObj(v) && Object.keys(v).length === 0);

/** A save's facts for its UNDO, the kind with them. `editUndo` reads the rest, and refuses a save of nothing else. */
export function undoOf(v: unknown, seriesId: number): SeriesUndo | null {
	if (!isObj(v) || v.kind === undefined) return editUndo(v, seriesId);
	const kind = kindUndo(v.kind);
	if (!kind) return null;
	const rest = editUndo(v, seriesId);
	if (rest) return { ...rest, kind };
	const alone =
		v.seriesId === seriesId &&
		isWhole(v.at) &&
		none(v.told) &&
		none(v.kept) &&
		v.cover === undefined &&
		isObj(v.names) &&
		v.names.edited === null;
	if (!alone) return null;
	return {
		seriesId,
		at: v.at as number,
		told: {},
		names: { was: [], now: [], old: [], removed: [], set: null, edited: null },
		kept: {},
		kind
	};
}
