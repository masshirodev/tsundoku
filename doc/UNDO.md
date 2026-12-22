# UNDO and its claim

A band's UNDO is pressed seconds or minutes after the act it takes back, and
another tab, a pass or a scan may have acted on the same thing in between. An
UNDO that reads "whatever is current" and takes it back then undoes the
newer act, not its own. So every UNDO carries a **claim**: what its act
wrote, as the act's answer gave it to the page, and it takes back only what
still matches. When nothing matches it refuses, saying why, and nothing
changes.

The claims in use:

- **`made`**: a Work's `created_at`, checked with `isSameWork` inside
  `mustBeWork` (`src/lib/server/works.ts`). The id alone is not a Work: an
  ended Work's id is handed to the next one made.
- **facts**: a snapshot of what the act wrote, posted back by the page and
  compared field by field before anything is written (`undoSeasonLinks`,
  `undoSave`, `undoMarkReadThrough`). A field changed since stays, and the
  answer says which.
- **a link's claim**: the entry a LINK wrote and its `linked_at`, which
  LINK's answer gives the page (`LinkClaim`, `src/lib/server/season-links.ts`;
  [`LINKS.md`](LINKS.md)). A link made again since, even of the same entry,
  is not this one.
- **a journal**: a server-side record keyed by the act's own moment (a
  merge's `appends[].at`, a duplicates batch's number). It is a claim only
  when the key cannot name a newer act; an in-memory record keyed by the
  series alone is replaced by the next act and is not.
- **a key**: a decision row's own key, deleting only that row. Safe when the
  only row it can find is the same decision (a NOT THIS pressed again is the
  same answer twice).

The refusal reads `LINKED OR DECIDED AGAIN SINCE` for links (a 409, drawn
as `… · NOTHING UNDONE` in the band), and each family's own words elsewhere.

## Every `undo*`

`rg -n "export (async )?function undo[A-Z]" src/lib/server` finds 37, in 16
files; `tmdbUndoLast` is the one that answers for TMDB's review under
another name. "Another tab" means any act on the same target between the
act and its UNDO: another tab, the pass, a scan.

