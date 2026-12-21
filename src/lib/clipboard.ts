/**
 * The clipboard, for every COPY in the app. `navigator.clipboard` exists only
 * on a secure origin, and a tailnet or Wi-Fi address can be plain http, so a
 * copy there goes through a hidden text area and `execCommand('copy')`.
 */

/** Copy to the clipboard, where the browser refuses it on a plain address too; false when nothing was copied. */
export async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		// `navigator.clipboard` is undefined on plain http, which a tailnet address can be.
		const area = document.createElement('textarea');
		area.value = text;
		area.style.position = 'fixed';
		area.style.opacity = '0';
		document.body.append(area);
		area.select();
		try {
			return document.execCommand('copy');
		} catch {
			return false;
		} finally {
			area.remove();
		}
	}
}
