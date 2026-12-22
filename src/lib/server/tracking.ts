import { randomBytes } from 'node:crypto';
import { getDb } from './db.ts';
import { HIDDEN_SQL } from './visibility.ts';
import { sourceFlagSql } from './engine/source-flags.ts';
import {
	MEDIA,
	SignedOut,
	Unreachable,
	anilistAs,
	family,
	fillRating,
	linkFromList,
	linkableByTitle,
	toCandidate,
	type Media
} from './catalogue.ts';
import * as ranobe from './ranobe.ts';
import { inLine, stillHolds } from './outbound.ts';
import {
	cleanTitle,
	coverOnly,
	isAnime,
	normaliseTitle,
	sameKind,
	candidateKind,
	wrongKind,
	type Candidate,
	type Kind
} from '../library/catalogue.ts';
import {
	linkSeason,
	seasonForTitles,
	seasonKind,
	seasonLinks,
	seasonSettled,
	seasonUntracked,
	seriesSeasons,
	type SeasonLink
} from './season-links.ts';
import { watchedReached } from '../library/anime.ts';
import { kindFacts } from '../library/kinds.ts';
import {
	NO_TRACKER_APPS,
	SERVICES,
	SERVICE_NAME,
	chapterReached,
	clientIdFor,
	listState,
	progressToSend,
	statusFrom,
	statusTo,
	type SeasonFact,
	type SeasonTrackFacts,
	type Service,
	type Status,
	type TrackFacts,
	type TrackerApps
} from '../library/tracking.ts';

/**
 * Tracking (doc/TRACKING.md): the user's AniList and MAL lists, read, and
 * written forward from what's read here.
 *
 * - **Sign-ins** are OAuth, from SETTINGS: AniList's code grant (a token for
 *   a year, no refresh), MAL's with a plain PKCE verifier (31 days, refreshed).
 * - **Reading the lists** keeps what each says of a linked series, and links
 *   an entry on the AniList list to its series when the title is sure.
 * - **Sending** follows a chapter finished here (an episode watched, on an
 *   anime): the furthest one, only when it's further than the list has --
 *   within its own season and part. Never for a hidden series, never
 *   through a cover-only or wrong-kind link, never while incognito (the
 *   reading isn't recorded).
 */

type Account = {
	service: Service;
	user_id: string;
	user_name: string;
	access_token: string;
	refresh_token: string | null;
	expires_at: number | null;
	signed_in_at: number;
	list_read_at: number | null;
};

const env = (k: string) => process.env[k] ?? '';

export function account(service: Service): Account | null {
	return (
		(getDb().prepare(`SELECT * FROM tracker_accounts WHERE service = ?`).get(service) as
			Account | undefined) ?? null
	);
}

/** Whether a catalogue can be signed in to with the install's own app: its keys in .env. */
export const configured = (service: Service) =>
	service === 'anilist'
		? !!env('ANILIST_CLIENT_ID') && !!env('ANILIST_CLIENT_SECRET')
		: !!env('MAL_CLIENT_ID') && !!env('MAL_CLIENT_SECRET');

// ---- the web build's public apps ------------------------------------------------------------

/**
 * For specs: the build's values, as a web build would have them. A service
 * left out has no app, as one left out of the build has none.
 */
let appsForSpecs: TrackerApps | null = null;
export function setTrackerApps(apps: Partial<TrackerApps> | null): void {
	appsForSpecs = apps && { ...NO_TRACKER_APPS, ...apps };
}

/**
 * The build's public client ids (`__TRACKER_APPS__`, vite.config.ts): empty in
 * the self-hosted build. Behind a `typeof` guard, as `cloudConfig()` is: a
 * bundle built without the constant (web/tests' own) has none at all.
 */
function builtApps(): TrackerApps {
	if (appsForSpecs) return appsForSpecs;
	const built = typeof __TRACKER_APPS__ === 'undefined' ? null : __TRACKER_APPS__;
	return { ...NO_TRACKER_APPS, ...(built ?? {}) };
}

/** The public client id this build has for a catalogue at this origin; '' for none. */
export const publicClientId = (service: Service, origin: string): string =>
	clientIdFor(builtApps()[service], origin);

/**
 * How SIGN IN works here, at this origin: with the install's own app and its
 * secret, through the server (`server`); with the build's public app, a
 * sign-in that needs no secret (`public`, the web edition and THIS PHONE);
 * or not at all. The install's own app wins.
 */
export function signInWay(service: Service, origin: string): 'server' | 'public' | null {
	if (configured(service)) return 'server';
	return publicClientId(service, origin) ? 'public' : null;
}

/**
 * The origin this server answers on when nothing hands it one: the web
 * edition's server worker has its tab's (`self.location`), a computer's
 * server has none. MAL's refresh asks it, for the public app's id.
 */
const ownOrigin = (): string => (globalThis as { location?: Location }).location?.origin ?? '';

/**
 * Whether SIGN IN works here at all: the install's own app, or the build's
 * public one for this origin. `configured()` is the install's own app only, so
 * a reader of "can this install track" asks this instead.
 */
export const canSignIn = (service: Service, origin = ownOrigin()): boolean =>
	signInWay(service, origin) !== null;

/** MAL's client id for a token request: the install's own, else the build's public one. */
const malClientId = (origin: string) => env('MAL_CLIENT_ID') || publicClientId('mal', origin);

/** MAL's secret, only where the environment has one: a public client has none to send. */
const malSecret = (): Record<string, string> =>
	env('MAL_CLIENT_SECRET') ? { client_secret: env('MAL_CLIENT_SECRET') } : {};

// ---- signing in ---------------------------------------------------------------------------

/** Where a catalogue sends the user back: registered with each app, exactly. */
export const redirectUri = (origin: string, service: Service) =>
	`${origin}/settings/catalogues/${service}`;

/**
 * The first half of a sign-in: where to send the user, and what to keep in
 * a cookie until they're back (the state, and MAL's verifier).
 */
export function signInStart(service: Service, origin: string): { url: string; keep: string } {
	const state = randomBytes(18).toString('base64url');
	if (service === 'anilist') {
		const q = new URLSearchParams({
			client_id: env('ANILIST_CLIENT_ID'),
			redirect_uri: redirectUri(origin, service),
			response_type: 'code',
			state
		});
		return { url: `https://anilist.co/api/v2/oauth/authorize?${q}`, keep: state };
	}
	// MAL takes only the plain method: the challenge is the verifier itself.
	const verifier = randomBytes(48).toString('base64url');
	const q = new URLSearchParams({
		response_type: 'code',
		client_id: env('MAL_CLIENT_ID'),
		redirect_uri: redirectUri(origin, service),
		state,
		code_challenge: verifier,
		code_challenge_method: 'plain'
	});
	return { url: `https://myanimelist.net/v1/oauth2/authorize?${q}`, keep: `${state}.${verifier}` };
}

type Tokens = { access: string; refresh: string | null; expiresAt: number | null };

async function tokenRequest(url: string, body: Record<string, string>, json: boolean) {
	let res: Response;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: {
				'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded',
				accept: 'application/json'
			},
			body: json ? JSON.stringify(body) : new URLSearchParams(body).toString(),
			signal: AbortSignal.timeout(20_000)
		});
	} catch (e) {
		throw new Unreachable(String(e));
	}
	const t = (await res.json().catch(() => null)) as {
		access_token?: string;
		refresh_token?: string;
		expires_in?: number;
	} | null;
	if (!res.ok || !t?.access_token) throw new SignedOut(`sign-in refused (${res.status})`);
	return {
		access: t.access_token,
		refresh: t.refresh_token ?? null,
		expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null
	} satisfies Tokens;
}

