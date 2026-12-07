/**
 * LOCAL saying what it holds (doc/ANDROID.md, "This phone's own library"):
 * the web edition inside the phone app is LOCAL, THIS PHONE in SERVERS, and
 * its row there and its options read `14 SERIES · 3.4 GB`. The app cannot
 * count a library that lives in the page's own storage, so the page tells
 * it, through the bridge's `holds`, whenever the count it shows changes.
 * The app keeps it only from LOCAL's own origin (PairingBridge's HOLDS).
 */
import { hasBridge, send } from '$lib/app/bridge';

/** What the origin's storage holds, in bytes; -1 where the browser cannot say. */
async function usage(): Promise<number> {
	try {
		const estimate = await navigator.storage?.estimate?.();
		return typeof estimate?.usage === 'number' ? estimate.usage : -1;
	} catch {
		return -1;
	}
}

/** Tell the app LOCAL's series and bytes, when this page is the web edition inside it. */
export async function tellHolds(series: number, web = __WEB_EDITION__): Promise<void> {
	if (!web || !hasBridge() || !Number.isFinite(series)) return;
	const bytes = await usage();
	send('holds', location.origin, String(Math.max(0, Math.round(series))), String(bytes));
}
