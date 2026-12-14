/**
 * What a library file may hold (doc/LIBRARY-FILE.md, "Limits"). The file is
 * foreign input, so everything it can make a reader keep or count has an end,
 * and each end is far above a real library (about 7,000 series, 51,000 entries
 * and a log of hundreds of thousands). The writer keeps inside the same ones.
 */

const MiB = 1024 * 1024;

/** The bytes a sealed block holds: the most a reader or a writer has in hand at once, twice. */
export const BLOCK_BYTES = MiB;

export type Limits = {
	/** The rounds of the password's derivation, which the file names: four billion would hang the app. */
	roundsMin: number;
	roundsMax: number;
	/** What one piece unpacks to. */
	pieceBytes: number;
	/** One record's line, in characters. */
	line: number;
	/** How deep a record's JSON goes. */
	depth: number;
	/** Every record's text together, unpacked. Pictures are stored as they are, so the file's size bounds them. */
	textBytes: number;
	/** One picture or clip. */
	pictureBytes: number;
	/** A picture chosen as a cover: it is read whole before it is kept. */
	coverBytes: number;
	series: number;
	entries: number;
	events: number;
	highlights: number;
	/** Every other record: shelves, Works, people, sources, extensions and the rest. */
	others: number;
};

export const LIMITS: Limits = {
	roundsMin: 1_000,
	roundsMax: 5_000_000,
	pieceBytes: MiB,
	line: 32 * MiB,
	depth: 12,
	textBytes: 1024 * MiB,
	pictureBytes: 2048 * MiB,
	coverBytes: 32 * MiB,
	series: 200_000,
	entries: 5_000_000,
	events: 20_000_000,
	highlights: 500_000,
	others: 200_000
};