/**
 * The second half: the code the catalogue sent back, checked against the
 * state kept, traded for a token, and the account saved. Then the list is
 * read, in the background.
 */
export async function signInFinish(
	service: Service,
	origin: string,
	o: { code: string; state: string; kept: string },
	now = Date.now()
): Promise<{ userName: string; listRead: Promise<unknown> }> {
	const [state, verifier] = o.kept.split('.');
	if (!state || state !== o.state) throw new SignedOut('the sign-in came back for another request');
	const tokens =
		service === 'anilist'
			? await tokenRequest(
					'https://anilist.co/api/v2/oauth/token',
					{
						grant_type: 'authorization_code',
						client_id: env('ANILIST_CLIENT_ID'),
						client_secret: env('ANILIST_CLIENT_SECRET'),
						redirect_uri: redirectUri(origin, service),
						code: o.code
					},
					true
				)
			: await tokenRequest(
					'https://myanimelist.net/v1/oauth2/token',
					{
						grant_type: 'authorization_code',
						client_id: env('MAL_CLIENT_ID'),
						...malSecret(),
						redirect_uri: redirectUri(origin, service),
						code: o.code,
						code_verifier: verifier ?? ''
					},
					false
				);
	return saveSignIn(service, tokens, now);
}

/**
 * The account saved, once a sign-in has its token: who it is, read with the
 * token, then the row. Then the list is read, in the background.
 */
async function saveSignIn(
	service: Service,
	tokens: Tokens,
	now: number
): Promise<{ userName: string; listRead: Promise<unknown> }> {
	const who =
		service === 'anilist' ? await anilistViewer(tokens.access) : await malViewer(tokens.access);
	getDb()
		.prepare(
			`INSERT INTO tracker_accounts (service, user_id, user_name, access_token, refresh_token, expires_at, signed_in_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (service) DO UPDATE SET user_id = excluded.user_id, user_name = excluded.user_name,
				access_token = excluded.access_token, refresh_token = excluded.refresh_token,
				expires_at = excluded.expires_at, signed_in_at = excluded.signed_in_at`
		)
		.run(service, who.id, who.name, tokens.access, tokens.refresh, tokens.expiresAt, now);
	// Read in the background: the user is back on SETTINGS before a long list is.
	const listRead = readList(service).catch((e: unknown) =>
		console.error(`tsundoku: reading the ${service} list failed:`, e)
	);
	return { userName: who.name, listRead };
}

// ---- signing in with the build's public app (the web edition, THIS PHONE) -----------------

/**
 * Where a public sign-in comes back: a page, not the server's route, because
 * AniList's answer to a browser-only app is in the address's fragment, which
 * no server ever sees, and because the web edition answers a navigation with
 * its shell, where only a page runs (doc/TRACKING.md, "In the web edition").
 */
export const returnUri = (origin: string, service: Service) =>
	`${origin}/settings/catalogues/${service}/return`;

/**
 * The first half of a sign-in with no secret. AniList: its implicit grant,
 * the token coming back in the fragment. MAL: the code grant with a plain
 * PKCE verifier, as the install's own app does, traded without a secret
 * (an app registered as "other"). Null: no public app for this origin.
 */
export function publicSignInStart(
	service: Service,
	origin: string
): { url: string; keep: string } | null {
	const clientId = publicClientId(service, origin);
	if (!clientId) return null;
	const state = randomBytes(18).toString('base64url');
	if (service === 'anilist') {
		const q = new URLSearchParams({
			client_id: clientId,
			redirect_uri: returnUri(origin, service),
			response_type: 'token',
			state
		});
		return { url: `https://anilist.co/api/v2/oauth/authorize?${q}`, keep: state };
	}
	const verifier = randomBytes(48).toString('base64url');
	const q = new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: returnUri(origin, service),
		state,
		code_challenge: verifier,
		code_challenge_method: 'plain'
	});
	return { url: `https://myanimelist.net/v1/oauth2/authorize?${q}`, keep: `${state}.${verifier}` };
}

/**
 * The second half: the answer the return page read, checked against the
 * state kept for this sign-in, and the account saved as `signInFinish` saves
 * it. AniList's answer is the token itself; MAL's is a code, traded with the
 * verifier and no secret.
 */
export async function publicSignInFinish(
	service: Service,
	origin: string,
	o: { state: string; kept: string; token?: string; expiresIn?: number; code?: string },
	now = Date.now()
): Promise<{ userName: string; listRead: Promise<unknown> }> {
	const [state, verifier] = o.kept.split('.');
	if (!state || state !== o.state) throw new SignedOut('the sign-in came back for another request');
	if (service === 'anilist') {
		if (!o.token) throw new SignedOut('AniList sent no token');
		const expiresIn = o.expiresIn && o.expiresIn > 0 ? o.expiresIn : null;
		return saveSignIn(
			service,
			{ access: o.token, refresh: null, expiresAt: expiresIn ? now + expiresIn * 1000 : null },
			now
		);
	}
	const clientId = publicClientId(service, origin);
	if (!clientId || !o.code) throw new SignedOut('MAL sent no code');
	const tokens = await tokenRequest(
		'https://myanimelist.net/v1/oauth2/token',
		{
			grant_type: 'authorization_code',
			client_id: clientId,
			redirect_uri: returnUri(origin, service),
			code: o.code,
			code_verifier: verifier ?? ''
		},
		false
	);
	return saveSignIn(service, tokens, now);
}

/** SIGN OUT: the token goes, and so does what waited to be sent; what the list said stays, as of then. */
export function signOut(service: Service): void {
	const db = getDb();
	db.transaction(() => {
		db.prepare(`DELETE FROM tracker_accounts WHERE service = ?`).run(service);
		db.prepare(`DELETE FROM tracker_sends WHERE service = ?`).run(service);
		// An anime's sends wait a season at a time: they go with the token too.
		db.prepare(`DELETE FROM season_tracker_sends WHERE service = ?`).run(service);
	})();
}

async function anilistViewer(token: string): Promise<{ id: string; name: string }> {
	const d = (await anilistAs(token, `{ Viewer { id name } }`)) as {
		Viewer: { id: number; name: string };
	};
	return { id: String(d.Viewer.id), name: d.Viewer.name };
}

async function mal(
	token: string,
	path: string,
	init: { method?: string; form?: Record<string, string> } = {}
): Promise<unknown> {
	// The same switch as AniList's: the e2e server reaches no catalogue at all.
	if (process.env.TSUNDOKU_ANILIST === 'off') throw new Unreachable('switched off');
	let res: Response;
	try {
		res = await fetch(`https://api.myanimelist.net/v2${path}`, {
			method: init.method ?? 'GET',
			headers: {
				authorization: `Bearer ${token}`,
				...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {})
			},
			body: init.form ? new URLSearchParams(init.form).toString() : undefined,
			signal: AbortSignal.timeout(20_000)
		});
	} catch (e) {
		throw new Unreachable(String(e));
	}
	if (res.status === 401) throw new SignedOut('MAL refused the sign-in');
	// Too many asks is MAL not answering now, not refusing the entry. Not
	// waited out: a send waits for the next read or TRY AGAIN (doc/SENDING.md).
	if (res.status === 429) throw new Unreachable('MAL 429');
	if (!res.ok) throw new Error(`MAL ${res.status}`);
	return res.json();
}

async function malViewer(token: string): Promise<{ id: string; name: string }> {
	const d = (await mal(token, '/users/@me')) as { id: number; name: string };
	return { id: String(d.id), name: d.name };
}

