import { appInstall, appModalPhase, appView, offered, parseAppUpdate } from './update';
import type { AppUpdate } from './update';
import { call, hasBridge, onPush, send } from './bridge';

/**
 * The app's update in this page (doc/UPDATES.md, "The Android apps"): a
 * module's state, so SETTINGS, the modal and the library's band read the same
 * one. A browser has no bridge, an older app has no `appUpdate`, and
 * in both `state` stays null and nothing is drawn.
 */
class AppUpdater {
	state = $state<AppUpdate | null>(null);
	/** UPDATE was pressed here, so the modal follows it, a failure included. */
	pressed = $state(false);
	/** HIDE: the download goes on, the modal is put away, the band counts. */
	hidden = $state(false);

	offer = $derived(this.state && offered(this.state, this.pressed) ? appView(this.state) : null);
	phase = $derived(this.state ? appModalPhase(this.state) : 'offer');
	install = $derived(this.state ? appInstall(this.state) : null);

	/**
	 * Read the state and hear every change; returns the undo. The read is
	 * answered later on the message transport, so a change heard first wins
	 * over it (the read was asked before that change), and nothing lands
	 * after the undo: a page that has gone draws nothing.
	 */
	connect(): () => void {
		if (!hasBridge()) return () => {};
		let live = true;
		let heard = false;
		const off = onPush('update', ({ state }) => {
			if (!live) return;
			const s = state as AppUpdate;
			if (typeof s?.running !== 'string' || typeof s.phase !== 'string') return;
			heard = true;
			// Android's own prompt was cancelled: back to an offer, with nothing to
			// follow. A download reaches `ready` too, on its way to installing.
			const was = this.state?.phase;
			if (s.phase === 'ready' && (was === 'installing' || was === 'permission'))
				this.pressed = false;
			this.state = s;
		});
		// "" (no updater, or the guard refused this page) and no answer are
		// both no updater.
		void call('appUpdate').then((json) => {
			if (live && !heard) this.state = parseAppUpdate(json ?? '');
		});
		return () => {
			live = false;
			off();
		};
	}

	check() {
		send('appCheck');
	}

	/** UPDATE, and TRY AGAIN: the app downloads what's offered, or installs what it has. */
	start() {
		this.pressed = true;
		this.hidden = false;
		send('appDownload');
	}

	/** LATER, after a failure. */
	reset() {
		this.pressed = false;
		this.hidden = false;
	}
}

export const appUpdater = new AppUpdater();
