import { editionHere } from '../web/room.ts';
import { nobodyAnswered } from '../web/words.ts';
import type { Edition } from '../library/start.ts';

/**
 * The client's one request (doc/WAITING.md, "Not answering"): a write, or a
 * read a screen waits on, with a time limit and one reading of what came back.
 * Each caller used to decide alone what failed means; this says it once.
 */

/**
 * How long a request waits for its answer, the body included. A workstation
 * that stopped mid-answer (asleep, a tunnel that dropped the connection
 * without closing it) otherwise holds a press, a save or a queue's one sender
 * for good. Given up, the request is "no answer": a write that landed after
 * all is the same write sent again (the server's repeat rules make each queued
 * write safe to resend; doc/OFFLINE.md, "Writes that wait").
 */
export const ANSWER_MS = 20_000;

/**
 * A signal that gives up after [ms], and `clear` to stand it down once the
 * answer (its body included) is read. Not `AbortSignal.timeout`: the Android
 * app's oldest WebView (minSdk 23) can predate it. [also]: a caller's own
 * signal, which aborts this one too.
 */
export function answerTimeout(
	ms = ANSWER_MS,
	also?: AbortSignal | null
): { signal: AbortSignal; clear: () => void } {
	const c = new AbortController();
	const t = setTimeout(() => c.abort(), ms);
	const follow = () => c.abort();
	if (also?.aborted) c.abort();
	else also?.addEventListener('abort', follow, { once: true });
	return {
		signal: c.signal,
		clear: () => {
			clearTimeout(t);
			also?.removeEventListener('abort', follow);
		}
	};
}

export type SendInit = RequestInit & {
	/** The time limit, ms. Default `ANSWER_MS`. */
	timeoutMs?: number;
	/**
	 * `'body'` (the default): the limit covers the answer and reading its body,
	 * which `send` reads. `'headers'`: the limit ends once the answer's headers
	 * are in and the body is the caller's to read (`res`), for a download that
	 * can rightly take minutes on a slow link (an EPUB, an episode, a chapter's
	 * pages): a limit on the whole would cut a healthy download, and one on the
	 * headers still ends a workstation that never answers.
	 */
	until?: 'body' | 'headers';
	/** Which edition reads the answer: `editionHere()` unless a spec says. */
	on?: Edition;
};

export type Sent = {
	/**
	 * Taken: a 2xx, not redirected, and for a form action (`x-sveltekit-action`)
	 * an answer whose `type` is `success` or `redirect` (an action that
	 * redirects has done its work: HIDE with reveal off sends the reader home).
	 * An action's `failure` or `error` comes back 200 or 4xx with its own type,
	 * and is not taken.
	 */
	ok: boolean;
	/** The answer's status; null when nothing came back, in time or at all. */
	status: number | null;
	/** The parsed JSON when the answer is JSON (an action's `{ type, … }` too), else null. */
	body: unknown;
	/**
	 * Nobody answered (`nobodyAnswered`): no answer at all or none in time, or in a
	 * tab the relay's plain-text 503 for a server gone with its tab, where the
	 * write may have been made. Never a refusal to show as one.
	 */
	lost: boolean;
	/**
	 * The answer came from somewhere it was sent on to: the hook's sign-in page,
	 * a captive portal. It answered for the address, not for the write, so it is
	 * neither taken nor a refusal; a queue reads it as no answer.
	 */
	redirected: boolean;
	/** The answer itself, its body unread, for a caller that reads more (a header, a `'headers'` body). */
	res: Response | null;
};

function asJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

const isAction = (init: RequestInit) =>
	new Headers(init.headers).get('x-sveltekit-action') === 'true';

/**
 * One request and what it meant. Never throws: a network failure, a time
 * limit reached and a body cut off are all `{ status: null, lost: true }`.
 * A body cut off by the limit is no answer even after a status came: the
 * write may have landed, and the caller's resend is the same write.
 */
export async function send(
	url: string | URL,
	init: SendInit = {},
	fetcher: typeof fetch = fetch
): Promise<Sent> {
	const { timeoutMs, until = 'body', on = editionHere(), ...rest } = init;
	const t = answerTimeout(timeoutMs ?? ANSWER_MS, rest.signal);
	const none: Sent = {
		ok: false,
		status: null,
		body: null,
		lost: true,
		redirected: false,
		res: null
	};
	try {
		const res = await fetcher(url, { ...rest, signal: t.signal });
		if (until === 'headers') {
			t.clear();
			return {
				ok: res.ok && !res.redirected,
				status: res.status,
				body: null,
				lost: nobodyAnswered(on, res),
				redirected: res.redirected,
				res
			};
		}
		// Read whole, then taken as JSON where it is JSON: a server's own answer
		// is, whatever its content-type says, and a page served in its place is not.
		// The caller's copy keeps its body unread, for a caller that reads it again.
		const copy = res.clone();
		const text = await res.text().catch(() => null);
		const body: unknown = text === null ? null : asJson(text);
		if (t.signal.aborted) return none;
		const type = (body as { type?: unknown } | null)?.type;
		const taken = isAction(rest) ? type === 'success' || type === 'redirect' : true;
		return {
			ok: res.ok && !res.redirected && taken,
			status: res.status,
			body,
			lost: nobodyAnswered(on, res),
			redirected: res.redirected,
			res: copy
		};
	} catch {
		return none;
	} finally {
		t.clear();
	}
}
