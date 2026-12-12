import { join } from '../fspath.ts';
import { KINDS, kindFacts, type Kind, type KindFacts } from '../../library/kinds.ts';
import { TSUNDOKU_DEVICE } from '../engine/device.ts';
import type { RootFor } from './fill.ts';

/**
 * Which root each opened series is filed under, in `library` (this install's
 * library folder): the one its own source's ADD files a new series under, so
 * the next one added joins it. No root travels in the file
 * (doc/LIBRARY-FILE.md, "Opening").
 */
export const rootsUnder =
	(library: string): RootFor =>
	({ originKey, kind }) => {
		const under = (name: string) => ({ name, path: join(library, name) });
		const facts = KINDS.includes(kind as Kind) ? (kindFacts(kind as Kind) as KindFacts) : null;
		// Video is filed by its kind, whatever source it came from.
		if (facts?.storage) return under(facts.storage.folder);
		const family = /^[a-z-]+(?=:)/.exec(originKey ?? '')?.[0];
		if (family === 'mihon' || family === 'mihon-dir') return under('Mihon');
		if (family === 'opds') return under('OPDS');
		if (family === 'lnreader')
			return { name: 'Library', path: join(library, 'devices', TSUNDOKU_DEVICE, 'Library') };
		// EPUBs' and a folder's: the library folder itself.
		return { name: 'Library', path: library };
	};
