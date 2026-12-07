/**
 * The Android app's list of libraries, as its bridge answers `servers`
 * (PairingBridge.kt, Servers.kt's `toJson`; doc/ANDROID.md, "Servers"):
 * every computer the device has paired with and, on the phone and tablet
 * app, LOCAL, the device's own library (THIS PHONE on screen;
 * doc/ANDROID.md, "This phone's own library").
 *
 * LOCAL is in the list only when a page asks for it (`servers('local')`),
 * so a computer still serving an older web app is answered the list it
 * always read. It is the first entry, always, marked `local: true`, with no
 * address to probe: what it says instead is what it holds.
 *
 * MORE's SERVERS and the library bar's cell read the list through here, so
 * the two never disagree about what is in it or what a row is called.
 */
import { m } from '$lib/paraglide/messages';
import { num, upper } from '$lib/i18n/format';
import { formatBytes } from '$lib/library/series';
import { bridgeKind, call } from '$lib/app/bridge';

/** `servers`' and `forgetServer`'s argument asking for LOCAL (PairingBridge.WITH_LOCAL). */
export const WITH_LOCAL = 'local';

export type AppServer = {
	origin: string;
	/** What the server calls itself, upper case; "" until it has said. LOCAL: always "". */
	name: string;
	/** The device's own name for it; "" unless renamed. */
	tvName: string;
	/** The app's name for the row; LOCAL's is its rename alone ([shownOf] names it). */
	shown: string;
	opened: number;
	inUse: boolean;
	/** LOCAL: the device's own library. */
	local?: boolean;
	/** LOCAL: its series and its bytes, as its page last said; -1 before it said. */
	series?: number;
	bytes?: number;
	/** LOCAL: the device's free bytes; -1 where the app cannot say. */
	free?: number;
};

/**
 * Asks the app for its list, with LOCAL. An APK from before LOCAL takes
 * the argument as nothing on the message transport (it reads arguments by
 * position) and answers the plain list; on the old JavaScript interface its
 * Java bridge refuses a call with an argument the method does not take,
 * which the client answers null, so there the plain call is asked again.
 * Without that, a computer serving this page to an Android 6 TV running an
 * older APK would lose SERVERS altogether.
 */
export async function readServers(): Promise<string | null> {
	const answer = await call('servers', WITH_LOCAL);
	if (answer === null && bridgeKind() === 'legacy') return call('servers');
	return answer;
}

/** FORGET, answered with LOCAL still in the list; the plain call where an older APK needs it, as [readServers]. */
export async function forgetServer(origin: string): Promise<string | null> {
	const answer = await call('forgetServer', origin, WITH_LOCAL);
	if (answer === null && bridgeKind() === 'legacy') return call('forgetServer', origin);
	return answer;
}

const str = (v: unknown): v is string => typeof v === 'string';
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : -1);

/**
 * The bridge's answer as a list, or null for anything that is not a list
 * of servers (a refusal is "", an older APK answers no `local` field and
 * that is fine). An entry that is not a server makes the whole answer
 * null rather than a list with a hole in it.
 */
export function parseServers(answer: string | null): AppServer[] | null {
	if (answer === null) return null;
	let list: unknown;
	try {
		list = JSON.parse(answer);
	} catch {
		return null;
	}
	if (!Array.isArray(list)) return null;
	const out: AppServer[] = [];
	for (const s of list as Record<string, unknown>[]) {
		if (!s || typeof s !== 'object') return null;
		if (!str(s.origin) || !str(s.shown) || typeof s.inUse !== 'boolean') return null;
		const local = s.local === true;
		out.push({
			origin: s.origin,
			name: str(s.name) ? s.name : '',
			tvName: str(s.tvName) ? s.tvName : '',
			shown: s.shown,
			opened: int(s.opened) < 0 ? 0 : int(s.opened),
			inUse: s.inUse,
			...(local ? { local, series: int(s.series), bytes: int(s.bytes), free: int(s.free) } : {})
		});
	}
	return out;
}

/**
 * Whether the device is a tablet for LOCAL's name: the screen's short side
 * at 600 px or more, the rule the app's own page names a device by
 * (`data-device`, assets/pair/index.html), so a phone on its side is still
 * a phone and THIS PHONE never turns into THIS TABLET with the screen.
 */
export function isTablet(): boolean {
	if (typeof screen === 'undefined') return false;
	return Math.min(screen.width || 0, screen.height || 0) >= 600;
}

/** THIS PHONE or THIS TABLET, in the page's language: LOCAL's name when it has no rename. */
export const localDefault = (tablet = isTablet()) =>
	tablet ? m.local_this_tablet() : m.local_this_phone();

/** The name a row, the cell and the pages show: LOCAL's rename, else THIS PHONE; a computer's `shown`. */
export function shownOf(s: AppServer, tablet = isTablet()): string {
	if (!s.local) return s.shown;
	return s.tvName.trim() || localDefault(tablet);
}

/** LOCAL's row line: 14 SERIES · 3.4 GB; NOTHING HERE YET; NOT OPENED YET before its page said. */
export function localMeta(s: AppServer): string {
	const series = s.series ?? -1;
	if (series < 0) return m.local_not_opened();
	if (series === 0) return m.local_nothing_yet();
	const size = formatBytes(s.bytes ?? -1);
	const count = m.local_series({ count: series, n: num(series) });
	return size ? `${count} · ${size}` : count;
}

/** LOCAL's SPACE: its bytes, or NOTHING YET. */
export const localSpace = (s: AppServer) => formatBytes(s.bytes ?? -1) || m.local_nothing_short();

/** The line under SPACE: 41 GB FREE ON THE PHONE; "" where the app cannot say. */
export function localFree(s: AppServer, tablet = isTablet()): string {
	const free = formatBytes(s.free ?? -1);
	if (!free) return '';
	return tablet ? m.local_free_tablet({ size: free }) : m.local_free_phone({ size: free });
}

/**
 * MORE's SERVERS row: 1 · ADD A COMPUTER with LOCAL alone; {n} · {name} IN
 * USE from the first computer, n counting every row SERVERS draws, LOCAL
 * included. A list with no LOCAL (the TV) keeps its own words: 1 · ADD
 * ANOTHER for one server.
 */
export function serversLine(list: AppServer[], tablet = isTablet()): string {
	const hasLocal = list.some((s) => s.local);
	if (list.length <= 1)
		return hasLocal
			? m.local_add_computer({ n: num(list.length) })
			: m.tv_servers_add_another({ n: num(list.length) });
	const used = list.find((s) => s.inUse);
	return m.tv_servers_in_use_line({
		n: num(list.length),
		name: upper(used ? shownOf(used, tablet) : '')
	});
}
