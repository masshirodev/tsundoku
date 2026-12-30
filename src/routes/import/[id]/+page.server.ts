import { error, fail, redirect } from '@sveltejs/kit';
import { version } from '$app/environment';
import type { Actions, PageServerLoad } from './$types';
import { isRevealed } from '$lib/server/prefs';
import {
	importRow,
	previewImport,
	startBackupImport,
	type ImportRow
} from '$lib/server/import/backup';
import { backupEntry, importUnits, sourcesLacking, visibleRow } from '$lib/server/import/log';
import { getDb } from '$lib/server/db';
import { libraryRoot } from '$lib/server/import';
import { join } from '$lib/server/fspath';
import { edition } from '$lib/server/edition';
import { TV_REFUSAL } from '$lib/server/import/tv';
import { openAgain, startOpen, undoOpen, unlock } from '$lib/server/library-file/open';
import { filePreview, fileProgress, fileResult, undoSheet } from '$lib/server/library-file/opened';
import { tvAsks } from '$lib/server/library-file/view';

/**
 * One chosen file: its preview while nothing is written
 * (Import-Preview), its progress while it runs or waits (Import-Progress,
 * Import-File-States E), its result once it has (Import-Result). The page
 * follows the row's state; a refused file shows why.
 *
 * A library file has views of its own (doc/LIBRARY-FILE.md), and **its row is
 * never handed to the page**: it counts hidden series.
 */
export const load: PageServerLoad = async ({ params, cookies, request }) => {
	// The TV never imports: refused before anything is read, its
	// preview, its IMPORT and its result alike.
	if (tvAsks(request)) return { view: 'tv' as const, reason: TV_REFUSAL };
	const id = Number(params.id);
	const row = Number.isInteger(id) ? importRow(id) : null;
	if (!row) error(404, 'no such import');
	const reveal = isRevealed(cookies);
	if (row.app === 'tsundoku') return libraryFile(row, reveal);
	if (row.state === 'read' || row.state === 'refused') {
		const p = await previewImport(id, reveal);
		if (!p) error(404, 'no such import');
		return p.ok
			? { view: 'preview' as const, row, preview: p.preview, running: otherJob(id) }
			: { view: 'refused' as const, row, reason: p.reason };
	}
	if (row.state === 'running' || row.state === 'waiting')
		return { view: 'progress' as const, row, running: otherJob(id), edition: edition() };
	return {
		view: 'result' as const,
		// Its sources as this viewer may see them: the stored row names a
		// source only a hidden series needs (log.ts, `visibleRow`).
		row: visibleRow(row, reveal),
		entry: backupEntry(row, reveal),
		lacking: sourcesLacking(id, reveal),
		// What came in, by unit (CHAPTER, EPISODE…), of the series this viewer
		// may see: 03 says which no files came in of.
		units: importUnits(id, reveal),
		// The one Mihon folder tsundoku reads downloads from (doc/IMPORT-MIHON.md):
		// a folder of the computer's, so nothing to copy into where a browser or
		// the phone is all there is. It reads Mihon's layout alone: another app's
		// result says its entries came in listed, to read online.
		downloads:
			edition() === 'self' && row.app === 'mihon'
				? join(libraryRoot(), 'devices', 'tsundoku', 'Mihon', 'downloads')
				: null
	};
};

async function libraryFile(row: ImportRow, reveal: boolean) {
	const on = edition();
	const name = { name: row.fileName, bytes: row.fileBytes };
	if (row.state === 'read') {
		const open = await unlock(row.id, null);
		if (open.ok)
			return {
				view: 'file-preview' as const,
				on,
				preview: filePreview(row, open.holds, reveal),
				running: otherJob(row.id)
			};
		if (open.why !== 'gone') return { view: 'file-locked' as const, on, file: name };
		// Refused as it was read again, or no longer there.
		row = importRow(row.id) ?? row;
	}
	if (row.state === 'refused' || row.state === 'read')
		return {
			view: 'file-refused' as const,
			on,
			file: name,
			refusal: row.outcome.file?.refusal ?? null,
			version
		};
	if (row.state === 'running' || row.state === 'waiting')
		return {
			view: 'file-progress' as const,
			on,
			progress: fileProgress(row, reveal),
			running: otherJob(row.id)
		};
	return {
		view: 'file-result' as const,
		on,
		result: fileResult(row, reveal),
		undo: undoSheet(row.id, reveal)
	};
}

