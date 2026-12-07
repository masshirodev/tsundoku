/**
 * The web edition's cloud storage as every screen sees it at once (GET
 * STARTED's rows, the sidebar, SETTINGS, the ▶'s download, the bands): one
 * answer of `/api/cloud`, asked again after anything changes it, and what a
 * sign-in under way is doing (src/lib/components/web/CloudLayer.svelte).
 */
import { cloudNow } from './page';
import type { CloudService } from './services';
import type { CloudAnswer } from './view';

/** A band a sign-in left (n2, n7): refused, the popup blocked, or failed. */
export type SignInBand = {
	service: CloudService;
	kind: 'refused' | 'popup' | 'failed' | 'quiet';
	message?: string;
};

export const cloud = $state<{
	now: CloudAnswer[];
	/** The sign-in sheet open for a service (SignIn-Tablet, SignIn-Phone). */
	asking: CloudService | null;
	/** A sign-in whose window is open: the tab behind shows the waiting band (Wait-Tablet). */
	signing: CloudService | null;
	/** A sign-in that was cancelled: the row says so until the next press (n2). */
	cancelled: CloudService | null;
	band: SignInBand | null;
	/** A RESCAN started then: the answer is asked again until a service is read after it. */
	scanSince: number | null;
}>({ now: [], asking: null, signing: null, cancelled: null, band: null, scanSince: null });

/** Asks again; the screens redraw from the new answer. */
export async function refreshCloud(): Promise<CloudAnswer[]> {
	const a = await cloudNow();
	if (a) cloud.now = a.services;
	const since = cloud.scanSince;
	// Ended, or never will (a scan that failed records nothing): asked no more after ten minutes.
	if (
		since !== null &&
		(Date.now() - since > 600_000 || cloud.now.some((x) => x.present && (x.readAt ?? 0) >= since))
	)
		cloud.scanSince = null;
	return cloud.now;
}

/** A RESCAN under way: the rows say READ JUST NOW, or what it found, once it ends. */
export function scanStarted(): void {
	cloud.scanSince = Date.now();
}

/** One service's answer, or null before the first. */
export const serviceNow = (s: CloudService): CloudAnswer | null =>
	cloud.now.find((a) => a.service === s) ?? null;

/** Whether an answer changes by itself: a scan or a copy under way. */
export const settling = (all: CloudAnswer[]): boolean =>
	cloud.scanSince !== null ||
	all.some((a) => (a.present && a.readAt === null) || (!!a.copy && !a.copy.finished));
