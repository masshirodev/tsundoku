import type { FileRepository, FileServer, FileSource } from '../../library-file/holds.ts';
import type { Refusal } from '../../library-file/refusal.ts';

/**
 * What `imports.outcome` keeps of a library file (doc/LIBRARY-FILE.md, "What
 * the row keeps"). **It tells of hidden series**, so it is the server's alone:
 * every page is answered by `opened.ts`, which says what the viewer may see.
 */
export type FileOutcome = {
	/** Nothing of it is known until the password: not even where it was saved. */
	locked?: true;
	refusal?: Refusal;
	/** Why the open stopped, when it was not cut off. */
	failure?: 'no-room' | 'changed' | 'error';
	from?: { install: string; edition: 'self' | 'web' | 'local'; savedAt: number; app: string };
	/** The step it is at, while it runs. */
	step?: 'copy' | 'read' | 'write';
	/** What each viewer is told of how many series: written as it goes. */
	progress?: { shown: [done: number, of: number]; all: [done: number, of: number] };
	/** When the copy for UNDO was taken, and what it weighs. */
	copiedAt?: number;
	copyBytes?: number;
	/**
	 * What the file needs of this install: `shown`, what the preview told a viewer here
	 * with reveal off as the open began (`toldOfFile`, facts.ts); `all`, everything.
	 */
	needs?: { shown: Needs; all: Needs };
	/** Settings taken from it. */
	settings?: number;
	/** The highest ids given, so what comes after never takes one again. */
	top?: { series: number; entries: number };
	/** REPLACE THIS LIBRARY. */
	replaced?: true;
	/** Series read further than they were here, by their ids. */
	moved?: number[];
	/** Series that show here and were hidden in the file: counted with reveal on alone. */
	apart?: number[];
	undone?: number;
	/** THE LAST OPEN DIDN'T FINISH was seen. */
	seen?: true;
};

/** What was asked for, never whether it is done: that is the library's to say each time. */
export type Needs = {
	repositories: FileRepository[];
	sources: FileSource[];
	servers: FileServer[];
	trackers: { service: string; userName: string }[];
	/** Shelves the open made, by name. */
	shelves: string[];
};
