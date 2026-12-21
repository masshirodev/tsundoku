import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import {
	chooseCloud,
	cloudBridge,
	cloudRecord,
	removeCloud,
	serviceOfSeries,
	setCloudWay,
	takeOutGone,
	type CloudBridge,
	type CloudWay,
	type PickedSummary
} from '$lib/server/import/cloud';
import { isService, offered, cloudConfig, rootOf, SERVICES } from '$lib/web/cloud/services';
import type { CloudAnswer, CloudEntry } from '$lib/web/cloud/view';

/**
 * The web edition's cloud storage (doc/WEB-CLOUD.md), for the screens: each
 * service as the library keeps it, whether this visit can read it with no
 * window, and a copy under way. `?entry=<id>` also says whether that
 * chapter's file is a service's, and whether it is kept here, which is what
 * the ▶'s download and SIGN IN AGAIN need (never guessed on the page).
 */
async function answer(bridge: CloudBridge | null, reveal: boolean): Promise<CloudAnswer[]> {
	const db = getDb();
	const config = cloudConfig();
	const out: CloudAnswer[] = [];
	for (const service of SERVICES) {
		const r = cloudRecord(db, service, reveal);
		const kept = r && bridge ? await bridge.keptIds(service) : [];
		out.push({
			service,
			offered: offered(service, config),
			present: !!r,
			account: r?.account ?? '',
			way: r?.way ?? null,
			picked: r?.picked ?? { files: 0, folders: [] },
			addedAt: r?.addedAt ?? null,
			readAt: r?.readAt ?? null,
			series: r?.series ?? 0,
			files: r?.files ?? 0,
			bytes: r?.bytes ?? 0,
			notRead: r?.notRead ?? [],
			gone: r?.gone ?? [],
			missing: r?.missing ?? [],
			signIn: r && bridge ? await bridge.signIn(service) : 'none',
			kept: kept.length,
			copy: (r && bridge ? bridge.copy(service) : null) as CloudAnswer['copy']
		});
	}
	return out;
}

async function entryOf(bridge: CloudBridge | null, entry: number): Promise<CloudEntry> {
	if (!bridge) return null;
	const row = getDb()
		.prepare(
			`SELECT s.path, e.file FROM entries e JOIN series s ON s.id = e.series_id WHERE e.id = ?`
		)
		.get(entry) as { path: string; file: string } | undefined;
	if (!row) return null;
	const service = serviceOfSeries(row.path);
	if (!service) return null;
	const rel = `${row.path}/${row.file}`.slice(rootOf(service).length + 1);
	const file = await bridge.fileAt(service, rel);
	return {
		service,
		id: file?.id ?? null,
		size: file?.size ?? 0,
		kept: file?.kept ?? false,
		signIn: await bridge.signIn(service)
	};
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	const bridge = cloudBridge();
	const entry = url.searchParams.get('entry');
	return json({
		services: await answer(bridge, isRevealed(cookies)),
		entry: entry === null ? null : await entryOf(bridge, Number(entry))
	});
};

/**
 * `{ op: 'choose', service, account, way, picked }`: the library reads the
 * service as picked (a first sign-in, ADD MORE, CHOOSE). `{ op: 'way' }`:
 * CHANGE. `{ op: 'remove', takeOut }`: REMOVE. `{ op: 'gone-out' }`: TAKE
 * THE N OUT. The scan is the library's `?/scan` with `cloud`.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const bridge = cloudBridge();
	if (!bridge) error(404, 'the cloud is the web edition’s');
	const body = (await request.json().catch(() => null)) as {
		op?: string;
		service?: string;
		account?: string;
		way?: CloudWay;
		picked?: PickedSummary;
		takeOut?: boolean;
	} | null;
	const service = body?.service;
	if (!isService(service)) error(400, 'no such service');
	const way = body?.way === 'copy' ? 'copy' : 'cloud';
	const db = getDb();
	const now = Date.now();
	if (body?.op === 'choose') {
		const picked = {
			files: Number(body.picked?.files ?? 0) || 0,
			folders: (body.picked?.folders ?? []).map(String).slice(0, 500)
		};
		chooseCloud(db, { service, account: String(body.account ?? ''), way, picked }, now);
	} else if (body?.op === 'way') setCloudWay(db, service, way);
	else if (body?.op === 'remove') {
		const out = removeCloud(db, service, { takeOut: body.takeOut === true }, now);
		return json({
			services: await answer(bridge, isRevealed(cookies)),
			entry: null,
			takenOut: out.length
		});
	} else if (body?.op === 'gone-out') takeOutGone(db, service, isRevealed(cookies), now);
	else error(400, 'choose, way, remove or gone-out');
	return json({ services: await answer(bridge, isRevealed(cookies)), entry: null });
};
