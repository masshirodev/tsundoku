/**
 * How a service's answer reads, the same for all three (doc/WEB-CLOUD.md,
 * "When things go wrong"). Pure.
 */

/**
 * - `signin`: the token was refused (401): renew, or SIGN IN AGAIN;
 * - `gone`: the file or folder is not there any more, or not shared with
 *   this app now (404, Dropbox's `not_found`);
 * - `down`: the service or the network did not answer (a failed fetch, 5xx,
 *   429): kept chapters still open, the rest wait;
 * - `failed`: anything else, said as the service said it.
 */
export type CloudFailure = 'signin' | 'gone' | 'down' | 'failed';

export class CloudError extends Error {
	constructor(
		readonly kind: CloudFailure,
		message: string
	) {
		super(message);
		this.name = 'CloudError';
	}
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A status, as one of the four. */
export function failureOfStatus(status: number): CloudFailure {
	if (status === 401) return 'signin';
	if (status === 404 || status === 410) return 'gone';
	if (status === 429 || status >= 500) return 'down';
	return 'failed';
}

/**
 * A request with the token, its failure said as one of the four. A failed
 * fetch (no network, the service unreachable) is `down`.
 */
export async function call(f: Fetch, url: string, token: string, init: RequestInit = {}) {
	let r: Response;
	try {
		r = await f(url, {
			...init,
			headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` }
		});
	} catch (e) {
		throw new CloudError('down', `not answering: ${String((e as Error)?.message ?? e)}`);
	}
	if (r.ok) return r;
	const text = await r.text().catch(() => '');
	// Dropbox says a missing path as 409 with `path/not_found` in its body.
	const kind = r.status === 409 && /not_found/.test(text) ? 'gone' : failureOfStatus(r.status);
	throw new CloudError(kind, `${r.status} ${text.slice(0, 200)}`.trim());
}

/** The `Range` header for the bytes from `start` to before `end`. */
export const range = (start: number, end: number): string => `bytes=${start}-${end - 1}`;

/**
 * The bytes a ranged answer carries, `start` to before `end`: a service that
 * ignored the Range and sent the whole file (200) is cut to it.
 */
export async function rangedBytes(r: Response, start: number, end: number): Promise<Uint8Array> {
	const all = new Uint8Array(await r.arrayBuffer());
	if (r.status === 206) return all.subarray(0, end - start);
	return all.subarray(start, end);
}
