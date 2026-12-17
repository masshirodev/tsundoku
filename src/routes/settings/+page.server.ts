import { fail } from '@sveltejs/kit';
import { removeTmdbKey, saveTmdbKey, tmdbKeyRow, waitingForAKey } from '$lib/server/tmdb-key';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import { isRevealed } from '$lib/server/prefs';
import { setSetting } from '$lib/server/settings';
import { VISIBLE_SQL } from '$lib/server/visibility';
import { refreshCovers } from '$lib/server/covers';
import { linkCount, linkQueueCount } from '$lib/server/catalogue';
import { tmdbQueueCount } from '$lib/server/tmdb-links';
import { accounts, retry, signOut } from '$lib/server/tracking';
import { ranobeAccount, ranobeQueueCount, retryRanobe } from '$lib/server/ranobe-review';
import { checkRanobeToken } from '$lib/server/ranobe';
import {
	kumikoRow,
	removeKumiko,
	removeRanobeToken,
	saveKumiko,
	saveRanobeToken
} from '$lib/server/service-tokens';
import { SERVICES, type Service } from '$lib/library/tracking';
import { downloadsBackend } from '$lib/server/engine/run';
import { browseLanguages } from '$lib/server/engine/browse';
import { installedView, pluginsShown } from '$lib/server/engine/manage';
import { pluginView } from '$lib/server/novels/plugins';
import { listings } from '$lib/server/engine/extensions';
import { engineConfigured } from '$lib/server/engine/client';
import { removeChromium, setWebView, webviewView } from '$lib/server/engine/webview';
import { lastImport } from '$lib/server/import/log';
import {
	clearModes,
	isLibraryValue,
	libraryValues,
	modeOverrides,
	overrideCounts,
	setLibraryValue
} from '$lib/server/settings-page';
import { clearOverride, lastChoice, overrides } from '$lib/server/anime/choices';
import { isDeviceId, listDevices, setDeviceKey, startFrom } from '$lib/server/devices';
import { DEVICE_KEYS, type Json, type ValueId } from '$lib/settings/catalog';
import {
	authMode,
	currentLogin,
	friendLogin,
	localOnly,
	setSession,
	slowDown
} from '$lib/server/auth';
import { dataPaths } from '$lib/server/data-dirs';
import { MIN_PASSWORD, makeLogin, sessionFor, verifyPassword, writeLogin } from '$lib/server/login';
import { checkIfStale, updateView } from '$lib/server/updates';
import { settingsVisit, wifiAnswer, wifiView, tvBlockHere, tvPanel } from '$lib/server/wifi';
import { pairedDevices, signOutDevice } from '$lib/server/pairing';
import { serverRows } from '$lib/server/opds/views';
import { keptOffline } from '$lib/server/opds/keep';
import { serverActions } from './servers.server';
import { edition } from '$lib/server/edition';
import { reminderSwitch } from '$lib/server/library-file/remind';
import { agentOf, nightlyCopy, saverOf, saveRow } from '$lib/server/library-file/view';

/** The languages the repositories list, most extensions first: the BROWSE row's cells. */
function listedLanguages(): string[] {
	const n = new Map<string, number>();
	for (const l of listings())
		for (const lang of new Set(l.sources.map((s) => s.lang.toLowerCase())))
			if (lang && lang !== 'all' && lang !== 'multi') n.set(lang, (n.get(lang) ?? 0) + 1);
	return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
}

const DEFAULT_LANGUAGES = ['en', 'ja'];

/** The cells shown: what's chosen, then the commonest others, twelve at most. */
const LANGUAGE_CELLS = 12;

/**
 * The EXTENSIONS row's counts (doc/SETTINGS.md, "07 — BROWSE"): what
 * EXTENSIONS' own INSTALLED tab counts, from the same two views its load
 * reads (`installedView`, and the plugins through `pluginsShown`), so the two
 * screens never disagree, hidden ones included only inside reveal. Both are
 * the database's record of what is installed and what its repositories
 * offer, so they answer whether or not the engine is running now.
 */