/** MAL's token, refreshed when it has less than a day left. */
async function malToken(a: Account, now = Date.now()): Promise<string> {
	if (!a.expires_at || a.expires_at - now > 24 * 3600_000 || !a.refresh_token)
		return a.access_token;
	const t = await tokenRequest(
		'https://myanimelist.net/v1/oauth2/token',
		{
			grant_type: 'refresh_token',
			client_id: malClientId(ownOrigin()),
			...malSecret(),
			refresh_token: a.refresh_token
		},
		false
	);
	getDb()
		.prepare(
			`UPDATE tracker_accounts SET access_token = ?, refresh_token = COALESCE(?, refresh_token), expires_at = ? WHERE service = 'mal'`
		)
		.run(t.access, t.refresh, t.expiresAt);
	return t.access;
}

// ---- reading the lists ----------------------------------------------------------------------

type ListEntry = { mediaId: number; status: Status | null; progress: number; score: number | null };

/**
 * Where a list row's state is filed. AniList's media ids are one sequence for
 * both lists; MAL's manga and anime ids are not, so a MAL id is filed under a
 * family. The family is the *linked entry's* when its format is known -- a
 * manga series linked to a MAL anime entry is on the anime list, and reading
 * the manga list's row for that id would show another work's status and
 * progress (a wrong-kind link). With no format yet, the series' own kind
 * is the best there is.
 */
const stateKey = (service: Service, media: number, kind: Kind, format: string | null): string =>
	service === 'mal'
		? `${family(format ? (candidateKind({ format, country: '' }) ?? kind) : kind)}:${media}`
		: String(media);

/**
 * What a list says, kept per linked series. `readFrom` is when the read
 * began: a series sent to since then keeps what the send made of it, since
 * the list, as read, didn't have it yet.
 */
function saveState(
	service: Service,
	byMedia: Map<string, ListEntry>,
	readFrom: number,
	now: number
): number {
	const db = getDb();
	const col = service === 'anilist' ? 'anilist_id' : 'mal_id';
	// An anime's season rows carry what the list says, below. An anime linked
	// before migration 62 has had its season row since migration 68, which also
	// moved what this had filed for it to the season, and migration 74 took
	// away the `series_links` row of every anime with a season row; one with no
	// season rows at all would still be filed here.
	const links = db
		.prepare(
			`SELECT l.series_id, l.${col} AS media, l.format, s.kind
			FROM series_links l JOIN series s ON s.id = l.series_id
			WHERE l.${col} IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM series_season_links x WHERE x.series_id = l.series_id)`
		)
		.all() as { series_id: number; media: number; format: string | null; kind: Kind }[];
	// An anime's links are per season: the row that says what the list
	// has of a season is `season_tracker_state`, keyed the season's own way.
	const seasons = db
		.prepare(
			`SELECT l.series_id, l.season, l.part, l.${col} AS media, l.format
			FROM series_season_links l WHERE l.${col} IS NOT NULL`
		)
		.all() as {
		series_id: number;
		season: number;
		part: number;
		media: number;
		format: string | null;
	}[];
	const put = db.prepare(
		`INSERT INTO tracker_state (series_id, service, status, score, progress, read_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (series_id, service) DO UPDATE SET status = excluded.status, score = excluded.score,
			progress = excluded.progress, read_at = excluded.read_at
		WHERE tracker_state.sent_at IS NULL OR tracker_state.sent_at < ?`
	);
	const drop = db.prepare(
		`DELETE FROM tracker_state WHERE series_id = ? AND service = ? AND (sent_at IS NULL OR sent_at < ?)`
	);
	const putSeason = db.prepare(
		`INSERT INTO season_tracker_state (series_id, season, part, service, status, score, progress, read_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (series_id, season, part, service) DO UPDATE SET status = excluded.status,
			score = excluded.score, progress = excluded.progress, read_at = excluded.read_at
		WHERE season_tracker_state.sent_at IS NULL OR season_tracker_state.sent_at < ?`
	);
	const dropSeason = db.prepare(
		`DELETE FROM season_tracker_state WHERE series_id = ? AND season = ? AND part = ? AND service = ?
		AND (sent_at IS NULL OR sent_at < ?)`
	);
	let n = 0;
	db.transaction(() => {
		for (const l of links) {
			const e = byMedia.get(stateKey(service, l.media, l.kind, l.format));
			// Off the list now: nothing to show for it.
			if (!e) drop.run(l.series_id, service, readFrom);
			else {
				put.run(l.series_id, service, e.status, e.score, e.progress, now, readFrom);
				n += 1;
			}
		}
		for (const l of seasons) {
			const e = byMedia.get(stateKey(service, l.media, 'anime', l.format));
			if (!e) dropSeason.run(l.series_id, l.season, l.part, service, readFrom);
			else {
				putSeason.run(
					l.series_id,
					l.season,
					l.part,
					service,
					e.status,
					e.score,
					e.progress,
					now,
					readFrom
				);
				n += 1;
			}
		}
		db.prepare(`UPDATE tracker_accounts SET list_read_at = ? WHERE service = ?`).run(now, service);
	})();
	return n;
}

/**
 * Read the user's list on one catalogue: what it says of each linked
 * series. Both of AniList's lists are read (manga and anime), and both of
 * MAL's, since a series is linked to whichever kind it is. AniList's lists
 * also link: an entry whose title is sure for exactly one unlinked series of
 * its own kind in view links that series ('list'), and its score fills an
 * unrated series' rating (1w).
 */
export async function readList(
	service: Service,
	now = Date.now()
): Promise<{ entries: number; linked: number }> {
	const a = account(service);
	if (!a) return { entries: 0, linked: 0 };
	// The clock, not `now`: sends are stamped by it, and this is compared with them.
	const readFrom = Date.now();
	const byMedia = new Map<string, ListEntry>();
	if (service === 'mal') {
		const token = await malToken(a, now);
		let read = 0;
		for (const list of ['mangalist', 'animelist'] as const) {
			const fam = family(list === 'animelist' ? 'anime' : 'manga');
			let path: string | null = `/users/@me/${list}?fields=list_status&limit=1000&nsfw=true`;
			while (path) {
				const page = (await mal(token, path)) as {
					data: {
						node: { id: number };
						list_status: {
							status: string;
							score: number;
							num_chapters_read?: number;
							num_episodes_watched?: number;
						};
					}[];
					paging?: { next?: string };
				};
				for (const d of page.data) {
					byMedia.set(`${fam}:${d.node.id}`, {
						mediaId: d.node.id,
						status: statusFrom('mal', d.list_status.status),
						progress: d.list_status.num_chapters_read ?? d.list_status.num_episodes_watched ?? 0,
						score: d.list_status.score || null
					});
					read += 1;
				}
				path = page.paging?.next
					? page.paging.next.replace('https://api.myanimelist.net/v2', '')
					: null;
			}
		}
		saveState('mal', byMedia, readFrom, now);
		// The rows read, not the map's size: one id in each family is two rows.
		return { entries: read, linked: 0 };
	}
	const entries: {
		mediaId: number;
		status: string;
		progress: number;
		score: number;
		media: Media;
	}[] = [];
	for (const type of ['MANGA', 'ANIME'] as const) {
		const data = (await anilistAs(
			a.access_token,
			`query ($userId: Int) { MediaListCollection(userId: $userId, type: ${type}) {
				lists { entries { mediaId status progress score(format: POINT_10) media { ...M } } }
			} } ${MEDIA}`,
			{ userId: Number(a.user_id) }
		)) as {
			MediaListCollection: {
				lists: {
					entries: {
						mediaId: number;
						status: string;
						progress: number;
						score: number;
						media: Media;
					}[];
				}[];
			};
		};
		entries.push(...data.MediaListCollection.lists.flatMap((l) => l.entries));
	}
	// Links first, so their state is saved with the rest.
	const linked = linkFromEntries(entries, now);
	for (const e of entries)
		byMedia.set(String(e.mediaId), {
			mediaId: e.mediaId,
			status: statusFrom('anilist', e.status),
			progress: e.progress ?? 0,
			score: e.score || null
		});
	saveState('anilist', byMedia, readFrom, now);
	return { entries: entries.length, linked };
}

