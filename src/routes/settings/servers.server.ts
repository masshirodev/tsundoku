import { fail } from '@sveltejs/kit';
import type { Action } from './$types';
import { recheck } from '$lib/server/opds/add';
import { removeServer } from '$lib/server/opds/remove';

/**
 * SETTINGS › 05 — LIBRARY › SERVERS' presses (doc/OPDS.md, "SETTINGS"):
 * CHANGE SIGN-IN and CHANGE ADDRESS are checked with the server first, and
 * nothing it refuses is kept; REMOVE keeps its series unless asked to take
 * them out too.
 */
const id = (form: FormData) => Number(form.get('server'));

export const serverActions: Record<'opdsSignIn' | 'opdsAddress' | 'opdsRemove', Action> = {
	opdsSignIn: async ({ request }) => {
		const form = await request.formData();
		const r = await recheck(id(form), {
			way: String(form.get('way') ?? 'basic'),
			user: String(form.get('user') ?? ''),
			secret: String(form.get('secret') ?? '')
		});
		if (!r.ok) return fail(400, { opds: { server: id(form), result: r.result } });
		return { opdsSaved: id(form) };
	},
	opdsAddress: async ({ request }) => {
		const form = await request.formData();
		const r = await recheck(id(form), { address: String(form.get('address') ?? '') });
		if (!r.ok) return fail(400, { opds: { server: id(form), result: r.result } });
		return { opdsSaved: id(form) };
	},
	opdsRemove: async ({ request }) => {
		const form = await request.formData();
		const out = removeServer(id(form), form.get('takeOut') === '1');
		return { opdsRemoved: id(form), takenOut: out };
	}
};
