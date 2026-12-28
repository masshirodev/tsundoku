import { deserialize } from '$app/forms';
import { m } from '$lib/paraglide/messages';
import { refreshUnlessLeaving } from '$lib/refresh';
import { editionHere } from '$lib/web/room';
import { takenOver } from '$lib/web/takeover';
import { notDone } from '$lib/web/words';

/**
 * INSTALL from a library file's pages: what EXTENSIONS' own INSTALL posts, one
 * package after another (doc/IMPORT-BACKUP.md, "Installing a missing source").
 */
export class Installing {
	busy = $state(false);
	/** Packages the library refused, or that got no answer at all. */
	failed = $state(0);
	/**
	 * Packages lost with the tab that ran the server (takeover.ts): the install
	 * may have run, so they are not counted as failed. The rows read again at the
	 * end show the ones that did.
	 */
	unsure = $state(0);
	/** The package being installed now. */
	now = $state('');

	/** What the drawers say after a run: empty when every package installed. */
	get said(): string {
		return [
			this.failed > 0 && m.open_install_failed(),
			this.unsure > 0 && notDone(editionHere(), 'change')
		]
			.filter(Boolean)
			.join(' · ');
	}

	async install(pkgs: string[]): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.failed = 0;
		this.unsure = 0;
		for (const pkg of pkgs) {
			this.now = pkg;
			const body = new FormData();
			body.set('pkg', pkg);
			try {
				const res = await fetch('/browse/extensions?/install', {
					method: 'POST',
					headers: { 'x-sveltekit-action': 'true' },
					body
				});
				const result = deserialize(await res.text());
				// The loss first: it is a `failure` too, and not a refusal.
				if (result.type === 'failure' && takenOver(result.data)) this.unsure++;
				else if (result.type !== 'success') this.failed++;
			} catch {
				this.failed++;
			}
		}
		this.now = '';
		this.busy = false;
		await refreshUnlessLeaving();
	}
}
