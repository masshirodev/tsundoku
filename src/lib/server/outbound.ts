/**
 * What every send to another service shares (doc/SENDING.md): Tracking's
 * AniList and MAL, Ranobe's reads and works, and mining's words to Kumiko.
 * Plain functions each sender calls, not a framework it plugs into; each
 * keeps its own SQL, its own words for a failure and its own loop.
 *
 * - `inLine(key, run)`: one run at a time under a key.
 * - `stillHolds(row, columns)`: the write on the way back touches the row only
 *   if it still holds what went.
 * - `stopsThePass(status)`: whether a failure is the service's (stop) or the
 *   row's (set it aside and go on). Ranobe's flush keeps a rule of its own,
 *   where a 5xx is the row's, since it asks a set-aside row again next flush.
 * - `retryAfter(header, fallbackS)`: how long a 429 asks to wait, and whether
 *   that is too long to wait at all.
 */

const running = new Map<string, Promise<unknown>>();

/**
 * One run at a time under `key`: a run starts once the one before it under
 * the key has settled, whether that one resolved or threw, and answers with
 * its own result or its own error. The entry goes when its own tail is the
 * last, so the map does not keep a key per series forever.
 *
 * The device's twin is `serial` in `src/lib/cache/outbox.ts`, beside
 * IndexedDB: the same rule, kept apart because neither side can import the
 * other's module.
 *
 * A run must never wait on another `inLine` under its own key: that one
 * starts only after this one ends, so both wait forever. Nothing refuses it
 * (the server has no async context that works in every edition), so each
 * caller is written not to (doc/SENDING.md, "One at a time").
 */
export function inLine<T>(key: string, run: () => Promise<T>): Promise<T> {
	const mine = (running.get(key) ?? Promise.resolve()).then(run);
	const tail = mine.catch(() => undefined);
	running.set(key, tail);
	void tail.then(() => {
		if (running.get(key) === tail) running.delete(key);
	});
	return mine;
}

/** For specs: whether anything is in line under `key`. */
export const isInLine = (key: string) => running.has(key);

/**
 * The tail of the `WHERE` a send writes with on its way back, success or
 * failure: each column `IS` what went (IS, since a value that went can be
 * NULL). A want made while the send was out rewrites the row, and that row is
 * not this send's to mark sent or failed. Compare the values, not only a
 * time: two wants can share a millisecond.
 */
export function stillHolds<R extends Record<string, unknown>>(
	row: R,
	columns: readonly (keyof R & string)[]
): { sql: string; args: unknown[] } {
	return {
		sql: columns.map((c) => `${c} IS ?`).join(' AND '),
		args: columns.map((c) => row[c] ?? null)
	};
}

/**
 * Whether a failed send says the service is down for every row, so the pass
 * stops and the rest wait for the next one: no answer at all (`undefined`: a
 * thrown fetch, a timeout), a server error, the token (401, 403) or the rate
 * (429: asking more only makes it worse). Any other answer is about this row:
 * it is set aside and the loop goes on. Mining's rule: it remembers a word it
 * sets aside, so a 5xx stops here. Ranobe's flush asks a set-aside row again
 * with the next flush, so it keeps its own rule (`endsTheFlush`), where a 5xx
 * is the row's.
 */
export function stopsThePass(status: number | undefined): boolean {
	return (
		status === undefined || status >= 500 || status === 401 || status === 403 || status === 429
	);
}

/**
 * The longest a 429 is waited out, in seconds. AniList's degraded limit is
 * 30 requests a minute, so a minute is a whole window; a service that asks
 * for more is answered as not answering, at once, instead of holding every
 * call behind it (and the screen that asked) for longer.
 */
export const RETRY_AFTER_CAP_S = 60;

const DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const LONG_DAY = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = `(?<month>${MONTHS.join('|')})`;
const TIME = '(?<h>\\d{2}):(?<m>\\d{2}):(?<s>\\d{2})';
/** IMF-fixdate: `Sun, 06 Nov 1994 08:49:37 GMT`. */
const IMF_FIXDATE = new RegExp(`^${DAY}, (?<day>\\d{2}) ${MONTH} (?<year>\\d{4}) ${TIME} GMT$`);
/** RFC 850: `Sunday, 06-Nov-94 08:49:37 GMT`. */
const RFC_850 = new RegExp(`^${LONG_DAY}, (?<day>\\d{2})-${MONTH}-(?<year>\\d{2}) ${TIME} GMT$`);
/** asctime: `Sun Nov  6 08:49:37 1994`, which names no zone and is UTC. */
const ASCTIME = new RegExp(`^${DAY} ${MONTH} (?<day>\\d{2}| \\d) ${TIME} (?<year>\\d{4})$`);

/**
 * An HTTP-date in one of RFC 9110's three forms, in ms since the epoch, or
 * NaN. A date that does not exist is NaN too: Date.parse rolls 31 Feb into
 * March and 24:00:00 into the next day, and misreads second 60, so the date
 * it gives must come back with the fields the text names. A leap second is
 * refused with them, and takes the caller's default. The weekday is not
 * checked (Date.parse ignores it, and a wrong one names a real date), and an
 * RFC 850 two-digit year is Date.parse's to place; only its last two digits
 * are compared.
 */
function httpDate(v: string): number {
	const asctime = ASCTIME.exec(v);
	const g = (IMF_FIXDATE.exec(v) ?? RFC_850.exec(v) ?? asctime)?.groups;
	if (!g) return NaN;
	const at = Date.parse(asctime ? `${v} GMT` : v);
	const d = new Date(at);
	const year = g.year.length === 2 ? d.getUTCFullYear() % 100 : d.getUTCFullYear();
	const same =
		year === Number(g.year) &&
		MONTHS[d.getUTCMonth()] === g.month &&
		d.getUTCDate() === Number(g.day) &&
		d.getUTCHours() === Number(g.h) &&
		d.getUTCMinutes() === Number(g.m) &&
		d.getUTCSeconds() === Number(g.s);
	return same ? at : NaN;
}

/**
 * How long a `Retry-After` asks to wait, in milliseconds, and whether to wait
 * it out: `wait` is false when it asks for longer than `RETRY_AFTER_CAP_S`,
 * and then the service did not answer (the caller may still keep `ms`, to
 * ask nothing before it). Both of RFC 9110's forms: delta-seconds (`120`) and
 * an HTTP-date. A date already past is 0. A missing or unreadable header, a
 * date that does not exist among them, is the caller's default, in seconds.
 */
export function retryAfter(
	header: string | null | undefined,
	fallbackS: number,
	now = Date.now()
): { ms: number; wait: boolean } {
	const v = header?.trim() ?? '';
	let ms: number;
	if (/^\d+$/.test(v)) ms = Number(v) * 1000;
	else {
		// Only RFC 9110's three HTTP-date forms are read as a date: Date.parse
		// takes nearly anything ("x 2027" is a date in 2027), and a garbage
		// header must take the default, not set a wait of days.
		const at = httpDate(v);
		ms = Number.isFinite(at) ? Math.max(0, at - now) : fallbackS * 1000;
	}
	return { ms, wait: ms <= RETRY_AFTER_CAP_S * 1000 };
}
