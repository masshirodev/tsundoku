import { getDb } from '../db.ts';
import { manifestPages, pseAddress } from '../../opds/feed.ts';
import { imageType } from '../engine/protocol.ts';
import { askServer, ServerAway } from './client.ts';
import { keptAddress, liveAddress } from './servers.ts';
import { opdsBook, type OpdsBook } from './library.ts';

/**
 * A server's book read page by page (doc/OPDS.md, "Reading"): OPDS-PSE's
 * pages in 1.2, a DiViNa manifest's in 2.0. Like a source's chapter read
 * online (doc/READING-ONLINE.md, "Manga online"), nothing is written: each
 * page passes through on its way to the reader, and the manifest's version
 * starts `online-`, so the page route never lets one be kept.
 *
 * A book whose server only sends files is not read here: it is downloaded
 * first (keep.ts), and then read as any file is.
 */

/** Whether this entry reads page by page from a server added here: no file, pages streamed. */
export function opdsReadsOnline(entryId: number, db = getDb()): boolean {
	const b = opdsBook(entryId, db);
	return !!b && !b.available && b.stream !== '' && b.server !== null;
}

const KEEP_MS = 10 * 60 * 1000;
const lists = new Map<number, { at: number; pages: string[] }>();

/** A 2.0 book's page addresses, from its manifest, kept ten minutes. */
async function manifestOf(b: OpdsBook, fresh = false): Promise<string[]> {
	const kept = lists.get(b.entryId);
	if (!fresh && kept && Date.now() - kept.at < KEEP_MS) return kept.pages;
	const res = await askServer(b.server!, b.pagesHref, {
		accept: 'application/divina+json, application/webpub+json, application/json;q=0.9'
	});
	if (!res.ok) throw new ServerAway(`${b.server!.name} answered ${res.status}`);
	const live = liveAddress(b.server!, b.pagesHref);
	const pages = manifestPages(await res.json(), res.url || live).map((p) =>
		keptAddress(b.server!, p)
	);
	lists.delete(b.entryId);
	lists.set(b.entryId, { at: Date.now(), pages });
	if (lists.size > 100) lists.delete(lists.keys().next().value!);
	if (pages.length !== b.pageCount)
		getDb()
			.prepare(`UPDATE opds_books SET page_count = ? WHERE entry_id = ?`)
			.run(pages.length, b.entryId);
	return pages;
}

function bookOrThrow(entryId: number): OpdsBook {
	const b = opdsBook(entryId);
	if (!b?.server) throw new ServerAway('no server holding this book is added');
	return b;
}

/** The book's pages, sizes unknown until each arrives, as a source's online chapter. */
export async function opdsManifest(entryId: number) {
	const b = bookOrThrow(entryId);
	const count = b.stream === 'manifest' ? (await manifestOf(b)).length : (b.pageCount ?? 0);
	if (count !== 0)
		getDb()
			.prepare(`UPDATE entries SET page_count = ? WHERE id = ? AND page_count != ?`)
			.run(count, entryId, count);
	return {
		entryId,
		version: `online-opds-${b.server!.id}`,
		pages: Array.from({ length: count }, () => ({ w: 0, h: 0 })),
		online: true as const
	};
}

/** Page `index` (from 0), asked of the server. A manifest gone stale is read again once. */
export async function opdsPage(
	entryId: number,
	index: number
): Promise<{ body: Buffer; type: string; size: number } | null> {
	const b = bookOrThrow(entryId);
	for (const fresh of [false, true]) {
		let href: string | undefined;
		if (b.stream === 'pse') {
			if (index >= (b.pageCount ?? 0)) return null;
			href = pseAddress(b.pagesHref, index);
		} else {
			href = (await manifestOf(b, fresh))[index];
			if (!href) return null;
		}
		const res = await askServer(b.server!, href, { accept: 'image/*', timeoutMs: 60_000 });
		if (res.ok) {
			const bytes = new Uint8Array(await res.arrayBuffer());
			// Kavita types every page image/jpeg whatever it is: the bytes say.
			const type = imageType(bytes);
			if (!type) throw new ServerAway(`${b.server!.name} sent something that is not a picture`);
			return {
				body: Buffer.from(bytes),
				type: `image/${type === 'jpg' ? 'jpeg' : type}`,
				size: bytes.length
			};
		}
		await res.body?.cancel().catch(() => {});
		if (b.stream === 'pse' || fresh)
			throw new ServerAway(`${b.server!.name} answered ${res.status}`);
	}
	return null;
}

/** For tests: forget every kept manifest. */
export const forgetOpdsPages = () => lists.clear();