function extensionCounts(reveal: boolean): { installed: number; updates: number } {
	const apks = installedView(reveal);
	const plugins = pluginsShown(pluginView(reveal), reveal);
	const n = (v: { needsHand: unknown[]; updates: unknown[]; current: unknown[] }) =>
		v.needsHand.length + v.updates.length + v.current.length;
	return { installed: n(apks) + n(plugins), updates: apks.updates.length + plugins.updates.length };
}

/**
 * SETTINGS, one page (doc/SETTINGS.md): every
 * setting once, in eight sections, each row saying where it's kept. The
 * library's values come from here; this device's are its browser's, and
 * another device's are the computer's copy, listed under DEVICES.
 * Counts follow reveal, as every list does: hidden series aren't counted.
 */
export const load: PageServerLoad = async ({ cookies, url, locals, isDataRequest, request }) => {
	const reveal = isRevealed(cookies);
	const folded = (
		getDb()
			.prepare(
				`SELECT COUNT(*) AS n FROM series s JOIN roots r ON r.id = s.root_id
				WHERE (? OR ${VISIBLE_SQL})
				AND EXISTS (SELECT 1 FROM entries e WHERE e.series_id = s.id AND e.edition_of IS NOT NULL)`
			)
			.get(reveal ? 1 : 0) as { n: number }
	).n;
	// Opening the page on the computer renews a spent code, and only opening
	// it: a reload of its data (every `invalidateAll()` and enhanced form)
	// reads the codes as they are, so a burn stays burned. A client-side
	// navigation here sends `?/renew` itself (`settingsVisit`).
	const visit = settingsVisit({ isDataRequest, method: request.method });
	const wifi = await (async () => {
		// A phone's SETTINGS over Wi-Fi is shown no code, so it makes none either,
		// nor the firewall's lines, which are the computer's.
		const lan = locals.via === 'lan';
		// The first paint never waits for the firewall probe (doc/WIFI.md): the
		// panel's poll brings its answer.
		const w = await wifiAnswer({ renew: visit && !lan, wait: false });
		return w && lan ? { ...w, code: null, tv: null, firewall: null, noPhoneYet: false } : w;
	})();
	// With no WI-FI panel there is no row to carry the TV's six digits, so
	// DEVICES shows them itself -- but only where the cookie they set signs a
	// TV in (tvBlockFor). A friend's install served over the tailnet has no
	// panel and no TV cookie either: its TV signs in with the password. Nor has a
	// token install with no ORIGIN (dev, preview, serve.ts's local mode):
	// the hook refuses every TV's cookie there.
	const tvHere = tvBlockHere(locals);
	const tv = tvHere ? tvPanel({ renew: visit }) : null;
	// 05's SAVE row, and NIGHTLY COPY under it (doc/LIBRARY-FILE.md, "The rows").
	const here = edition();
	const by = saverOf(here, agentOf(request));
	const nightly = await nightlyCopy(here, locals.via !== 'lan' && by === 'here');
	return {
		save: saveRow(reveal, by),
		reminding: reminderSwitch(here, by === 'tv'),
		nightly,
		values: libraryValues(),
		counts: overrideCounts(reveal),
		folded,
		// SETTINGS > 05's OPEN A FILE row says when the last one came in.
		lastImport: (() => {
			const e = lastImport(reveal);
			return e ? { at: e.at, app: e.app, series: e.counts.fresh + e.counts.merged } : null;
		})(),
		// What N SERIES DIFFER → opens.
		lists: {
			audio: overrides('audio', reveal),
			subs: overrides('subs', reveal),
			mode: modeOverrides(reveal)
		},
		// What FOLLOW THE PLAYER stands in with, said on WATCHING's meta line.
		last: {
			audio: lastChoice('audio', reveal),
			subs: lastChoice('subs', reveal)
		},
		// Reading on a phone over Wi-Fi (doc/WIFI.md): a local friend's install
		// only. Opening the page on the computer shows a code that works
		// (wifi.ts); a phone sees the row and never a code.
		wifi,
		viaLan: locals.via === 'lan',
		// The TV's six digits where there is no WI-FI row to show them.
		tv,
		// Whether that row is drawn here at all, code or none: a client-side
		// visit's load is a data request that makes no code, so after a
		// restart `tv` is null until `?/renew` answers, and the row, its NEW
		// CODE and the page's `?/renew` must not hang on it.
		tvHere,
		// The whole address the app types on a tailnet install, where
		// the digits' row has no last-number shortcut: the instance's
		// public origin, which is what the request's URL is built from there.
		appOrigin: tvHere ? url.origin : null,
		paired: Object.fromEntries(
			[...pairedDevices()].map(([id, p]) => [id, { address: p.address, pairedAt: p.pairedAt }])
		),
		// A friend's install looks for new versions (doc/UPDATES.md); null elsewhere.
		updates: (checkIfStale(60 * 60 * 1000), updateView()),
		// A friend's password, or none (doc/SIGN-IN.md); the workstation has its token.
		signIn: friendLogin()
			? {
					kind: currentLogin()?.kind ?? 'none',
					local: localOnly(),
					min: MIN_PASSWORD
				}
			: null,
		devices: listDevices().map((d) => ({
			id: d.id,
			kind: d.kind,
			label: d.label,
			seenAt: d.seenAt,
			settings: d.settings
		})),
		// CATALOGUES (doc/TRACKING.md).
		catalogues: {
			linked: linkCount(),
			toReview: linkQueueCount(reveal) + ranobeQueueCount() + tmdbQueueCount(reveal),
			// The page's origin: the build's public app may be registered for some origins only.
			accounts: accounts(url.origin),
			// Ranobe's row (doc/RANOBE.md): no sign-in, a token typed here or the environment's.
			ranobe: ranobeAccount(),
			// TMDB's row: a key typed here, or the environment's.
			tmdb: tmdbKeyRow(),
			// Kumiko's row (doc/JAPANESE.md): where WORDS sends, a token and a deck typed here or the environment's.
			kumiko: kumikoRow()
		},
		// How a sign-in went, coming back from the catalogue.
		signin: url.searchParams.has('signin')
			? {
					outcome: url.searchParams.get('signin') ?? '',
					service: url.searchParams.get('service') ?? ''
				}
			: null,
		// BROWSE and DOWNLOADING need the engine (doc/BROWSE.md).
		browse:
			downloadsBackend() === 'engine'
				? (() => {
						const chosen = browseLanguages();
						// The defaults always have a cell, so one turned off can come back
						// even when no repository lists it.
						const rest = [...DEFAULT_LANGUAGES, ...listedLanguages()].filter(
							(l, i, all) => !chosen.includes(l) && all.indexOf(l) === i
						);
						return {
							chosen,
							cells: [...chosen, ...rest].slice(0, Math.max(LANGUAGE_CELLS, chosen.length)),
							extensions: extensionCounts(reveal)
						};
					})()
				: null,
		// WEBVIEW (doc/SETTINGS.md, "07 — BROWSE"): the engine's headless browser
		// for the extensions that need one, off unless this install turns it on.
		// Drawn wherever 07 is and an engine is set up.
		webview: downloadsBackend() === 'engine' && engineConfigured() ? await webviewView() : null,
		// 05 — LIBRARY's SERVERS (doc/OPDS.md, "SETTINGS"): never a password, a key by its last four.
		servers: serverRows(reveal),
		keptOffline: keptOffline(),
		// The fetcher's words (ALLOWED IN THE FETCHER, KEPT IN THIS BROWSER) are the web edition's only.
		edition: edition(),
		now: Date.now()
	};
};