function linkFromEntries(
	entries: { mediaId: number; score: number; media: Media }[],
	now: number
): number {
	const db = getDb();
	const taken = new Set(
		(
			db
				.prepare(
					`SELECT anilist_id FROM series_links WHERE anilist_id IS NOT NULL
					UNION SELECT anilist_id FROM series_season_links WHERE anilist_id IS NOT NULL`
				)
				.all() as { anilist_id: number }[]
		).map((r) => r.anilist_id)
	);
	const index = linkableByTitle();
	let n = 0;
	for (const e of entries) {
		if (taken.has(e.mediaId)) continue;
		const c = toCandidate(e.media);
		const titles = [c.title, ...c.alts].flatMap((t) => [t, cleanTitle(t)]);
		const found = new Map<number, Kind>();
		for (const t of titles)
			for (const s of index.get(normaliseTitle(t)) ?? []) found.set(s.id, s.kind);
		// Of the series' own kind only: a list entry across kinds is no sure link
		// (a manga's title on an anime is another work).
		const entryKind = candidateKind(c);
		const fits = [...found].filter(([, kind]) => sameKind(kind, entryKind));
		if (fits.length !== 1) continue;
		const [seriesId, kind] = fits[0];
		// An anime's entry is one season of the show: the season whose own
		// title it names, or the one being watched.
		if (isAnime(kind)) {
			if (!linkSeasonFromList(seriesId, c, e.score || null, now)) continue;
		} else linkFromList(seriesId, c, e.score || null, now);
		taken.add(e.mediaId);
		for (const [k, list] of index)
			index.set(
				k,
				list.filter((s) => s.id !== seriesId)
			);
		n += 1;
	}
	return n;
}

/**
 * A link from the user's AniList list to one season of an anime: the
 * season the entry's own title names, else the one being watched. The series'
 * rating is filled once, as any link from the list does (1w), and the score
 * is kept on the season's own row.
 *
 * A season already linked or settled is left alone, and nothing is written
 * (false), as is an entry another season or part of the show holds: the series is offered while any one of its seasons is still open
 * (`linkableByTitle`), but an entry found by the series' own title names its
 * first season, and an entry that only shares that title (a movie, another
 * cut) must not replace the user's link or undo their NONE OF THESE.
 */
export function linkSeasonFromList(
	seriesId: number,
	c: Candidate,
	score: number | null,
	now = Date.now()
): boolean {
	const db = getDb();
	const season = seasonForTitles(seriesId, [c.title, ...c.alts, cleanTitle(c.title)]);
	if (seasonLinks(seriesId).some((l) => l.season === season) || seasonSettled(seriesId, season))
		return false;
	const view = seriesSeasons(seriesId);
	const part = view?.seasons.find((s) => s.season === season)?.parts[0]?.part ?? 1;
	// An entry another season of the show holds is refused by `linkSeason`,
	// and then nothing is filled either.
	return db.transaction(() => {
		if (!linkSeason(seriesId, season, part, c, 'list', now)) return false;
		const filled = fillRating(db, seriesId, score);
		db.prepare(
			`UPDATE series_season_links SET score = ?, filled_rating = ? WHERE series_id = ? AND season = ? AND part = ?`
		).run(score || null, filled, seriesId, season, part);
		return true;
	})();
}

/** Both lists, for the pass after an import: each on its own, so one failing doesn't stop the other. */
export async function readLists(now = Date.now()): Promise<void> {
	for (const s of SERVICES)
		if (account(s))
			await readList(s, now).catch((e: unknown) => {
				if (!(e instanceof Unreachable))
					console.error(`tsundoku: reading the ${s} list failed:`, e);
			});
}

// ---- sending --------------------------------------------------------------------------------

/**
 * Whether AniList and MAL take this kind's progress at all: an anime (by
 * season) and a comic do; a novel's chapters still go to Ranobe alone
 * (doc/TRACKING.md, "Limits"), and a doujin is never linked. The LISTS row
 * reads it to put the line that tracks first.
 */
export function catalogueTracks(kind: Kind): boolean {
	if (isAnime(kind)) return true;
	// A comic, and only a comic: pages AniList lists as MANGA, and not one-off
	// books (a doujin's `grouping`), which are never linked.
	const f = kindFacts(kind);
	return f.medium === 'pages' && f.catalogue.provider === 'anilist' && f.grouping !== 'books';
}

/**
 * Where a series' progress may go: each catalogue signed in whose entry the
 * link names. A season of an anime is its own target, with the episode
 * range its part covers; a comic is one target for the whole series.
 */
type Target = {
	seriesId: number;
	service: Service;
	mediaId: number;
	/** The season this target is (0 for a comic, or a flat list). */
	season: number;
	part: number;
	/** The entry's own kind: it decides the MAL endpoint and the field. */
	kind: Kind;
	/** The first and last episode of the season's part, in the season's numbering. */
	from: number;
	to: number;
	/** The season's last linked part: past its count, an episode waits. */
	last: boolean;
};

/** The episodes of a season, read once for its targets. */
function animeEntries(seriesId: number) {
	return getDb()
		.prepare(
			`SELECT COALESCE(season, 0) AS season, COALESCE(episode_number, position) AS number,
				COALESCE(episode_note, '') AS note, read_at AS readAt
			FROM entries WHERE series_id = ? AND shadowed = 0 ORDER BY position, id`
		)
		.all(seriesId) as { season: number; number: number; note: string; readAt: number | null }[];
}

/** Those episodes as `library/anime`'s watch rules read them (a recap never counts). */
function watchedRows(seriesId: number) {
	return animeEntries(seriesId).map((e) => ({
		id: 0,
		number: e.number,
		readAt: e.readAt,
		lastPosition: null,
		lastOpenedAt: null,
		episode: {
			durationS: null,
			season: e.season,
			number: e.number,
			note: (e.note as '' | 'filler' | 'recap') ?? '',
			thumb: '',
			endingAt: null
		}
	}));
}

/**
 * Where a series' progress may go: each catalogue signed in whose entry the
 * link names. None for a hidden series, a series whose source is NEVER
 * TRACKED, a cover-only link, or a season whose own link names nothing. Both
 * kinds whose unit is an episode or a chapter send: an anime sends the episode within its season, a comic its
 * chapter.
 *
 * This is the one gate every send is queued through (`queueProgress`,
 * `editTracking`, a rating's `afterRating`, a season's), and the one the queue
 * is drained through: `sendPending` asks it per series and prunes what waits
 * for a target that is gone, so a row queued before NEVER TRACKED went on is
 * dropped at the next drain, not sent and not kept.
 */
