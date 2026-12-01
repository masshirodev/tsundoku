/**
 * The web edition's folder as every screen sees it at once (the sidebar's
 * row, the first ▶'s ask, SETTINGS, the scan's end): one answer of
 * `/api/folder`, asked again after anything changes it, and while the folder
 * is being read or copied (src/lib/components/web/FolderLayer.svelte).
 */
import { folderNow } from './folder';
import type { FolderAnswer } from './folder-view';

export const folder = $state<{
	now: FolderAnswer | null;
	/** A copy whose end makes it the folder: what it is called, and how it came (COPY IN, a phone's files). */
	copyThen: { name: string; way: 'copy' | 'files' } | null;
}>({ now: null, copyThen: null });

/** Asks again; the screens redraw from the new answer. */
export async function refreshFolder(): Promise<FolderAnswer | null> {
	const a = await folderNow();
	if (a) folder.now = a;
	return a;
}

/** Whether the answer is one that changes by itself: read or copied as it stands. */
export const settling = (f: FolderAnswer | null): boolean =>
	!!f && ((f.present && f.why === 'reading') || (!!f.copy && !f.copy.finished));
