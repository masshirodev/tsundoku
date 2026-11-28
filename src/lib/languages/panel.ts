/**
 * The lookup panel's rules, the same for every pack (doc/LANGUAGES.md, "In the
 * reader"; doc/JAPANESE.md, "The panel"). Pure: the panel component and the
 * readers draw from these. What a pack names its parts of speech, and how it
 * says an inflection, are the pack's (`./ja/panel.ts`, `./en.ts`).
 */

export type Placement =
	/** Portrait, the block in the top half: the panel rises from the bottom. */
	| { kind: 'bottom' }
	/** Portrait, the block in the bottom half: the panel hangs from the top, ruled below. */
	| { kind: 'top' }
	/** Landscape: a 420px column on the side away from the block. */
	| { kind: 'side'; side: 'left' | 'right' }
	/** Phone: from the bottom, the page slid up by `lift` px so the block clears it. */
	| { kind: 'phone'; lift: number };

export const PANEL_H = 600;
export const PANEL_W = 420;
/** Below this width the screen is a phone: the page slides instead. */
export const PHONE_W = 600;
/** Room left between the block and the panel's edge, on a phone. */
const CLEAR = 16;

/**
 * Where the panel goes for a block on screen (`rect`, in px, in a viewport of
 * `vw` × `vh`): the half of the screen away from the block.
 */
export function placement(
	rect: { top: number; bottom: number; left: number; right: number },
	vw: number,
	vh: number
): Placement {
	if (vw < PHONE_W) {
		const panelTop = vh - Math.min(PANEL_H, vh * 0.6);
		return { kind: 'phone', lift: Math.max(0, Math.round(rect.bottom + CLEAR - panelTop)) };
	}
	if (vw > vh) {
		const middle = (rect.left + rect.right) / 2;
		return { kind: 'side', side: middle < vw / 2 ? 'right' : 'left' };
	}
	return (rect.top + rect.bottom) / 2 < vh / 2 ? { kind: 'bottom' } : { kind: 'top' };
}

export type WordCell = {
	/** Index into the tokens. */
	i: number;
	/** A word to tap; false for punctuation and symbols, drawn muted. */
	word: boolean;
};

/** The block's text as cells: a word per lookupable token, punctuation between. */
export function wordCells(tokens: { lookupable: boolean }[]): WordCell[] {
	return tokens.map((t, i) => ({ i, word: t.lookupable }));
}

/** The token first selected: the first word. */
export function firstWord(tokens: { lookupable: boolean }[]): number {
	const i = tokens.findIndex((t) => t.lookupable);
	return i < 0 ? 0 : i;
}

/** "1ST", "2ND", "3RD", "4TH", "11TH". */
export function ordinal(n: number): string {
	const teen = n % 100 >= 11 && n % 100 <= 13;
	const suffix = teen ? 'TH' : (['TH', 'ST', 'ND', 'RD'][n % 10] ?? 'TH');
	return `${n}${n % 10 > 3 ? 'TH' : suffix}`;
}
