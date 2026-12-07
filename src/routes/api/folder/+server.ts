import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { folderBridge } from '$lib/server/import/folder';
import { isUnder } from '$lib/server/paths';
import { isRevealed } from '$lib/server/prefs';
import {
	choosePicked,
	pickedRecord,
	removePicked,
	type PickedWay
} from '$lib/server/import/picked';
import { MOUNT_ROOT, folderView, type FolderAnswer } from '$lib/web/folder-view';

/**
 * The web edition's folder of the reader's own (doc/WEB-FOLDER.md), for the
 * screens: what the library keeps of it, whether this visit can read it,
 * and a copy under way. `?entry=<id>` also says whether that chapter's
 * file is in the folder, which is what the first ▶'s ask needs to know
 * (never guessed on the page). On the self-hosted app the folder is never
 * there, and the answer says so.
 */
function answer(entry: number | null, reveal: boolean): FolderAnswer {
	const db = getDb();
	// Counted and named as the viewer may see them: hidden means hidden.
	const record = pickedRecord(db, reveal);
	const bridge = folderBridge();
	let inFolder = false;
	if (record && entry !== null) {
		const row = db
			.prepare(`SELECT s.path FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`)
			.get(entry) as { path: string } | undefined;
		inFolder = !!row && row.path !== '' && isUnder(row.path, record.root);
	}
	return folderView({
		record,
		state: bridge?.state() ?? null,
		copy: (bridge as { copy?: () => unknown } | null)?.copy?.() ?? null,
		inFolder
	});
}

export const GET: RequestHandler = ({ url, cookies }) => {
	const entry = url.searchParams.get('entry');
	return json(answer(entry === null ? null : Number(entry), isRevealed(cookies)));
};

/**
 * `{ op: 'choose', name, way }`: the library reads this folder from now on
 * (OPEN A FOLDER, CHOOSE IT AGAIN, CHANGE). `{ op: 'remove', takeOut }`:
 * REMOVE, keeping its series or taking them out. The scan is `/api/scan`'s.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	if (!folderBridge()) error(404, 'the folder is the web edition’s');
	const body = (await request.json().catch(() => null)) as {
		op?: string;
		name?: string;
		way?: PickedWay;
		takeOut?: boolean;
	} | null;
	const db = getDb();
	if (body?.op === 'choose' && body.name && !body.name.includes('/') && body.way) {
		if (!['kept', 'pick', 'copy', 'files'].includes(body.way)) error(400, 'no such way');
		choosePicked(
			db,
			{ name: body.name, root: `${MOUNT_ROOT}/${body.name}`, way: body.way },
			Date.now()
		);
		return json(answer(null, isRevealed(cookies)));
	}
	if (body?.op === 'remove') {
		const out = removePicked(db, { takeOut: body.takeOut === true }, Date.now());
		return json({ ...answer(null, isRevealed(cookies)), takenOut: out.length });
	}
	error(400, 'choose or remove');
};