function targets(seriesId: number): Target[] {
	const r = getDb()
		.prepare(
			`SELECT s.kind, ${HIDDEN_SQL} AS hidden FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id = ? AND NOT ${sourceFlagSql('neverTracked')}`
		)
		.get(seriesId) as { kind: Kind; hidden: number } | undefined;
	if (!r || r.hidden) return [];
	if (isAnime(r.kind)) {
		const view = seriesSeasons(seriesId);
		if (!view) return [];
		const out: Target[] = [];
		for (const sv of view.seasons) {
			const lastPart = sv.parts[sv.parts.length - 1]?.part ?? 1;
			for (const p of sv.parts) {
				const l = p.link;
				if (!l) continue;
				// The same refusals as a comic's: a wrong-kind entry and
				// a cover-only link send nothing, and the season is left out.
				if (seasonUntracked(r.kind, l)) continue;
				const kind = seasonKind(l) ?? r.kind;
				const base = {
					seriesId,
					season: sv.season,
					part: p.part,
					kind,
					from: p.from,
					to: p.to,
					last: p.part === lastPart
				};
				if (l.anilistId && account('anilist'))
					out.push({ ...base, service: 'anilist', mediaId: l.anilistId });
				if (l.malId && account('mal')) out.push({ ...base, service: 'mal', mediaId: l.malId });
			}
		}
		return out;
	}
	if (!catalogueTracks(r.kind)) return [];
	const l = getDb()
		.prepare(`SELECT anilist_id, mal_id, format FROM series_links WHERE series_id = ?`)
		.get(seriesId) as
		{ anilist_id: number | null; mal_id: number | null; format: string | null } | undefined;
	if (!l) return [];
	if (coverOnly(r.kind, l.format ?? '')) return [];
	// A link whose entry is the other kind sends nothing: an anime entry
	// never takes a manga's chapters, nor the other way round. An entry whose
	// format isn't known yet is not a contradiction.
	const entryKind = l.format ? candidateKind({ format: l.format, country: '' }) : null;
	if (entryKind !== null && !sameKind(r.kind, entryKind)) return [];
	const out: Target[] = [];
	const base = { seriesId, season: 0, part: 1, kind: r.kind, from: 1, to: 0, last: true };
	if (l.anilist_id && account('anilist'))
		out.push({ ...base, service: 'anilist', mediaId: l.anilist_id });
	if (l.mal_id && account('mal')) out.push({ ...base, service: 'mal', mediaId: l.mal_id });
	return out;
}

/** What a target waits to send, and when it was last wanted: what a send compares on its way back. */
type Waiting = {
	progress: number | null;
	status: Status | null;
	score: number | null;
	wanted_at: number;
};

function waitingRow(t: Target): Waiting | undefined {
	const db = getDb();
	if (isAnime(t.kind))
		return db
			.prepare(
				`SELECT progress, status, score, wanted_at FROM season_tracker_sends
				WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
			)
			.get(t.seriesId, t.season, t.part, t.service) as Waiting | undefined;
	return db
		.prepare(
			`SELECT progress, status, score, wanted_at FROM tracker_sends WHERE series_id = ? AND service = ?`
		)
		.get(t.seriesId, t.service) as Waiting | undefined;
}

/**
 * The waiting row's own condition, for the write a send makes on its way
 * back: only a row that still holds what went (`stillHolds`,
 * doc/SENDING.md). A newer chapter's `want` rewrites the row while a send is
 * out, and that row is not this send's to delete or mark failed. Compared on
 * the values too, not only `wanted_at`: two wants in one millisecond share it.
 */
const stillSent = (w: Waiting) => stillHolds(w, ['wanted_at', 'progress', 'status', 'score']);

function stateRow(t: Target) {
	const db = getDb();
	if (isAnime(t.kind))
		return db
			.prepare(
				`SELECT status, progress, score FROM season_tracker_state
				WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
			)
			.get(t.seriesId, t.season, t.part, t.service) as
			{ status: Status | null; progress: number; score: number | null } | undefined;
	return db
		.prepare(
			`SELECT status, progress, score FROM tracker_state WHERE series_id = ? AND service = ?`
		)
		.get(t.seriesId, t.service) as
		{ status: Status | null; progress: number; score: number | null } | undefined;
}

function want(
	t: Target,
	w: { progress?: number | null; status?: Status | null; score?: number | null },
	now: number
): void {
	const db = getDb();
	const had = waitingRow(t);
	const progress = w.progress !== undefined ? w.progress : (had?.progress ?? null);
	const status = w.status !== undefined ? w.status : (had?.status ?? null);
	const score = w.score !== undefined ? w.score : (had?.score ?? null);
	if (isAnime(t.kind))
		db.prepare(
			`INSERT INTO season_tracker_sends (series_id, season, part, service, progress, status, score, wanted_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (series_id, season, part, service) DO UPDATE SET progress = excluded.progress,
				status = excluded.status, score = excluded.score, wanted_at = excluded.wanted_at,
				failed_at = NULL, error = NULL`
		).run(t.seriesId, t.season, t.part, t.service, progress, status, score, now);
	else
		db.prepare(
			`INSERT INTO tracker_sends (series_id, service, progress, status, score, wanted_at) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (series_id, service) DO UPDATE SET progress = excluded.progress, status = excluded.status,
				score = excluded.score, wanted_at = excluded.wanted_at, failed_at = NULL, error = NULL`
		).run(t.seriesId, t.service, progress, status, score, now);
}

/**
 * What a target has to send: the highest chapter read here (a comic), or the
 * highest episode watched in the season -- within its part. Both are
 * counted in the entry's own numbering, so part 2's EP. 3 is what a catalogue
 * hears about, not EP. 15.
 */
function reachedFor(t: Target, o: { chapters: number }): number {
	if (!isAnime(t.kind)) return o.chapters;
	const rows = watchedRows(t.seriesId);
	const seasonTop = watchedReached(rows, { season: t.season });
	const within = watchedReached(rows, { season: t.season, from: t.from, to: t.to });
	// The part's own numbering: part 2 starts at 1, not at part 1's last + 1.
	if (within > 0) return within - t.from + 1;
	// A run watched into a later part fills the ones before it: EP. 15 of the
	// design's SAO S4 is part 2's EP. 3, and part 1 completed itself at 12. An
	// episode past the last part's count has nowhere to go and waits -- and if
	// it is the only one watched, nothing is sent for the part it passed.
	if (!t.last && seasonTop >= t.from) return t.to - t.from + 1;
	return 0;
}

/**
 * A chapter (or an episode) of this series was finished here: the furthest
 * one read, to every catalogue that has less. Returns how many sends it
 * queued. An anime queues one per season, and a part's send never overwrites
 * its sibling's: they are separate rows.
 */
export function queueProgress(seriesId: number, now = Date.now()): number {
	// One transaction for every season's send: in the web edition each
	// commit is a write to the tab's storage (c1148).
	return getDb().transaction(() => queueProgressRows(seriesId, now))();
}

function queueProgressRows(seriesId: number, now: number): number {
	const t = targets(seriesId);
	if (!t.length) return 0;
	const read = getDb()
		.prepare(
			`SELECT position FROM entries WHERE series_id = ? AND read_at IS NOT NULL AND shadowed = 0`
		)
		.all(seriesId) as { position: number }[];
	const chapters = chapterReached(read);
	let n = 0;
	for (const target of t) {
		const reached = reachedFor(target, { chapters });
		if (reached <= 0) continue;
		const remote = stateRow(target);
		// The part's last counted episode watched finishes the entry: the
		// last one sends COMPLETED, unless the user has it ON HOLD or
		// DROPPED (`progressToSend`). A season in two parts completes
		// each part on its own count, which is what `reached` is already in.
		const complete = isAnime(target.kind) && reached >= target.to - target.from + 1;
		const r = progressToSend({
			reached,
			remote: remote ? { progress: remote.progress, status: remote.status } : null,
			waiting: waitingRow(target)?.progress ?? null,
			complete
		});
		if (!r) continue;
		want(target, { progress: r.progress, ...(r.status ? { status: r.status } : {}) }, now);
		n += 1;
	}
	return n;
}

