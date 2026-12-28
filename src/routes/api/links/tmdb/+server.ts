import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { seriesAccess } from '$lib/server/catalogue';
import { catalogueConfigured } from '$lib/server/catalogues';
import { NoTmdbKey } from '$lib/server/tmdb';
import { refreshCovers } from '$lib/server/covers';
import { refreshEntry } from '$lib/server/tmdb-surround';
import { RELINKED, SeasonUndoRefused } from '$lib/server/season-links';
import {
	parseTmdbClaim,
	parseTmdbSearchClaim,
	tmdbFacts,
	tmdbLinkFromReview,
	tmdbNoneFromReview,
	tmdbPastedCandidate,
	tmdbReviewItem,
	tmdbSearchAgain,
	tmdbUndoLast,
	tmdbUndoSearch,
	tmdbUnlinkFromReview
} from '$lib/server/tmdb-links';
import { parseTmdbUrl } from '$lib/library/tmdb';

type Body = {
	series?: number;
	/** LINK: a TMDB id the review offered, or a pasted one (`pasted`). */
	link?: number | string;
	pasted?: boolean;
	none?: boolean;
	skip?: boolean;
	search?: string;
	/** PASTE A LINK: read as one candidate; nothing is linked yet. */
	paste?: string;
	unlink?: boolean;
	undo?: 'link' | 'none' | 'search' | 'unlink';
	/**
	 * An UNDO's claim, as its act's answer named it (doc/UNDO.md): LINK's
	 * `{ tmdbId, linkedAt }`, NONE OF THESE's and UNLINK's
	 * `{ decision, decidedAt }`, SEARCH AGAIN's `{ searchedAt }`.
	 */
	claim?: unknown;
};

/**
 * The review's decisions for TMDB (doc/LINKS.md, "TMDB links"), as
 * /api/links is AniList's and /api/links/ranobe Ranobe's, in Ranobe's body
 * shape so the page posts one way for both. Hidden means hidden: a hidden
 * series is a 404 while reveal is off, and never searched with it on, only
 * read by a pasted link's id. No key is 409, never a failure: the page never
 * offers a TMDB decision without one.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	if (!catalogueConfigured('tmdb')) error(409, 'no TMDB key');
	const b = (await request.json().catch(() => null)) as Body | null;
	const seriesId = Number(b?.series);
	if (!b || !Number.isInteger(seriesId)) error(400, 'which series');
	const access = seriesAccess(seriesId, isRevealed(cookies));
	if (!access) error(404, 'not found');
	if (!tmdbReviewItem(seriesId)) error(404, 'not a film or a show');
	// As AniList's LINK does: a film with no cover of its own takes the poster now.
	// `remote`: LINK may fetch the poster; UNDO only falls back to what is already here.
	const recover = (remote: boolean) =>
		void refreshCovers({ ids: [seriesId], remote }).catch(() => undefined);

	try {
		// Each UNDO takes back only what its act wrote, as its answer's claim
		// names it: linked, decided or searched again since (another tab, the
		// pass), or no claim, is refused with a 409 in RELINKED's words, and stands.
		if (b.undo === 'search') {
			const at = parseTmdbSearchClaim(b.claim);
			if (at === null) error(409, RELINKED);
			return json({ ok: tmdbUndoSearch(seriesId, at) });
		}
		if (b.undo) {
			const claim = parseTmdbClaim(b.claim);
			if (!claim) error(409, RELINKED);
			const ok = tmdbUndoLast(seriesId, claim);
			// The poster a link brought, or took away, is the cover's question again.
			if (ok) recover(false);
			return json({ ok });
		}
		// Each act's own moment, which its UNDO names it by.
		const now = Date.now();
		if (b.unlink) {
			tmdbUnlinkFromReview(seriesId, now);
			return json({ ok: true, claim: { decision: 'unlinked', decidedAt: now } });
		}
		if (b.none) {
			tmdbNoneFromReview(seriesId, now);
			return json({ ok: true, claim: { decision: 'none', decidedAt: now } });
		}
		// SKIP is this visit's queue order alone: TMDB's pass keeps no skip to write.
		if (b.skip) return json({ ok: true });
		if (typeof b.search === 'string') {
			if (access.hidden) error(409, 'hidden series are never searched');
			const found = await tmdbSearchAgain(seriesId, b.search, now);
			// The page's shape for a search that ran: TMDB's never waits for a pass.
			return json({
				outcome: 'found',
				found,
				item: tmdbReviewItem(seriesId),
				claim: { searchedAt: now }
			});
		}
		if (typeof b.paste === 'string') {
			const ref = parseTmdbUrl(b.paste);
			if (!ref) error(400, 'not a TMDB link');
			const c = await tmdbPastedCandidate(seriesId, ref);
			if (!c) error(404, 'no such TMDB entry');
			return json({ candidate: c });
		}
		if (b.link !== undefined) {
			const id = Number(b.link);
			if (!Number.isSafeInteger(id) || id <= 0) error(400, 'which entry');
			const title = await tmdbLinkFromReview(seriesId, id, b.pasted ? 'pasted' : 'review', now);
			recover(true);
			// Its seasons or collection now, not at the next tick: by id, never a title.
			const t = tmdbFacts(seriesId);
			const what =
				t?.media === 'tv'
					? { media: 'tv' as const, id: t.id }
					: t?.collection
						? { media: 'collection' as const, id: t.collection.id }
						: null;
			if (what) void refreshEntry(what).catch(() => undefined);
			return json({
				ok: true,
				title,
				siblings: [],
				items: [],
				claim: { tmdbId: id, linkedAt: now }
			});
		}
	} catch (e) {
		if (e instanceof SeasonUndoRefused) error(409, e.message);
		if (e instanceof NoTmdbKey) error(409, 'no TMDB key');
		// A network failure or TMDB's 5xx: the page says TMDB DID NOT ANSWER.
		if (e instanceof TypeError || (e instanceof Error && /^TMDB answered 5/.test(e.message)))
			error(503, 'TMDB unreachable');
		if (e instanceof Error && /no such TMDB entry|wrong kind/.test(e.message))
			error(422, e.message);
		throw e;
	}
	error(400, 'what to do');
};
