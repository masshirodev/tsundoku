import { define as defineJa, dictionaryAvailable } from '../japanese/dict.ts';
import * as english from './en.ts';
import type { Entry, PackId } from '../../languages/types.ts';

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
	}
};

const en: ServerPack = {
	id: 'en',
	available: english.available,
	define: (q) => {
		const surface = q.get('surface') ?? '';
		return surface ? english.define({ surface, after: q.get('after') ?? '' }) : [];
	}
};

/** Every pack, in the registry's order: the order a tie between two is settled in. */
export const serverPacks: readonly ServerPack[] = [ja, en];

/** The pack an older reader meant when it named none, or one this workstation does not have. */
export const DEFAULT_PACK: ServerPack = ja;

/** The pack a request names; the default for none, or for a name no pack has. */
export function packById(id: string | null | undefined): ServerPack {
	return serverPacks.find((p) => p.id === id) ?? DEFAULT_PACK;
}
