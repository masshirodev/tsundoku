import { kindUnit, moveKindOf, type Kind, type MoveKind } from '$lib/library/kinds';
import { movesVideo } from '$lib/library/move';
import { kindName } from '$lib/i18n/kinds';

/*
 * The words MOVE's screens print for a series' kind (doc/MOVE.md), asked of
 * the registry rather than spelled from a kind's name. Each
 * says what the comparison it replaced said, for every kind:
 * tests/move-domain.spec.ts asserts all five.
 */

/** The sources SEARCH asks on a hidden series' empty pane: `anime` or `manga`. */
export const searchedSources = (kind: Kind): MoveKind => moveKindOf(kind);

/** What the MOVED band counts: EPISODE on video, CHAPTER on everything else (a novel's too). */
export const movedUnit = (kind: Kind): string => kindUnit(moveKindOf(kind)).long;

/**
 * The comparison head's kind: ANIME for a video move, else the series' own
 * kind. Drawn, never compared, so it is the kind's name in the reader's
 * language (doc/I18N.md); in English it is the kind's name in capitals.
 */
export const comparedKind = (move: MoveKind, kind: Kind): string =>
	kindName(movesVideo(move) ? 'anime' : kind);
