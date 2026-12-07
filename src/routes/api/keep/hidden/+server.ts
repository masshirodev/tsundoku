import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { idsOf } from '$lib/server/device-cache';
import { hiddenKept } from '$lib/server/keep';

/**
 * Which of the series a phone keeps are hidden now (src/lib/server/keep.ts,
 * `hiddenKept`): the app removes them before it draws anything of them. A
 * POST because the list can be long; it changes nothing here.
 */
export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json().catch(() => null)) as { series?: unknown } | null;
	return json({ series: hiddenKept(idsOf(body?.series)) });
};
