import type { PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { manyList, moveNow, waitingNow } from '$lib/server/dupes-many';

/**
 * Duplicates, many at once (doc/DUPLICATE-BOOKS.md): the rows that can be settled
 * together, what waits for its UNDO, and how the last batch's move is going.
 */
export const load: PageServerLoad = ({ cookies }) => {
	const reveal = isRevealed(cookies);
	return { ...manyList(reveal), waiting: waitingNow(reveal), move: moveNow(reveal) };
};
