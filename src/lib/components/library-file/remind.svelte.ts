import { invalidate, invalidateAll } from '$app/navigation';
import { navigating, page } from '$app/state';
import type { Act } from '$lib/server/library-file/remind';

/** What the layout's reminder is loaded under. */
export const REMINDER = 'tsundoku:reminder';

/**
 * Reads the reminder again after something changed it: ✕, STOP, a file saved. Not
 * while a screen is on its way, which a refresh would cancel (src/lib/refresh.ts);
 * then it is read once that has landed, since no screen brings the layout's own
 * data with it.
 */
let owed = false;
export async function readReminder(): Promise<void> {
	owed = !!navigating.to;
	// SETTINGS says when the last file was and whether the reminder is stopped.
	if (!owed) await (page.route.id === '/settings' ? invalidateAll() : invalidate(REMINDER));
}
/** The layout's, after every navigation. */
export function readOwedReminder(): void {
	if (owed) void readReminder();
}

/** True once the library has taken it. */
export async function answerReminder(act: Act): Promise<boolean> {
	try {
		const r = await fetch('/api/library-file/reminder', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ act })
		});
		if (!r.ok) return false;
	} catch {
		return false;
	}
	await readReminder();
	return true;
}
