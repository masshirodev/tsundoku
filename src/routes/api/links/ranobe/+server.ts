import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isRevealed } from '$lib/server/prefs';
import { Unreachable, parseSearchClaim, type SearchClaim } from '$lib/server/catalogue';
import { seriesAccess } from '$lib/server/catalogue';
import { RELINKED, SeasonUndoRefused } from '$lib/server/season-links';
import { Refused, configured, readWork, unlinkSeries } from '$lib/server/ranobe';
import {
	NotACandidate,
	asReviewCandidate,
	linkFromReview,
	linkMany,
	notOnRanobe,
	parseRanobeLinkClaim,
	ranobeItem,
	retryRanobe,
	searchAgain,
	searchableOnRanobe,
	skip,
	undoLink,
	undoMany,
	undoNone,
	undoSearch
} from '$lib/server/ranobe-review';
import { parseRanobeUrl } from '$lib/library/ranobe';
import { CannotSuggest, suggestWork, withdrawWork } from '$lib/server/ranobe-suggest';

type Body = {
	series?: number;
	/** LINK: a work the review offered, or a pasted one (`pasted`). */
	link?: string;
	pasted?: boolean;
	/** LINK N MORE (1b): these series, to `work`. */
	many?: number[];
	work?: string;
	none?: boolean;
	skip?: boolean;
	search?: string;
	/** PASTE A LINK: read as one candidate; nothing is linked yet. */
	paste?: string;
	unlink?: boolean;
	retry?: boolean;
	/** SUGGEST TO RANOBE: the EPUB's work and authors, as a bundle that waits for a person. */
	suggest?: boolean;
	undo?: 'link' | 'none' | 'search' | 'many' | 'suggest';
	/**
	 * An UNDO's claim, as its act's answer named it (doc/UNDO.md): LINK's and
	 * LINK N MORE's `{ work, linkedAt }`, NOT ON RANOBE's `{ at }`, SEARCH
	 * AGAIN's `{ searchedAt }` or `{ queued }`.
	 */
	claim?: unknown;
};

/** NOT ON RANOBE's claim: the moment it wrote; anything else is none. */
const decisionClaim = (raw: unknown): number | null => {
	const at = (raw as { at?: unknown } | null)?.at;
	return Number.isSafeInteger(at) ? (at as number) : null;
};

/**
 * The review's decisions for Ranobe (doc/RANOBE.md, "The review"), as
 * /api/links is AniList's. Hidden means hidden: a hidden series is a 404
 * while reveal is off, and never searched with it on -- only a pasted link,
 * which reads nothing but the work's id.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	if (!configured()) error(409, 'no RANOBE_TOKEN');
	const b = (await request.json().catch(() => null)) as Body | null;
	const seriesId = Number(b?.series);
	if (!b || !Number.isInteger(seriesId)) error(400, 'which series');
	const access = seriesAccess(seriesId, isRevealed(cookies));
	if (!access) error(404, 'not found');

	try {
		if (b.retry) {
			await retryRanobe(seriesId);
			return json({ ok: true });
		}
		// Each UNDO takes back only what its act wrote, as its answer's claim
		// names it: acted on again since (another tab, a pass), or no claim,
		// is refused with a 409 in RELINKED's words, and stands.
		if (b.undo === 'link') {
			const claim = parseRanobeLinkClaim(b.claim);
			if (!claim) error(409, RELINKED);
			return json({ ok: undoLink(seriesId, claim) });
		}
		if (b.undo === 'many') {
			const claim = parseRanobeLinkClaim(b.claim);
			if (!claim) error(409, RELINKED);
			const r = undoMany((b.many ?? []).filter(Number.isInteger), claim);
			// None of them linked any more: nothing to take back.
			return json({ ok: r.undone.length > 0, ...r });
		}
		if (b.undo === 'none') {
			const at = decisionClaim(b.claim);
			if (at === null) error(409, RELINKED);
			return json({ ok: undoNone(seriesId, at) });
		}
		if (b.undo === 'suggest') return json({ ok: await withdrawWork(seriesId) });
		if (b.suggest) {
			if (!searchableOnRanobe(seriesId)) error(409, 'hidden series are never suggested');
			const r = await suggestWork(seriesId);
			return json({ ...r, item: ranobeItem(seriesId) });
		}
		if (b.undo === 'search') {
			const claim = parseSearchClaim(b.claim);
			if (!claim) error(409, RELINKED);
			return json({ ok: undoSearch(seriesId, claim) });
		}
		if (b.unlink) {
			unlinkSeries(seriesId);
			return json({ ok: true });
		}
		if (b.none) {
			// The decision's own moment, which its UNDO names it by.
			const at = Date.now();
			notOnRanobe(seriesId, at);
			return json({ ok: true, claim: { at } });
		}
		if (b.skip) {
			skip(seriesId);
			return json({ ok: true });
		}
		if (typeof b.search === 'string') {
			if (!searchableOnRanobe(seriesId)) error(409, 'hidden series are never searched');
			const now = Date.now();
			const r = await searchAgain(seriesId, b.search, now);
			const claim: SearchClaim =
				r.outcome === 'found' ? { searchedAt: now } : { queued: b.search.trim() };
			return json({ ...r, item: ranobeItem(seriesId), claim });
		}
		if (typeof b.paste === 'string') {
			const ref = parseRanobeUrl(b.paste);
			if (!ref) error(400, 'not a Ranobe work link');
			const item = ranobeItem(seriesId);
			if (!item) error(404, 'not found');
			const c = await readWork(ref);
			if (!c) error(404, 'no such work');
			return json({ candidate: asReviewCandidate(item, c) });
		}
		if (Array.isArray(b.many) && typeof b.work === 'string') {
			const linkedAt = Date.now();
			const linked = linkMany(b.many.filter(Number.isInteger), b.work, linkedAt);
			return json({ ok: true, linked, claim: { work: b.work, linkedAt } });
		}
		if (typeof b.link === 'string') {
			const linkedAt = Date.now();
			const r = await linkFromReview(seriesId, b.link, b.pasted ? 'pasted' : 'review', linkedAt);
			// A hidden series never offers its siblings: nothing about it leaves the page.
			const siblings = access.hidden ? [] : r.siblings;
			// Each sibling as the review now draws it: the work first, chosen just now (1c).
			const items = siblings.map((x) => ranobeItem(x.seriesId)).filter((x) => x !== null);
			return json({
				ok: true,
				title: r.title,
				siblings,
				items,
				claim: { work: b.link, linkedAt }
			});
		}
	} catch (e) {
		if (e instanceof SeasonUndoRefused) error(409, e.message);
		if (e instanceof Unreachable) error(503, 'Ranobe unreachable');
		if (e instanceof NotACandidate) error(409, 'not a candidate');
		if (e instanceof CannotSuggest) error(409, e.message);
		// Ranobe answered, and said no: not the workstation's silence (the page says which).
		if (e instanceof Refused) {
			console.error(`tsundoku: Ranobe refused (${e.status} ${e.code}):`, JSON.stringify(e.details));
			error(422, `Ranobe refused it: ${e.code}`);
		}
		throw e;
	}
	error(400, 'what to do');
};
