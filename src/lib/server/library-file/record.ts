import { getSetting, setSetting } from '../settings.ts';
import type { Made } from './saves.ts';

/**
 * What is remembered of the last library file, for SETTINGS' SAVE row
 * (doc/LIBRARY-FILE.md, "What is remembered"). The row of `settings` says how
 * many hidden series went in, so **nothing but `lastSaved` hands it to a page**,
 * and that says so with reveal on only. The file's size stays here too: with
 * hidden series in it, it would be the size of a library the screen doesn't show.
 */
type Saved = Made & { at: number; name: string };

/** A name as a list shows it: one line, no folders, and no longer than a disk takes. */
const plain = (name: string) =>
	name
		.slice(0, 1_000)
		.split(/[/\\]/)
		.at(-1)!
		// eslint-disable-next-line no-control-regex -- they are what is taken out
		.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '')
		.trim()
		.slice(0, 255);

export function keepSaved(made: Made, name: string, at: number): void {
	const saved: Saved = { ...made, at, name: plain(name) };
	setSetting('library_file_saved', JSON.stringify(saved));
}

/** The last file as SETTINGS says it. `hidden` is there with reveal on alone. */
export type LastSaved = {
	at: number;
	name: string;
	/** The series in it that show. */
	series: number;
	hidden?: { in: number } | { out: true };
};

export function lastSaved(reveal: boolean): LastSaved | null {
	const raw = getSetting('library_file_saved');
	if (!raw) return null;
	let s: Saved;
	try {
		s = JSON.parse(raw) as Saved;
	} catch {
		return null;
	}
	const hidden: Pick<LastSaved, 'hidden'> = !reveal
		? {}
		: s.hidden > 0
			? { hidden: { in: s.hidden } }
			: s.leftOut
				? { hidden: { out: true } }
				: {};
	return { at: s.at, name: s.name, series: s.shown, ...hidden };
}