/**
 * The TRACKING sheet's edit: status and score, to both
 * catalogues. An anime sets the season it was asked about (`season`, `part`);
 * the others keep their own.
 */
export function editTracking(
	seriesId: number,
	e: { status?: Status; score?: number | null },
	now = Date.now(),
	o: { season?: number; part?: number } = {}
): number {
	const all = targets(seriesId);
	const t =
		o.season === undefined
			? all
			: all.filter((x) => x.season === o.season && x.part === (o.part ?? 1));
	for (const target of t) want(target, { ...e }, now);
	return t.length;
}

async function sendOne(
	t: Target,
	w: { progress: number | null; status: Status | null; score: number | null },
	now: number
): Promise<void> {
	const a = account(t.service);
	if (!a) throw new SignedOut('not signed in');
	if (t.service === 'anilist') {
		await anilistAs(
			a.access_token,
			`mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus, $scoreRaw: Int) {
				SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status, scoreRaw: $scoreRaw) { id }
			}`,
			{
				mediaId: t.mediaId,
				...(w.progress !== null ? { progress: w.progress } : {}),
				...(w.status ? { status: statusTo('anilist', w.status, t.kind) } : {}),
				// Out of 10 here; scoreRaw is AniList's 100, whatever format the user shows.
				...(w.score !== null ? { scoreRaw: Math.round(w.score * 10) } : {})
			}
		);
		return;
	}
	// MAL keeps two lists: an anime entry takes `num_watched_episodes` on
	// `/anime/`, a manga's entry `num_chapters_read` on `/manga/`.
	const anime = isAnime(t.kind);
	const form: Record<string, string> = {};
	if (w.progress !== null)
		form[anime ? 'num_watched_episodes' : 'num_chapters_read'] = String(w.progress);
	if (w.status) form.status = statusTo('mal', w.status, t.kind);
	if (w.score !== null) form.score = String(Math.round(w.score));
	await mal(await malToken(a, now), `/${anime ? 'anime' : 'manga'}/${t.mediaId}/my_list_status`, {
		method: 'PATCH',
		form
	});
}

/** The series with something waiting: both tables, once each. */
function pendingSeries(service?: Service): number[] {
	const db = getDb();
	const rows = db
		.prepare(`SELECT DISTINCT series_id FROM tracker_sends ${service ? 'WHERE service = ?' : ''}`)
		.all(...(service ? [service] : [])) as { series_id: number }[];
	const seasons = db
		.prepare(
			`SELECT DISTINCT series_id FROM season_tracker_sends ${service ? 'WHERE service = ?' : ''}`
		)
		.all(...(service ? [service] : [])) as { series_id: number }[];
	return [...new Set([...rows, ...seasons].map((r) => r.series_id))];
}

