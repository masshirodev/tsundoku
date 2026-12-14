import { cutKey } from './cover-pick.ts';

/**
 * The striped placeholder a cover shows until (or instead of) its image: 135°
 * stripes tinted by a per-series hue, with lightness and chroma from the theme
 * (`--cover-l`, `--cover-c`), so one hue reads correctly in dark and light.
 */
export function coverPlaceholder(hue: number, stripe = 6): string {
	const h = ((Math.round(hue) % 360) + 360) % 360;
	return (
		`repeating-linear-gradient(135deg, ` +
		`oklch(var(--cover-l) var(--cover-c) ${h}) 0 ${stripe}px, ` +
		`oklch(calc(var(--cover-l) - 0.04) var(--cover-c) ${h}) ${stripe}px ${stripe * 2}px)`
	);
}

/** A stable hue from a title, for series the scanner found without artwork. */
export function hueFor(seed: string): number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0) % 360;
}

/** What was chosen for a book's or a volume's own cover. */
export type BookChoice = { page: number | null; picture: string; cut: number | null };

/**
 * What a book cover's URL carries (doc/COVERS.md, "Books"): the choice it is
 * made from, so another is a new URL. Shared by the link and the route that
 * checks it.
 */
export const bookCoverVersion = ({ page, picture, cut }: BookChoice) =>
	(picture ? picture.slice(0, 12) : page === null ? 'first' : `p${page}`) +
	(picture || page !== null ? cutKey(cut).replace(':', '-') : '');