/**
 * A scan or another import running ahead of this one: its label and how far it
 * is. A library file's job counts in `scan_jobs` what shows and no more.
 */
function otherJob(id: number): { label: string; progress: number } | null {
	const j = getDb()
		.prepare(
			`SELECT j.source_label, j.bytes_done, j.bytes_total, i.series_done, i.series_total
			FROM scan_jobs j LEFT JOIN imports i ON i.job_id = j.id
			WHERE j.finished_at IS NULL AND (i.id IS NULL OR i.id != ?) ORDER BY j.id DESC LIMIT 1`
		)
		.get(id) as
		| {
				source_label: string;
				bytes_done: number;
				bytes_total: number;
				series_done: number | null;
				series_total: number | null;
		  }
		| undefined;
	if (!j) return null;
	const progress =
		j.series_total !== null
			? j.series_total > 0
				? (j.series_done ?? 0) / j.series_total
				: 0
			: j.bytes_total > 0
				? j.bytes_done / j.bytes_total
				: 0;
	return { label: j.source_label, progress };
}

/** Longer than anybody types: the SAVE route's own bound. */
const PASSWORD_MOST = 1_000;

// Covers and links follow, as after START SCAN: never in a spec.
const covers = () => process.env.TSUNDOKU_IMPORT_COVERS !== '0';

export const actions: Actions = {
	/** IMPORT: with the categories left out. Runs on the server; the page follows it. */
	import: async ({ params, request }) => {
		if (tvAsks(request)) return fail(403, { message: TV_REFUSAL });
		const form = await request.formData();
		const leaveOut = form.getAll('leaveOut').map(String);
		const r = await startBackupImport(Number(params.id), { leaveOut, covers: covers() });
		if (!r.started) return fail(409, { message: r.reason });
		return { started: true };
	},
	/** A locked file's password, in the body alone. Nothing of it is kept in the row. */
	unlock: async ({ params, request }) => {
		if (tvAsks(request)) return fail(403, { message: TV_REFUSAL });
		const password = (await request.formData()).get('password');
		if (typeof password !== 'string' || password === '' || password.length > PASSWORD_MOST)
			return fail(400, { wrong: true });
		const row = importRow(Number(params.id));
		if (row?.app !== 'tsundoku' || row.state !== 'read') return fail(409, { gone: true });
		const open = await unlock(row.id, password);
		return open.ok || open.why === 'gone' ? { unlocked: true } : fail(400, { wrong: true });
	},
	/** OPEN n SERIES: queued, and followed by the row. */
	open: async ({ params, request, cookies }) => {
		if (tvAsks(request)) return fail(403, { message: TV_REFUSAL });
		const form = await request.formData();
		const r = await startOpen(Number(params.id), {
			pictures: form.get('pictures') !== 'no',
			how: {
				replace: form.get('mode') === 'replace',
				// As the preview was: what it didn't show is never changed without a word.
				reveal: isRevealed(cookies),
				takeRatings: form.get('ratings') === 'yes',
				takeSettings: form.get('settings') === 'yes'
			},
			covers: covers()
		});
		return r.started ? { started: true } : fail(409, { not: r.why });
	},
	/** UNDO THIS OPEN, asked about already: the log posts here too. */
	undo: async ({ params, request }) => {
		if (tvAsks(request)) return fail(403, { message: TV_REFUSAL });
		const r = await undoOpen(Number(params.id));
		return r.undone ? { undone: true } : fail(409, { notUndone: r.why });
	},
	/** OPEN IT AGAIN, after one that stopped: the same file, its preview first. */
	again: async ({ params, request }) => {
		if (tvAsks(request)) return fail(403, { message: TV_REFUSAL });
		const next = openAgain(Number(params.id));
		if (next === null) return fail(409, { gone: true });
		redirect(303, `/import/${next}`);
	}
};
