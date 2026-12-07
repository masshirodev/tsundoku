import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { isService } from '$lib/web/cloud/services';

/**
 * A cloud service's own screen in the web edition (doc/WEB-CLOUD.md): Google
 * Drive's picking (Drive-Pick, Drive-Back), Dropbox's and OneDrive's browsing
 * (Browse-Dropbox, Browse-OneDrive), and how to keep what was chosen. The
 * self-hosted app has no cloud of the reader's: it reads its own folders.
 */
export const load: PageLoad = ({ params }) => {
	if (!__WEB_EDITION__ || !isService(params.service)) error(404, 'no such service');
	return { service: params.service };
};
