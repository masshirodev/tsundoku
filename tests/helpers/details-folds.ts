/**
 * The `@media` query SeriesPanel.svelte uses to fold DETAILS' rows
 * (`src/routes/series/[id]/SeriesPanel.svelte`, the `@media` that folds
 * DETAILS): a phone's width. A TV draws no fold (MORE). Above it the panel
 * draws FILE and the other rows inline; at it they sit behind DETAILS' line.
 *
 * One copy, so a spec that has to know whether DETAILS is folded reads the
 * app's rule and not a stale transcription of it.
 * Read it with `matchMedia` before the panel draws, never with a one-shot
 * `isVisible()`: a line that has not drawn yet reads as "no fold" on a loaded
 * phone.
 */
export const DETAILS_FOLDS = '(max-width: 599px)';
