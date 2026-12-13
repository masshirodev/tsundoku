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

/** The click handler the layout puts on the document, in the web edition only. */
export function saveThroughServer(e: MouseEvent): void {
	const a = downloadLink(e, location.origin);
	if (!a) return;
	e.preventDefault();
	void save(a);
}

async function save(a: HTMLAnchorElement): Promise<void> {
	const href = a.href;
	const fallback = a.download || new URL(href).pathname.split('/').pop() || 'download';
	let res: Response;
	try {
		res = await fetch(href, { credentials: 'same-origin' });
		if (!res.ok) throw new Error(String(res.status));
	} catch {
		// Opened as a page instead: the service worker sends an /api/ address
		// navigated to on to the server, so its answer is at least seen.
		location.assign(href);
		return;
	}
	saveBlob(await res.blob(), filenameFrom(res.headers.get('content-disposition'), fallback));
}

/**
 * Hands bytes the page holds to the browser's own downloads, under this name.
 * What becomes of them there is never told to the page: a full disk, or a
 * person who pressed Cancel in the browser's own dialog.
 */
export function saveBlob(blob: Blob, name: string): void {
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
