import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { whereIs } from '$lib/server/opds/add';

/**
 * Where a typed address is, as ADD A SERVER's field says it (doc/OPDS.md,
 * "Adding a server"): on the reader's own network, by the fetcher's own rules
 * (src/lib/fetcher/reach.ts), which only the server side can read, since they
 * need the list of public addresses. Asks no one.
 */
export const GET: RequestHandler = ({ url }) =>
	json(whereIs(url.searchParams.get('address') ?? ''));
