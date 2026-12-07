import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { edition } from '$lib/server/edition';
import { addHeld, check, whereIs } from '$lib/server/opds/add';
import { bringBack } from '$lib/server/opds/remove';

/**
 * ADD A SERVER (doc/OPDS.md, "Adding a server"): the address, the
 * fetcher's ALLOW where it must ask (the page asks it, from the press), the
 * three steps, a sign-in only when the server asks, FOUND, and ADD THE
 * SERVER. Every edition has it: the self-hosted app and the phone's LOCAL
 * reach the server themselves, so their step 01 is not drawn.
 */
export const load: PageServerLoad = ({ url }) => {
	const address = url.searchParams.get('address') ?? '';
	return {
		edition: edition(),
		address,
		where: address ? whereIs(address) : null,
		// Where the reader came from: GET STARTED, SETTINGS or BROWSE, for ← and the words under the title.
		from: (['start', 'settings'] as const).find((f) => f === url.searchParams.get('from')) ?? null
	};
};

const field = (form: FormData, name: string) => String(form.get(name) ?? '');

export const actions: Actions = {
	/** CHECK, ALLOW AND CHECK (after the page's ALLOW), and SIGN IN AND CHECK. */
	check: async ({ request }) => {
		const form = await request.formData();
		const r = await check({
			address: field(form, 'address'),
			way: field(form, 'way'),
			user: field(form, 'user'),
			secret: field(form, 'secret')
		});
		if ('refused' in r) return fail(400, { refused: r.refused, address: field(form, 'address') });
		return {
			checked: r,
			allowed: form.get('allowed') === '1',
			way: field(form, 'way'),
			user: field(form, 'user')
		};
	},
	/** ADD THE SERVER: what CHECK found, by its ticket, under the name given. */
	add: async ({ request }) => {
		const form = await request.formData();
		const s = addHeld(field(form, 'ticket'), field(form, 'name'));
		if (!s) return fail(410, { stale: true, address: field(form, 'address') });
		// Series a take-out remembered come back as they were, in the background.
		void bringBack(s);
		const from = field(form, 'from');
		redirect(303, from === 'start' ? '/start' : `/browse/server/${s.id}?added=1`);
	}
};
