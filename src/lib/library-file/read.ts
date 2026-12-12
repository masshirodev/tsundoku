import { check, type Checked } from './check.ts';
import { openContainer, type Source } from './container.ts';
import { LIMITS, type Limits } from './limits.ts';
import { unpack } from './pieces.ts';
import type { Counts, Manifest, Step } from './records.ts';

/**
 * A library file, opened (doc/LIBRARY-FILE.md, "Opening"). `checked` reads the
 * whole file and writes nothing; `records` reads it again, through the same
 * checks, for whoever fills a database.
 */
export type LibraryFile = {
	locked: boolean;
	/**
	 * The first pass: every block, every record, every reference and the
	 * counts. `each` sees every record as it passes, for what a preview draws.
	 */
	checked(each?: (item: Checked) => void): Promise<{ manifest: Manifest; counts: Counts }>;
	/** The second: the same records again. Refuses as the first does, if the file changed since. */
	records(): AsyncGenerator<Checked, { manifest: Manifest; counts: Counts }>;
};

export type ReadOptions = {
	password?: string | null;
	limits?: Limits;
	/** This reader's format and its steps; the specs' to change. */
	format?: number;
	steps?: Record<number, Step>;
};

/** Refuses with `LibraryFileRefused`, whose `refusal` is the reason and its facts. */
export async function openLibraryFile(
	source: Source,
	opts: ReadOptions = {}
): Promise<LibraryFile> {
	const limits = opts.limits ?? LIMITS;
	const container = await openContainer(source, opts.password ?? null, limits);
	const records = () =>
		check(unpack(container.blocks(), limits), {
			limits,
			format: opts.format,
			steps: opts.steps
		});
	return {
		locked: container.locked,
		records,
		async checked(each) {
			const all = records();
			for (;;) {
				const { done, value } = await all.next();
				if (done) return value;
				each?.(value);
			}
		}
	};
}
