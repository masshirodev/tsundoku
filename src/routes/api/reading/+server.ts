import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isIncognito, isRevealed } from '$lib/server/prefs';
import { readableEntry, recordReading } from '$lib/server/series';
import { afterReading } from '$lib/server/tracking';
import { sendProgress } from '$lib/server/opds/progress';

const KINDS = new Set(['open', 'page', 'finish', 'close']);
/** A device's id for an event: short, and nothing a log or a URL has to escape. */
const EVENT_ID = /^[0-9a-z-]{1,64}$/;

/**
 * The reader's one progress call (doc/READING-LOG.md): open, page, finish,
 * close. Built ahead of the reader so the incognito guarantee lives here, on
 * the server, rather than in whichever reader code remembers to check.
 *
 * While incognito the event is dropped before it reaches the log -- never
 * written, not written and hidden -- and the answer says so, so the reader
 * can show NOT SAVED from the server's word rather than its own guess.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const seriesId = Number(body?.seriesId);
	const entryId = Number(body?.entryId);
	const kind = String(body?.kind ?? '');
	const page = body?.page == null ? undefined : Number(body.page);
	const durationMs = body?.durationMs == null ? undefined : Number(body.durationMs);
	// Text (doc/TEXT-READER.md): `page` is the paragraph, `offset` the
	// character in it, `total` how many paragraphs the entry has. The
	// vertical strip (doc/READER.md): `offset` is how far down page `page`
	// the reading line is, in ten-thousandths, with the page in it
	// (`storedPlace`, strip-place.ts).
	const offset = body?.offset == null ? undefined : Number(body.offset);
	const total = body?.total == null ? undefined : Number(body.total);
	// An episode (doc/ANIME.md): `page` is seconds into it, `length` how long it is.
	const lengthS = body?.length == null ? undefined : Number(body.length);
	// The device's own id for the event (doc/READING-LOG.md): one sent twice
	// (two tabs, an answer lost) is recorded once. An older client sends none.
	const clientId = body?.id == null ? undefined : body.id;
	// Read offline and sent later: the event keeps the time it happened, so
	// history puts it on the right day. Never in the future, never older than
	// a month (doc/OFFLINE.md).
	const now = Date.now();
	const at =
		body?.at == null || !Number.isFinite(Number(body.at))
			? now
			: Math.min(now, Math.max(now - 30 * 24 * 3600_000, Number(body.at)));
	if (
		!Number.isInteger(seriesId) ||
		!Number.isInteger(entryId) ||
		!KINDS.has(kind) ||
		(page !== undefined && (!Number.isInteger(page) || page < 0)) ||
		(durationMs !== undefined && !Number.isFinite(durationMs)) ||
		(offset !== undefined && (!Number.isInteger(offset) || offset < 0)) ||
		(total !== undefined && (!Number.isInteger(total) || total < 1)) ||
		(lengthS !== undefined && (!Number.isFinite(lengthS) || lengthS <= 0 || lengthS > 86_400)) ||
		(clientId !== undefined && (typeof clientId !== 'string' || !EVENT_ID.test(clientId)))
	) {
		error(400, 'bad reading event');
	}
	// A hidden series can only be read while reveal is on: the same 404 as
	// one that doesn't exist.
	if (!readableEntry(seriesId, entryId, isRevealed(cookies))) error(404, 'not found');

	if (isIncognito(cookies)) return json({ saved: false });
	const recorded = recordReading({
		seriesId,
		entryId,
		kind: kind as 'open' | 'page' | 'finish' | 'close',
		page,
		offset,
		total,
		durationMs,
		lengthS,
		now: at,
		clientId: clientId as string | undefined
	});
	// A repeat (sent twice from one device) was recorded the first time: it
	// sends nothing on again, and still answers that it is saved, so the
	// device lets go of it; `repeat` tells its queue nothing changed here.
	if (!recorded) return json({ saved: true, repeat: true });
	// A chapter finished moves the catalogues forward (doc/TRACKING.md). Incognito
	// never gets here: nothing recorded, nothing sent.
	if (kind === 'finish') afterReading(seriesId);
	// A server's book tells that server where the reader is (doc/OPDS.md,
	// "Progress sent back"), on its own time: the answer never waits for it.
	sendProgress({ entryId, kind: kind as 'open' | 'page' | 'finish' | 'close', page, at });
	return json({ saved: true });
};
