import { deserialize } from '$app/forms';
import { refreshUnlessLeaving } from '$lib/refresh';

/**
 * INSTALL from a library file's pages: what EXTENSIONS' own INSTALL posts, one
 * package after another (doc/IMPORT-BACKUP.md, "Installing a missing source").
 */
export class Installing {
	busy = $state(false);
	failed = $state(0);
	/** The package being installed now. */
	now = $state('');

	async install(pkgs: string[]): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.failed = 0;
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
				if (deserialize(await res.text()).type !== 'success') this.failed++;
			} catch {
				this.failed++;
			}
		}
		this.now = '';
		this.busy = false;
		await refreshUnlessLeaving();
	}
}