| Function                                | Undoes                                | Claim                                                      | Another tab acted since: UNDO then                                                                                    | Verdict                                                                         |
| --------------------------------------- | ------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `undoLink` (`catalogue.ts`)             | LINK (AniList)                        | the link's claim                                           | refused, 409; the newer link stands                                                                                   | fixed (it deleted the current link)                                             |
| `undoSeasonLink` (`season-links.ts`)    | an anime season's LINK                | the link's claim                                           | refused, 409                                                                                                          | fixed, as `undoLink`; a second part's UNLINK is `unlinkSecondPart`, not an UNDO |
| `undoSeasonLinks` (`season-links.ts`)   | LINK N SEASONS                        | facts: each part's row and decision, before and after      | refused (`LINKED OR DECIDED AGAIN SINCE`), or `ALREADY UNDONE`                                                        | safe because every part is compared first                                       |
| `undoUnlink` (`catalogue.ts`)           | UNLINK                                | facts: the rows UNLINK took                                | refused when linked or decided since, `ALREADY UNDONE` when back                                                      | safe because every row is compared first                                        |
| `undoNone` (`catalogue.ts`)             | NONE OF THESE                         | a key: the series' `'none'` decision                       | a LINK since deleted the decision: false. A second NONE: that one goes, its own band then finds nothing               | safe because the only row it deletes is the same decision                       |
| `undoNoneSeason` (`season-links.ts`)    | an anime season's NONE OF THESE       | a key: the part's `'none'` decision                        | as `undoNone`                                                                                                         | safe, as `undoNone`                                                             |
| `undoSearch` (`catalogue.ts`)           | SEARCH AGAIN                          | a journal in memory, keyed by series (and season)          | another tab's SEARCH AGAIN replaced the record: this UNDO restores that tab's "before", which is this search's result | the bug's shape, low stakes (candidates only); a _Suggestion_                   |
| `undoSeasonDecline` (`books.ts`)        | NOT THIS on MIGHT BE SEASON N         | a key: `(series, offer)`                                   | a second NOT THIS is the same row (`DO NOTHING`)                                                                      | safe because the row means one thing                                            |
| `undoDismissal` (`books.ts`)            | NOT THIS on a GROUP suggestion        | a key: the set of ids                                      | a second dismissal of the same set is the same answer                                                                 | safe because the row means one thing                                            |
| `undoAppend` (`books.ts`)               | ADD TO A SHOW                         | a journal: the append's `at`                               | a season taken out since is not taken twice; one season left is refused                                               | safe because the record is the append's own                                     |
| `undoAdd` (`engine/backend.ts`)         | ADD from a source                     | none beyond "nothing downloaded or read"                   | rated, shelved or linked since: taken out anyway (`removeSeries`)                                                     | partly safe; a _Suggestion_ (claim `added_at`, as `putback.ts`' `WHO`)          |
| `undoPress` (`browse-press.ts`)         | a SELECT press's adds                 | facts: each series' key, still in the library              | as `undoAdd`; a re-ADD on a reused id is taken                                                                        | partly safe; a _Suggestion_ (claim `added_at`)                                  |
| `undoBatch` (`dupes-many.ts`)           | KEEP over a batch                     | a journal: the batch number                                | a number reused after an UNDO can name a newer batch                                                                  | mostly safe; a _Suggestion_ (claim the batch's `at`)                            |
| `undoDecision` (`dupes.ts`)             | one pair's decision                   | a key: the pair                                            | the pair re-decided after a refusal or an UNDO: the newer decision goes                                               | mostly safe; a _Suggestion_ (claim `at`)                                        |
| `undoDeleteHighlight` (`highlights.ts`) | DELETE of a highlight                 | a key plus state: deleted, inside the window               | it only ever un-deletes                                                                                               | safe because nothing is destroyed                                               |
| `undoKindSwitch` (`kind-switch.ts`)     | a kind switch                         | a journal in memory, keyed by series; checks the kind only | a switch back in another tab replaced the record; a LINK made since in the new catalogue is deleted                   | the bug's shape; a _Suggestion_                                                 |
| `undoSheet` (`library-file/opened.ts`)  | (reads what UNDO of an open would do) | n/a                                                        | writes nothing                                                                                                        | safe                                                                            |
| `undoUntil` (`library-file/open.ts`)    | (until when an open can be undone)    | n/a                                                        | writes nothing                                                                                                        | safe                                                                            |
| `undoOpen` (`library-file/open.ts`)     | opening a library file                | a journal: the import and its copy                         | every table it puts back is the copy's, whatever was done since                                                       | intended (a whole-library rollback); its sheet counts reads and adds only       |
| `undoLink` (`ranobe-review.ts`)         | LINK to a Ranobe work                 | none: the current row                                      | the newer link is deleted, and the wrong work's candidates are cleaned                                                | the bug's shape; a _Suggestion_                                                 |
| `undoMany` (`ranobe-review.ts`)         | LINK N MORE                           | none: the posted ids                                       | any of them relinked since is unlinked                                                                                | the bug's shape; a _Suggestion_                                                 |
| `undoNone` (`ranobe-review.ts`)         | NOT ON RANOBE                         | a key: the `'none'` decision                               | as `undoNone` above                                                                                                   | safe, as `undoNone`                                                             |
| `undoSearch` (`ranobe-review.ts`)       | SEARCH AGAIN                          | a journal in memory, keyed by series                       | as `undoSearch` above, and a pass's search since is wiped                                                             | the bug's shape; a _Suggestion_                                                 |
| `undoSave` (`series-edit.ts`)           | SAVE of a series' facts               | facts: each field's value and set time                     | a field changed since stays, and is named                                                                             | safe                                                                            |
| `undoMarkReadThrough` (`series.ts`)     | MARK READ THROUGH                     | facts: each chapter's read stamp and place                 | a chapter read since is kept, and counted                                                                             | safe                                                                            |
| `undoDecline` (`tmdb-surround.ts`)      | NOT THIS on a TMDB offer              | a key: `(series, offer)`                                   | the same row                                                                                                          | safe because the row means one thing                                            |
| `tmdbUndoLast` (`tmdb-links.ts`)        | the TMDB review's LINK, NONE, UNLINK  | a journal in memory, keyed by series                       | another tab's act replaced the record; a link made elsewhere since is deleted                                         | the bug's shape; a _Suggestion_                                                 |
| `undoWorkSave` (`works.ts`)             | SAVE of a Work's facts                | `made` plus facts                                          | refused when the Work ended; a field changed since stays                                                              | safe                                                                            |
| `undoCreate` (`works.ts`)               | making a Work                         | `made` plus its members                                    | refused when either changed                                                                                           | safe                                                                            |
| `undoAdd` (`works.ts`)                  | adding a series to a Work             | as `undoAdds`                                              | as `undoAdds`                                                                                                         | safe                                                                            |
| `undoAdds` (`works.ts`)                 | adding series to Works                | `made`, and the membership row itself                      | taken out or moved since: refused                                                                                     | safe                                                                            |
| `undoTakeOut` (`works.ts`)              | TAKE OUT of a part                    | `made`, and the series free                                | re-added or moved since: refused                                                                                      | safe because it only inserts                                                    |
| `undoTakeOuts` (`works.ts`)             | several TAKE OUTs                     | as `undoTakeOut`                                           | as `undoTakeOut`                                                                                                      | safe                                                                            |
| `undoReorder` (`works.ts`)              | a Work's reorder                      | none: the old positions, written blind                     | a newer order is overwritten                                                                                          | the bug's shape, reached by no route yet; a _Suggestion_                        |
| `undoRename` (`works.ts`)               | a Work's rename                       | `made` only: the Work, not the name                        | a newer name is overwritten                                                                                           | the bug's shape in the field, reached by no route yet; a _Suggestion_           |
| `undoUngroup` (`works.ts`)              | UNGROUP of a Work                     | `made`, the members free                                   | a member regrouped since: refused                                                                                     | safe because it only inserts                                                    |
| `undoHideWhole` (`works.ts`)            | HIDE, with its take-outs              | facts: the ids it hid                                      | a lone series hidden again since is shown anyway (`hidden` has no time)                                               | partly safe                                                                     |
| `undoWorkOffer` (`works.ts`)            | NOT THIS on a Work offer              | a key with the Work's moment                               | the same row                                                                                                          | safe                                                                            |

The ones marked _Suggestion_ are in files another slot owns; each patch's
shape is in that slot's notes. The two fixed here are the link family's.
Taking a series out has no UNDO of its own beyond ADD's and a merge's; what
goes with it is in [`DELETING.md`](DELETING.md), "One way out".
