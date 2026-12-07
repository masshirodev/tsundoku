import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { keepPlan } from '$lib/server/keep';

/**
 * What the phone app copies to keep a series' chapters on the phone
 * (src/lib/server/keep.ts; doc/OFFLINE.md, "Kept on the phone"), and what
 * the series screen reads each item's size from before anything is pressed.
 * A hidden series is a 404 whatever the reveal: it is never kept.
 * `private, no-store`: a plan names a series' files, and goes stale with them.
 */
export const GET: RequestHandler = async ({ params }) => {
	const plan = await keepPlan(Number(params.id));
	if (!plan) error(404, 'not found');
	return json(plan, { headers: { 'cache-control': 'private, no-store' } });
};
