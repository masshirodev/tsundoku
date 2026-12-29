/**
 * The phone clause of the `@media` query SeriesPanel.svelte uses to fold
 * DETAILS' rows (`src/routes/series/[id]/SeriesPanel.svelte`, the `@media`
 * that folds DETAILS): a phone's width. A TV draws no fold (MORE). Above it
 * the panel draws FILE and the other rows inline; at it they sit behind
 * DETAILS' line.
 *
 * A transcription of the app's fold query minus its TV clause, not the rule
 * itself. SeriesPanel.svelte folds `.details` under `(max-width: 599px),
 * (pointer: none) and (min-width: 900px)`; this keeps the phone clause alone,
 * because a TV hides DETAILS whole (its `(pointer: none) and (min-width:
 * 900px)` block sets `.details`, `.details.open` and `.details-line` to
 * `display: none`) and draws MORE instead. A change to the phone clause in
 * SeriesPanel.svelte is made here too; every spec reads this one copy.
 * Read it with `matchMedia` before the panel draws, never with a one-shot
 * `isVisible()`: a line that has not drawn yet reads as "no fold" on a loaded
 * phone.
 */
export const DETAILS_FOLDS = '(max-width: 599px)';
