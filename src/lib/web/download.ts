import { saveDoorHere, saveThroughApp } from '$lib/components/library-file/out';

/**
 * Saving a file the tab's own server makes (doc/WEB-EDITION.md, "Saving a
 * file"): SAVE A REPORT, a highlight's copy, anything behind an
 * `<a href="/api/…" download>`.
 *
 * In the web edition the server is the service worker's, and a `download`
 * link does not reliably reach it: Chromium fetches the address from the
 * network, where the host answers with the app's page (saved as
 * `report.html`), and Firefox saves nothing. `fetch()` always goes through
 * the service worker, so the click is taken over: the file is fetched,
 * then saved from a blob under the name the server gave it.
 *
 * Inside the phone app the same click is taken, on THIS PHONE's page and on a
 * paired computer's: the WebView saves no download, so the blob goes to the
 * app, which asks Android where it goes (doc/ANDROID.md, "Saving a file").
 * When the fetch fails there, the page stays and says so (the layout's band):
 * the WebView would open the raw answer, or a blank screen, and save nothing.
 */

/** The name a `Content-Disposition` gives, or `fallback` when it gives none. */
export function filenameFrom(disposition: string | null, fallback: string): string {
	if (disposition) {
		// RFC 6266: filename* (percent-encoded UTF-8) wins over filename.
		const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
		if (star) {
			try {
				return decodeURIComponent(star[1].trim());
			} catch {
				// A malformed encoding: the plain filename, if there is one.
			}
		}
		const plain = /filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/.exec(disposition);
		const name = plain?.[1] ?? plain?.[2];
		if (name) return name;
	}
	return fallback;
}

/**
 * The same-origin `download` link a plain click landed on, or null when the
 * browser should be left to it (another site, a modified or middle click, a
 * click a handler already took).
 */
export function downloadLink(e: MouseEvent, origin: string): HTMLAnchorElement | null {
	if (e.defaultPrevented || e.button !== 0) return null;
	if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
	const a = (e.target as Element | null)?.closest?.('a[download]');
	if (!(a instanceof HTMLAnchorElement) || !a.href) return null;
	// A blob: link has the page's origin too, and is this module's own save.
	const url = new URL(a.href);
	return /^https?:$/.test(url.protocol) && url.origin === origin ? a : null;
}

/**
 * Whether the layout takes `download` links: in the web edition, whose server
 * only fetch() reaches, and wherever the phone app's door is, a paired
 * computer's page included. A computer's page in a browser leaves them to it.
 */
export const takesDownloadLinks = (): boolean => __WEB_EDITION__ || saveDoorHere() !== null;

/**
 * The click handler the layout puts on the document, where `takesDownloadLinks`
 * says. `unsaved` is how the page hears of a file the phone app's door never
 * got (`save()`): this module draws nothing, and the layout's band says it.
 */
export function saveThroughServer(e: MouseEvent, unsaved?: () => void): void {
	const a = downloadLink(e, location.origin);
	if (!a) return;
	e.preventDefault();
	void save(a, unsaved);
}

/**
 * The file behind a taken link, fetched and saved. When the fetch fails or is
 * answered with an error: in a tab the address is opened as a page, which the
 * service worker sends on to the server, so its answer is at least seen;
 * inside the phone app the page stays, since the WebView would leave it for a
 * bare answer and save nothing. There the failure is logged with its address
 * and `unsaved` is called, so the reader who pressed is told nothing was
 * saved instead of seeing nothing happen.
 */
async function save(a: HTMLAnchorElement, unsaved?: () => void): Promise<void> {
	const href = a.href;
	const fallback = a.download || new URL(href).pathname.split('/').pop() || 'download';
	let res: Response;
	try {
		res = await fetch(href, { credentials: 'same-origin' });
		if (!res.ok) throw new Error(String(res.status));
	} catch (e) {
		if (saveDoorHere() !== null) {
			console.warn(`the file at ${href} could not be fetched to save: ${String(e)}`);
			unsaved?.();
			return;
		}
		location.assign(href);
		return;
	}
	saveBlob(await res.blob(), filenameFrom(res.headers.get('content-disposition'), fallback));
}

/**
 * Hands bytes the page holds to the browser's own downloads, under this name.
 * What becomes of them there is never told to the page: a full disk, or a
 * person who pressed Cancel in the browser's own dialog.
 *
 * Inside the phone app they go through the app's door instead, where an anchor
 * would do nothing at all. Its callers are still told nothing; what went wrong
 * there is logged, never followed by the anchor.
 */
export function saveBlob(blob: Blob, name: string): void {
	const app = saveDoorHere();
	if (app) {
		void saveThroughApp(app, blob, name).then((end) => {
			if (end.end === 'saved' || end.end === 'closed') return;
			console.warn(`the app did not save ${name}: ${end.end}`);
		});
		return;
	}
	const url = URL.createObjectURL(blob);
	const out = document.createElement('a');
	out.href = url;
	out.download = name;
	out.style.display = 'none';
	document.body.append(out);
	out.click();
	out.remove();
	// The save has started from the blob by now; a minute is ample for it.
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
