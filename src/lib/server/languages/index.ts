import { define as defineJa, dictionaryAvailable } from './ja/dict.ts';
import { JA_OCR } from './ja/ocr.ts';
import * as english from './en.ts';
import type { Entry, PackId } from '../../languages/types.ts';
import type { OcrHalf, OcrPack } from '../ocr/queue.ts';

/**
 * The packs the workstation answers for (doc/LANGUAGES.md), beside the
 * device's registry (`src/lib/languages/index.ts`). A route asks this registry
 * for a pack and never knows which language answered.
 */

export type ServerPack = {
	id: PackId;
	/** Whether the pack's dictionary is built: the panel leaves LOOK UP out without it. */
	available(): boolean;
	/**
	 * A tap's entries, from the query the device's `query()` built. Null when
	 * the query asks nothing the pack can look up: that answer is not cached,
	 * so a reader that asks properly next time is not served the empty one.
	 */
	define(query: URLSearchParams): Entry[] | null;
	/**
	 * How the pack's pages are read into text (doc/LANGUAGES.md, "OCR"):
	 * `mode: 'batch'` on the workstation's timer, or null for a pack with no
	 * OCR, whose manga has no LOOK UP.
	 */
	ocr: OcrHalf | null;
	/**
	 * Whether a lookup in the pack is logged for mining (doc/LANGUAGES.md,
	 * "Mining"): only a pack whose words can become cards. The device's
	 * registry says the same, and its panel posts nothing for a pack without.
	 */
	mining: boolean;
};

const ja: ServerPack = {
	id: 'ja',
	available: dictionaryAvailable,
	define: (q) => {
		const lemma = q.get('lemma') ?? '';
		if (!lemma) return null;
		return defineJa({
			lemma,
			surface: q.get('surface') ?? undefined,
			reading: q.get('reading') ?? undefined
		});
	},
	ocr: JA_OCR.ocr,
	mining: true
};

const en: ServerPack = {
	id: 'en',
	available: english.available,
	define: (q) => {
		const surface = q.get('surface') ?? '';
		return surface ? english.define({ surface, after: q.get('after') ?? '' }) : [];
	},
	ocr: null,
	mining: false
};

/** Every pack, in the registry's order: the order a tie between two is settled in. */
export const serverPacks: readonly ServerPack[] = [ja, en];

/** The pack an older reader meant when it named none, or one this workstation does not have. */
export const DEFAULT_PACK: ServerPack = ja;

/** The pack a request names; the default for none, or for a name no pack has. */
export function packById(id: string | null | undefined): ServerPack {
	return serverPacks.find((p) => p.id === id) ?? DEFAULT_PACK;
}

/**
 * Whether a lookup sent with `id` is logged for mining. No id is the default
 * pack's, as for `packById`: the lookups a device queued offline before the
 * panel sent its pack, and an older bundle's, are Japanese. An id no pack has
 * is refused, unlike `packById`, which would answer it with the default.
 */
export function minesFor(id: string | undefined): boolean {
	const pack = id === undefined ? DEFAULT_PACK : serverPacks.find((p) => p.id === id);
	return pack?.mining ?? false;
}

/**
 * The packs whose pages the timer reads in batches, in the registry's order,
 * each yielding to the ones before it: a series two rules would take is the
 * first one's (doc/LANGUAGES.md, "OCR").
 */
export function batchPacks(packs: readonly ServerPack[] = serverPacks): OcrPack[] {
	const out: OcrPack[] = [];
	for (const p of packs)
		if (p.ocr?.mode === 'batch') out.push({ id: p.id, ocr: p.ocr, yieldsTo: [...out] });
	return out;
}
