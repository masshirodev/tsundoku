import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { undoSheet } from '$lib/server/library-file/opened';
import { tvAsks } from '$lib/server/library-file/view';
import { isRevealed } from '$lib/server/prefs';

/** What UNDO THIS OPEN would take, for the sheet the log's entry opens: counted as the viewer sees it. */
export const GET: RequestHandler = ({ params, cookies, request }) => {
	if (tvAsks(request)) error(403, 'the TV never opens a file');
	const id = Number(params.id);
	const sheet = Number.isInteger(id) ? undoSheet(id, isRevealed(cookies)) : null;
	if (!sheet) error(404, 'nothing to undo');
	return json(sheet);
};
