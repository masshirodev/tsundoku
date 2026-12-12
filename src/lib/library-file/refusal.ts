/**
 * Why a library file is refused, as data: the screens word it
 * (doc/LIBRARY-FILE.md, "Refusals"). Nothing was written when one is answered
 * by the check.
 */
export type Refusal =
	/** Not a library file at all. */
	| { reason: 'not-a-library-file' }
	/**
	 * It ends before its end. `got` is what arrived. What was saved can't be
	 * known: the file is written as it is made, so its size isn't in it.
	 */
	| { reason: 'cut-short'; got: number }
	/** A byte of it changed, or a part is missing, repeated or out of place, or it says something no library can. */
	| { reason: 'damaged'; what: string }
	/** Saved by a newer tsundoku: `app` is its version, null when even that can't be read. */
	| { reason: 'newer'; format: number; app: string | null }
	/** Locked, and no password was given. Its size is all it says. */
	| { reason: 'locked'; bytes: number }
	| { reason: 'wrong-password' }
	/** More than tsundoku opens (limits.ts): which limit, and its value. */
	| { reason: 'too-large'; what: string; limit: number };

export class LibraryFileRefused extends Error {
	refusal: Refusal;
	constructor(refusal: Refusal) {
		super(
			`library file refused: ${refusal.reason}${'what' in refusal ? ` (${refusal.what})` : ''}`
		);
		this.name = 'LibraryFileRefused';
		this.refusal = refusal;
	}
}

export const damaged = (what: string) => new LibraryFileRefused({ reason: 'damaged', what });
export const tooLarge = (what: string, limit: number) =>
	new LibraryFileRefused({ reason: 'too-large', what, limit });