/**
 * The sign-in SIGN OUT cannot reach on this install. A friend's with a
 * password: a browser that typed it. With no password, nothing: over Wi-Fi
 * only a code signs in (doc/SIGN-IN.md), so there is no such session to have
 * missed. A token install: a browser that typed the token.
 */
function sessionLeft(): 'password' | 'token' | null {
	if (friendLogin()) return currentLogin()?.kind === 'password' ? 'password' : null;
	return authMode().configured ? 'token' : null;
}

const serviceOf = async (request: Request): Promise<Service | null> => {
	const s = String((await request.formData()).get('service') ?? '') as Service;
	return SERVICES.includes(s) ? s : null;
};

/** A value posted as JSON; absent is a reset. */
function posted(form: FormData): { ok: true; v: Json | undefined } | { ok: false } {
	const raw = form.get('v');
	if (raw === null) return { ok: true, v: undefined };
	try {
		return { ok: true, v: JSON.parse(String(raw)) as Json };
	} catch {
		return { ok: false };
	}
}

export const actions: Actions = {
	...serverActions,
	/**
	 * SAVE on TMDB's row: checked with TMDB first,
	 * kept only if TMDB takes it. Offline is its own answer, so a good key is
	 * never called wrong; the band counts what the next pass will look up.
	 */
	tmdbKey: async ({ request }) => {
		const key = String((await request.formData()).get('key') ?? '');
		let outcome: Awaited<ReturnType<typeof saveTmdbKey>>;
		try {
			outcome = await saveTmdbKey(key);
		} catch {
			return fail(503, { tmdbKey: 'offline' as const });
		}
		if (outcome !== 'ok') return fail(422, { tmdbKey: outcome });
		return { tmdbKey: 'saved' as const, waiting: waitingForAKey() };
	},
	/**
	 * SAVE on Ranobe's row: checked with Ranobe first, kept only if Ranobe
	 * takes it, as TMDB's key is. Offline is its own answer, so a good token is
	 * never called wrong.
	 */
	ranobeToken: async ({ request }) => {
		const token = String((await request.formData()).get('token') ?? '');
		let outcome: Awaited<ReturnType<typeof saveRanobeToken>>;
		try {
			outcome = await saveRanobeToken(token, checkRanobeToken);
		} catch {
			return fail(503, { ranobeToken: 'offline' as const });
		}
		if (outcome !== 'ok') return fail(422, { ranobeToken: outcome });
		return { ranobeToken: 'saved' as const };
	},
	/** REMOVE TOKEN: the token alone; links and what was sent stay. */
	ranobeTokenRemove: async () => {
		removeRanobeToken();
		return { ranobeToken: 'removed' as const };
	},
	/**
	 * SAVE on Kumiko's row: a token and the deck its words go to. Unchecked,
	 * since nothing here reads a Kumiko token's decks: the first SEND is the check.
	 */
	kumiko: async ({ request }) => {
		const form = await request.formData();
		const outcome = saveKumiko(String(form.get('token') ?? ''), String(form.get('deck') ?? ''));
		if (outcome !== 'ok') return fail(422, { kumiko: outcome });
		return { kumiko: 'saved' as const };
	},
	/** REMOVE TOKEN on Kumiko's row: the token and deck; the words and what was sent stay. */
	kumikoRemove: async () => {
		removeKumiko();
		return { kumiko: 'removed' as const };
	},
	/** REMOVE KEY: the key alone; links and overviews stay. */
	tmdbKeyRemove: async () => {
		removeTmdbKey();
		return { tmdbKey: 'removed' as const };
	},
	/**
	 * SIGN OUT a paired phone or TV: at once, no confirm; a new code brings it
	 * back (doc/WIFI.md). It ends the pairing and nothing else, so the answer
	 * also says which other sign-in this install has that it did not end: a
	 * session made with the password or the token is derived from that secret,
	 * not stored, and only a new secret ends it (doc/SIGN-IN.md). The row is
	 * gone once the page reloads, so the band that says it is drawn from here.
	 */
	signOutDevice: async ({ request, locals }) => {
		if (locals.via === 'lan') return fail(403, { message: 'set on the computer only' });
		const id = String((await request.formData()).get('id') ?? '');
		const label = listDevices().find((d) => d.id === id)?.label ?? '';
		if (!signOutDevice(id)) return fail(404, { message: 'no such device' });
		return { signedOut: label, ends: sessionLeft() };
	},
	/**
	 * NEW CODE on DEVICES' TV block: the six digits a remote types. The
	 * page's own data is reloaded after it, which is how the new code is read --
	 * `/api/pair/tv` answers at the computer only, and the user's SETTINGS is
	 * on the tailnet.
	 *
	 * The same rule that draws the block decides whether this can make one: no
	 * other action may change a code nothing on its screen can use.
	 */
	tvCode: async ({ locals }) => {
		if (!tvBlockHere(locals)) return fail(403, { message: 'set on the computer only' });
		tvPanel({ fresh: true });
		return { ok: true };
	},
	/**
	 * A client-side navigation into SETTINGS: a real visit, which the
	 * load can't tell from a reload of the page's data, both being data
	 * requests. The page sends this from `afterNavigate` when it has been
	 * arrived at from another screen, then reloads its data to draw the result.
	 * It renews exactly what the load does on a document visit: a spent code
	 * on the computer, never over Wi-Fi, and the TV's only where its row is.
	 */
	renew: async ({ locals }) => {
		const lan = locals.via === 'lan';
		wifiView({ renew: !lan });
		if (tvBlockHere(locals)) tvPanel({ renew: true });
		return { ok: true };
	},
	/**
	 * Set or change a friend's password. Changing it asks for the current one
	 * and signs every other browser out (a new secret); this one stays in.
	 */
	password: async ({ request, cookies, url }) => {
		const login = currentLogin();
		if (!friendLogin() || !login) return fail(404, { password: 'no password here' });
		const form = await request.formData();
		if (
			login.kind === 'password' &&
			!verifyPassword(String(form.get('current') ?? ''), login.hash)
		) {
			await slowDown();
			return fail(401, { password: 'the current password is not right' });
		}
		const next = String(form.get('password') ?? '');
		if (next.length < MIN_PASSWORD)
			return fail(400, { password: `at least ${MIN_PASSWORD} characters` });
		if (next !== String(form.get('again') ?? ''))
			return fail(400, { password: 'the two passwords are different' });
		const made = makeLogin(next);
		writeLogin(dataPaths().home, made);
		setSession(cookies, sessionFor(made), url);
		return { passwordDone: login.kind === 'password' ? 'PASSWORD CHANGED' : 'PASSWORD SET' };
	},
	/** Remove it: only while tsundoku answers this computer alone, and only once they're sure. */
	noPassword: async ({ request }) => {
		const login = currentLogin();
		if (!friendLogin() || login?.kind !== 'password')
			return fail(404, { password: 'no password here' });
		if (!localOnly())
			return fail(400, {
				password: 'not while tsundoku is on Tailscale: anyone there could open it'
			});
		const form = await request.formData();
		if (!verifyPassword(String(form.get('current') ?? ''), login.hash)) {
			await slowDown();
			return fail(401, { password: 'the current password is not right' });
		}
		if (form.get('sure') !== 'yes') return fail(400, { password: 'confirm it first' });
		writeLogin(dataPaths().home, makeLogin(null));
		return { passwordDone: 'PASSWORD REMOVED' };
	},
	/**
	 * A library value set or reset (a row's control, RESET, RESET SECTION, UNDO).
	 * Several at once, so a section resets in one request: `id` repeated, each
	 * with its `v` in the same order, or none for a reset.
	 */
	set: async ({ request }) => {
		const form = await request.formData();
		const ids = form.getAll('id').map(String);
		const vs = form.getAll('v').map(String);
		if (!ids.length || ids.some((id) => !isLibraryValue(id)))
			return fail(400, { message: 'no such setting' });
		if (vs.length && vs.length !== ids.length) return fail(400, { message: 'a value each' });
		for (const [i, id] of ids.entries()) {
			let v: Json | undefined;
			try {
				v = vs.length ? (JSON.parse(vs[i]) as Json) : undefined;
			} catch {
				return fail(400, { message: 'not a value' });
			}
			if (setLibraryValue(id as ValueId, v) === false)
				return fail(400, { message: `${id} can't be that` });
			// Folded books wear their opening edition's cover: which one may have changed.
			if (id === 'edition.language') {
				const series = (
					getDb()
						.prepare(`SELECT DISTINCT series_id AS id FROM entries WHERE edition_of IS NOT NULL`)
						.all() as { id: number }[]
				).map((r) => r.id);
				if (series.length) void refreshCovers({ ids: series, remote: false });
			}
		}
		return { ok: true };
	},

	/** ✕ on one series that differs, or CLEAR ALL N: back on the default. */
	clear: async ({ request }) => {
		const form = await request.formData();
		const what = String(form.get('what'));
		const ids = form.getAll('series').map(Number).filter(Number.isInteger);
		if (!ids.length) return fail(400, { message: 'which series' });
		if (what === 'audio' || what === 'subs') clearOverride(what, ids);
		else if (what === 'mode') clearModes(ids);
		else return fail(400, { message: 'no such default' });
		return { ok: true };
	},

	/** Another device's value changed from here: it takes it when it next opens. */
	device: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('device'));
		const key = String(form.get('key'));
		const p = posted(form);
		if (!isDeviceId(id) || !DEVICE_KEYS.includes(key) || !p.ok)
			return fail(400, { message: 'no such device setting' });
		if (!setDeviceKey(id, key, p.v ?? null)) return fail(404, { message: 'no such device' });
		return { ok: true };
	},

	/** START FROM another device (question 1). */
	startFrom: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('device'));
		const from = String(form.get('from'));
		if (!startFrom(id, from)) return fail(400, { message: 'no such device' });
		return { ok: true };
	},

	signOut: async ({ request }) => {
		const s = await serviceOf(request);
		if (!s) return fail(400, { message: 'which catalogue' });
		signOut(s);
		return { ok: true };
	},
	retry: async ({ request }) => {
		const s = await serviceOf(request);
		if (!s) return fail(400, { message: 'which catalogue' });
		return { retried: await retry(s) };
	},
	retryRanobe: async () => {
		await retryRanobe();
		return { ok: true };
	},
	/**
	 * WEBVIEW's OFF | ON (doc/SETTINGS.md, "07 — BROWSE"): the switch the
	 * launcher reads, which restarts the engine to take it. Set on the
	 * computer, never from a phone over Wi-Fi, as WI-FI is.
	 */
	webview: async ({ request, locals }) => {
		if (locals.via === 'lan') return fail(403, { webview: 'set on the computer only' });
		const v = String((await request.formData()).get('on') ?? '');
		if (v !== 'on' && v !== 'off') return fail(400, { webview: 'on or off' });
		if (!setWebView(v === 'on'))
			return fail(409, { webview: "this engine isn't started by tsundoku's launcher" });
		return { ok: true };
	},
	/** WEBVIEW's REMOVE: the downloaded Chromium, with the switch off (`removeChromium`). */
	removeChromium: async ({ locals }) => {
		if (locals.via === 'lan') return fail(403, { webview: 'set on the computer only' });
		const refused = await removeChromium();
		if (refused) return fail(409, { webview: refused });
		return { ok: true };
	},
	/** A language in or out of BROWSE's; at least one stays, or nothing would be listed. */
	browseLanguage: async ({ request }) => {
		const l = String((await request.formData()).get('lang') ?? '').toLowerCase();
		if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(l)) return fail(400, { message: 'no such language' });
		const now = browseLanguages();
		const next = now.includes(l) ? now.filter((x) => x !== l) : [...now, l];
		if (next.length === 0) return fail(400, { message: 'BROWSE needs one language' });
		setSetting('browse_languages', next.join(','));
		return { ok: true };
	}
};
