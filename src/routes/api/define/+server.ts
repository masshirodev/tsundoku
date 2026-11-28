import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { packById } from '$lib/server/languages';

/**
 * A tapped word's dictionary entries (doc/LANGUAGES.md): the pack answers, the
 * panel draws.
 *
 * `?pack=` names the pack and defaults to `ja`, so an older reader keeps the
 * Japanese answer it has always had; a pack this workstation does not have
 * answers as the default does. Japanese takes `?lemma=&surface=&reading=` as
 * its tokenizer gives them, up to three entries, common ones first; English
 * takes `?surface=&after=`, where `after` is the text following the tap, and
 * looks up to two words into it so "give up" wins over "give".
 * `available: false` when that pack's dictionary has not been built.
 */
export const GET: RequestHandler = ({ url }) => {
	const pack = packById(url.searchParams.get('pack'));
	const entries = pack.define(url.searchParams);
	const available = pack.available();
	if (entries === null) return json({ entries: [], available });
	return json({ entries, available }, { headers: { 'cache-control': 'private, max-age=86400' } });
};