/** Drop what waits for a target that no longer exists: a season unlinked, a series hidden. */
function pruneSends(seriesId: number, live: Target[]): void {
	const db = getDb();
	for (const r of db
		.prepare(`SELECT service FROM tracker_sends WHERE series_id = ?`)
		.all(seriesId) as { service: Service }[])
		if (!live.some((t) => !isAnime(t.kind) && t.service === r.service))
			db.prepare(`DELETE FROM tracker_sends WHERE series_id = ? AND service = ?`).run(
				seriesId,
				r.service
			);
	for (const r of db
		.prepare(`SELECT service, season, part FROM season_tracker_sends WHERE series_id = ?`)
		.all(seriesId) as { service: Service; season: number; part: number }[])
		if (
			!live.some(
				(t) =>
					isAnime(t.kind) && t.service === r.service && t.season === r.season && t.part === r.part
			)
		)
			db.prepare(
				`DELETE FROM season_tracker_sends WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
			).run(seriesId, r.season, r.part, r.service);
}

/**
 * Each series' sends, one pass at a time (`inLine`, keyed by series): a pass
 * started while another is out for the same series waits for it, whoever
 * started it (a chapter finished, a rating, TRY AGAIN, the series page's
 * SEND). Two chapters finished quickly then reach the catalogue in order, 5
 * before 6, and the later pass reads the row as the earlier one left it. Per
 * series, not per catalogue: a rating waits behind a chapter's send too.
 * `sendSeries` never calls `sendPending`: it would wait on itself.
 */
const lineOf = (seriesId: number) => `tracking:${seriesId}`;

/**
 * Send what waits: each catalogue its own, one at a time, and one pass at a
 * time for a series (`inLine`). A send that fails stays, with why, for TRY
 * AGAIN or the next chapter read. A season's send is its own row, so one
 * season's failure never holds another's up. A row leaves, or is marked
 * failed, only if it still holds what went (`stillSent`).
 */
export async function sendPending(
	opts: { seriesId?: number; now?: number; season?: number } = {}
): Promise<{ sent: number; failed: number }> {
	const ids = opts.seriesId !== undefined ? [opts.seriesId] : pendingSeries();
	let sent = 0;
	let failed = 0;
	for (const seriesId of ids) {
		const r = await inLine(lineOf(seriesId), () => sendSeries(seriesId, opts));
		sent += r.sent;
		failed += r.failed;
	}
	return { sent, failed };
}

async function sendSeries(
	seriesId: number,
	opts: { now?: number; season?: number }
): Promise<{ sent: number; failed: number }> {
	const db = getDb();
	// Read when its turn comes, not when it was asked: a pass that waited is later.
	const now = opts.now ?? Date.now();
	let sent = 0;
	let failed = 0;
	const live = targets(seriesId);
	pruneSends(seriesId, live);
	for (const target of live) {
		// TRY AGAIN on one season's line sends that season's alone: its
		// line is the one that failed, and another season's wait is its own.
		if (opts.season !== undefined && target.season !== opts.season) continue;
		const w = waitingRow(target);
		if (!w) continue;
		const held = stillSent(w);
		try {
			await sendOne(target, w, now);
			// What went is what the catalogue now holds, so the state says it,
			// whatever the row has been asked for since.
			const had = stateRow(target);
			const row = {
				status: w.status ?? had?.status ?? 'reading',
				score: w.score !== null ? w.score || null : (had?.score ?? null),
				progress: Math.max(w.progress ?? 0, had?.progress ?? 0)
			};
			db.transaction(() => {
				if (isAnime(target.kind)) {
					db.prepare(
						`INSERT INTO season_tracker_state (series_id, season, part, service, status, score, progress, sent_at)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT (series_id, season, part, service) DO UPDATE SET status = excluded.status,
							score = excluded.score, progress = excluded.progress, sent_at = excluded.sent_at`
					).run(
						seriesId,
						target.season,
						target.part,
						target.service,
						row.status,
						row.score,
						row.progress,
						now
					);
					db.prepare(
						`DELETE FROM season_tracker_sends
						WHERE series_id = ? AND season = ? AND part = ? AND service = ? AND ${held.sql}`
					).run(seriesId, target.season, target.part, target.service, ...held.args);
				} else {
					db.prepare(
						`INSERT INTO tracker_state (series_id, service, status, score, progress, sent_at) VALUES (?, ?, ?, ?, ?, ?)
						ON CONFLICT (series_id, service) DO UPDATE SET status = excluded.status, score = excluded.score,
							progress = excluded.progress, sent_at = excluded.sent_at`
					).run(seriesId, target.service, row.status, row.score, row.progress, now);
					db.prepare(
						`DELETE FROM tracker_sends WHERE series_id = ? AND service = ? AND ${held.sql}`
					).run(seriesId, target.service, ...held.args);
				}
			})();
			sent += 1;
		} catch (e) {
			const why =
				e instanceof SignedOut
					? `${SERVICE_NAME[target.service]} SIGN-IN EXPIRED`
					: e instanceof Unreachable
						? `${SERVICE_NAME[target.service]} DID NOT ANSWER`
						: `${SERVICE_NAME[target.service]} REFUSED IT`;
			// A row wanted again since is on its way, not failed.
			if (isAnime(target.kind))
				db.prepare(
					`UPDATE season_tracker_sends SET failed_at = ?, error = ?
					WHERE series_id = ? AND season = ? AND part = ? AND service = ? AND ${held.sql}`
				).run(now, why, seriesId, target.season, target.part, target.service, ...held.args);
			else
				db.prepare(
					`UPDATE tracker_sends SET failed_at = ?, error = ?
					WHERE series_id = ? AND service = ? AND ${held.sql}`
				).run(now, why, seriesId, target.service, ...held.args);
			failed += 1;
		}
	}
	return { sent, failed };
}

/**
 * A rating set here is the score both catalogues get (one number, out
 * of 10 on every side). 0, unrated, clears the score. Same rules as any send:
 * never a hidden series, never through a cover-only link.
 *
 * An anime sends it to the season being watched only: a series has one
 * rating and four entries, and sending it to all of them would overwrite the
 * scores the user gave earlier seasons.
 */
export async function afterRating(seriesIds: number[], rating: number): Promise<void> {
	for (const id of seriesIds) {
		const where = ratingPart(id);
		if (editTracking(id, { score: rating }, Date.now(), where) > 0)
			await sendPending({ seriesId: id });
	}
}

/** The season, and the part of it, a rating and the sheet's edit go to: the one being watched. */
export function ratingPart(seriesId: number): { season?: number; part?: number } {
	const view = seriesSeasons(seriesId);
	if (!view) return {};
	const sv = view.seasons.find((s) => s.season === view.open) ?? view.seasons[0];
	if (!sv) return {};
	// The open season's own highest watched episode decides the part: season 1
	// finished at 24 says nothing about season 2's half.
	const watched = watchedReached(watchedRows(seriesId), { season: sv.season });
	const part = sv.parts.find((p) => watched >= p.from && watched <= p.to);
	return { season: sv.season, part: part?.part ?? sv.parts[0]?.part ?? 1 };
}

/**
 * After a chapter is finished or marked read: queue, then send, off the
 * request. Ranobe hears of it too, for the novels and comics it tracks
 * (doc/RANOBE.md); a comic's progress still goes to AniList as well.
 */
export function afterReading(seriesId: number): void {
	ranobe.afterReading(seriesId);
	if (queueProgress(seriesId) > 0)
		void sendPending({ seriesId }).catch((e: unknown) =>
			console.error('tsundoku: sending progress failed:', e)
		);
}

// ---- what the screens show ------------------------------------------------------------------

export type Tracking = {
	facts: TrackFacts[];
	/** Hidden: nothing is sent (Series Link 1s). */
	hidden: boolean;
	/** Its source is NEVER TRACKED: nothing is sent, from anywhere. */
	neverTracked: boolean;
	/** Cover-only link: never tracked. */
	coverOnly: boolean;
	/** AniList and MAL take this kind's progress (`catalogueTracks`): false for a novel. */
	catalogueTracks: boolean;
	links: { service: Service; mediaId: number }[];
	/** An anime: one entry per season, the open one first in `openSeason`. */
	seasons?: SeasonTrack[];
	openSeason?: number;
};

/** One season's part of the TRACKING row: its link, its facts, and its parts. */
export type SeasonTrack = {
	season: number;
	from: number;
	to: number;
	count: number;
	aired: number;
	watched: number;
	/** The part being watched. */
	part: number;
	parts: { part: number; from: number; to: number }[];
	/** Part 1's link, which is the season's line. */
	link: SeasonLink | null;
	facts: SeasonFact[];
	/** The other part's own word, when the season has two. */
	other: SeasonTrackFacts['other'];
	/** An episode past every part's count. */
	waits: SeasonTrackFacts['waits'];
	hidden: boolean;
	coverOnly: boolean;
	wrongKind: boolean;
};

/**
 * `series_links` keeps meaning what it meant for a comic (one entry for the
 * series). An anime answers per season: the row's own `facts` are the
 * open season's, and `seasons` carries every one of them, which is what the
 * panel draws its lines from.
 */
export function trackingOf(seriesId: number): Tracking | null {
	const db = getDb();
	const r = db
		.prepare(
			`SELECT s.kind, ${HIDDEN_SQL} AS hidden, ${sourceFlagSql('neverTracked')} AS neverTracked,
				l.anilist_id, l.mal_id, l.format
			FROM series s JOIN roots r ON r.id = s.root_id LEFT JOIN series_links l ON l.series_id = s.id WHERE s.id = ?`
		)
		.get(seriesId) as
		| {
				kind: Kind;
				hidden: number;
				neverTracked: number;
				anilist_id: number | null;
				mal_id: number | null;
				format: string | null;
		  }
		| undefined;
	if (!r) return null;
	if (isAnime(r.kind)) {
		const seasons = seasonsTracking(seriesId, !!r.hidden);
		const open = seriesSeasons(seriesId)?.open ?? 0;
		const at = seasons.find((s) => s.season === open) ?? seasons[0] ?? null;
		return {
			facts: at?.facts ?? [],
			hidden: !!r.hidden,
			neverTracked: r.neverTracked === 1,
			coverOnly: !!at?.coverOnly,
			catalogueTracks: true,
			links: factsLinks(at?.facts ?? [], at?.link ?? null),
			seasons,
			openSeason: open
		};
	}
	const facts = SERVICES.map((service): TrackFacts => {
		const st = db
			.prepare(
				`SELECT status, progress, score, read_at, sent_at FROM tracker_state WHERE series_id = ? AND service = ?`
			)
			.get(seriesId, service) as
			| {
					status: Status | null;
					progress: number;
					score: number | null;
					read_at: number | null;
					sent_at: number | null;
			  }
			| undefined;
		const w = db
			.prepare(
				`SELECT progress, failed_at, error FROM tracker_sends WHERE series_id = ? AND service = ?`
			)
			.get(seriesId, service) as
			{ progress: number | null; failed_at: number | null; error: string | null } | undefined;
		return {
			service,
			signedIn: !!account(service),
			linked: service === 'anilist' ? !!r.anilist_id : !!r.mal_id,
			// Known from reading the list, or from sending to it.
			state: st ? { status: st.status, progress: st.progress, score: st.score } : null,
			waiting: w ? { progress: w.progress, failedAt: w.failed_at, error: w.error } : null,
			sentAt: st?.sent_at ?? null
		};
	});
	return {
		facts,
		hidden: !!r.hidden,
		neverTracked: r.neverTracked === 1,
		coverOnly: coverOnly(r.kind, r.format ?? ''),
		catalogueTracks: catalogueTracks(r.kind),
		links: [
			...(r.anilist_id ? [{ service: 'anilist' as const, mediaId: r.anilist_id }] : []),
			...(r.mal_id ? [{ service: 'mal' as const, mediaId: r.mal_id }] : [])
		]
	};
}

/** The ids the sheet's OPEN cells use, from a season's link. */
function factsLinks(
	facts: SeasonFact[],
	link: SeasonLink | null
): { service: Service; mediaId: number }[] {
	return facts
		.filter((f) => f.linked)
		.map((f) => ({
			service: f.service,
			mediaId: (f.service === 'anilist' ? link?.anilistId : link?.malId) ?? 0
		}))
		.filter((l) => l.mediaId > 0);
}

/** Every season's line, for the panel and the sheet: one per season, its parts folded in. */
function seasonsTracking(seriesId: number, hidden: boolean): SeasonTrack[] {
	const view = seriesSeasons(seriesId);
	if (!view) return [];
	const db = getDb();
	const entries = watchedRows(seriesId);
	const of = (season: number, from?: number, to?: number) =>
		watchedReached(entries, { season, from, to });
	return view.seasons.map((sv) => {
		const watchedAll = of(sv.season);
		const parts = sv.parts;
		const at = parts.find((p) => watchedAll >= p.from && watchedAll <= p.to) ??
			parts[0] ?? { part: 1, from: 1, to: sv.aired };
		const facts: SeasonFact[] = SERVICES.map((service): SeasonFact => {
			const l = parts.find((p) => p.part === at.part)?.link ?? null;
			const mediaId = service === 'anilist' ? l?.anilistId : l?.malId;
			const st = l
				? (db
						.prepare(
							`SELECT status, progress, score, read_at, sent_at FROM season_tracker_state
							WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
						)
						.get(seriesId, sv.season, at.part, service) as
						| {
								status: Status | null;
								progress: number;
								score: number | null;
								read_at: number | null;
								sent_at: number | null;
						  }
						| undefined)
				: undefined;
			const w = l
				? (db
						.prepare(
							`SELECT progress, failed_at, error FROM season_tracker_sends
							WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
						)
						.get(seriesId, sv.season, at.part, service) as
						{ progress: number | null; failed_at: number | null; error: string | null } | undefined)
				: undefined;
			return {
				service,
				part: at.part,
				of: l?.episodes ?? at.to,
				signedIn: !!account(service),
				linked: !!mediaId,
				state: st ? { status: st.status, progress: st.progress, score: st.score } : null,
				waiting: w ? { progress: w.progress, failedAt: w.failed_at, error: w.error } : null,
				sentAt: st?.sent_at ?? null
			};
		});
		const otherPart = parts.find((p) => p.part !== at.part) ?? null;
		const otherLink = otherPart?.link ?? null;
		// The other part's word, by the line's own rule: the first of its
		// linked lists that is signed in. A signed-out list keeps what it last
		// said (`signOut`), so AniList first would show a stale word beside MAL's.
		const otherSt = otherPart
			? listState(
					SERVICES.map((service) => ({
						service,
						signedIn: !!account(service),
						linked: !!(service === 'anilist' ? otherLink?.anilistId : otherLink?.malId),
						state:
							(db
								.prepare(
									`SELECT status, progress, score FROM season_tracker_state
									WHERE series_id = ? AND season = ? AND part = ? AND service = ?`
								)
								.get(seriesId, sv.season, otherPart.part, service) as
								{ status: Status | null; progress: number; score: number | null } | undefined) ??
							null,
						waiting: null,
						sentAt: null
					}))
				)
			: null;
		const last = parts[parts.length - 1];
		const service = facts.find((f) => f.service === 'anilist')?.linked ? 'anilist' : 'mal';
		return {
			season: sv.season,
			from: sv.from,
			to: sv.to,
			count: sv.count,
			aired: sv.aired,
			watched: sv.watched,
			part: at.part,
			parts: parts.map((p) => ({ part: p.part, from: p.from, to: p.to })),
			link: sv.link,
			facts,
			other:
				otherPart && otherLink
					? {
							part: otherPart.part,
							state: otherSt?.status ?? null,
							progress: otherSt?.progress ?? 0,
							of: otherLink.episodes ?? otherPart.to
						}
					: null,
			waits: last && watchedAll > last.to ? { episode: watchedAll, of: last.to, service } : null,
			hidden,
			coverOnly: !!sv.link && coverOnly('anime', sv.link.format ?? ''),
			wrongKind: !!sv.link && wrongKind('anime', sv.link.format ?? '')
		};
	});
}

export type AccountView = {
	service: Service;
	/** Whether SIGN IN is offered here at all (`signIn` is not null). */
	configured: boolean;
	/** How it signs in here: the install's own app, the build's public one, or not at all. */
	signIn: 'server' | 'public' | null;
	userName: string | null;
	listReadAt: number | null;
	/** A year's AniList token: when it runs out. */
	expiresAt: number | null;
	failed: { count: number; at: number | null; error: string | null };
	waiting: number;
	/** MAL links from Mihon: shown, but nothing sent until signed in. */
	linked: number;
};

/**
 * SETTINGS' CATALOGUES rows (Catalogue Links 1u, 1v). `origin` is the one
 * the page is on: a public app may be registered for some origins only.
 */
export function accounts(origin = ownOrigin()): AccountView[] {
	const db = getDb();
	return SERVICES.map((service) => {
		const a = account(service);
		// A series' sends and an anime's season sends are one account's
		// queue: TRY AGAIN retries both, so the count says both.
		const SENDS = `(SELECT service, failed_at, error FROM tracker_sends
			UNION ALL SELECT service, failed_at, error FROM season_tracker_sends)`;
		const f = db
			.prepare(
				`SELECT COUNT(*) AS n, MAX(failed_at) AS at, (SELECT error FROM ${SENDS} WHERE service = ? AND failed_at IS NOT NULL ORDER BY failed_at DESC LIMIT 1) AS error
				FROM ${SENDS} WHERE service = ? AND failed_at IS NOT NULL`
			)
			.get(service, service) as { n: number; at: number | null; error: string | null };
		const waiting = (
			db
				.prepare(`SELECT COUNT(*) AS n FROM ${SENDS} WHERE service = ? AND failed_at IS NULL`)
				.get(service) as {
				n: number;
			}
		).n;
		const linked = (
			db
				.prepare(
					`SELECT COUNT(*) AS n FROM (
						SELECT series_id FROM series_links WHERE ${service === 'anilist' ? 'anilist_id' : 'mal_id'} IS NOT NULL
						UNION
						SELECT series_id FROM series_season_links WHERE ${service === 'anilist' ? 'anilist_id' : 'mal_id'} IS NOT NULL
					)`
				)
				.get() as { n: number }
		).n;
		return {
			service,
			configured: signInWay(service, origin) !== null,
			signIn: signInWay(service, origin),
			userName: a?.user_name ?? null,
			listReadAt: a?.list_read_at ?? null,
			expiresAt: a?.expires_at ?? null,
			failed: { count: f.n, at: f.at, error: f.error },
			waiting,
			linked
		};
	});
}

/** TRY AGAIN, on SETTINGS: every send that failed, for one catalogue. */
export async function retry(service: Service): Promise<{ sent: number; failed: number }> {
	const db = getDb();
	db.prepare(`UPDATE tracker_sends SET failed_at = NULL, error = NULL WHERE service = ?`).run(
		service
	);
	db.prepare(
		`UPDATE season_tracker_sends SET failed_at = NULL, error = NULL WHERE service = ?`
	).run(service);
	let sent = 0;
	let failed = 0;
	for (const id of pendingSeries(service)) {
		const r = await sendPending({ seriesId: id });
		sent += r.sent;
		failed += r.failed;
	}
	return { sent, failed };
}
