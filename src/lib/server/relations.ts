import type Database from 'better-sqlite3';
import { getDb } from './db.ts';
import { libraryWhere } from './visibility.ts';
import { kindFacts } from '../library/kinds.ts';
import { candidateKind, sameKind } from '../library/catalogue.ts';
import type { Kind } from '../library/types.ts';
import {
	HOPS,
	formFacts,
	formNodes,
	relTitle,
	seasonsAround,
	walkSeasons,
	type RelGraph,
	type RelNode,
	type SeasonsAround,
	type WalkFrom
} from '../library/seasons-around.ts';

/**
 * An anime's AniList relation graph, cached (doc/LINKS.md, "The
 * relation cache"; migration 73, `series_relations`). The link pass fills it
 * (`refreshRelations`, from `refreshLinks` and the background fill in
 * catalogue.ts and relations-fill.ts); the series screen reads it
 * (`seasonsAroundOf`) and never waits on AniList.
 *
 * Imports are relative and extension-ful: catalogue.ts is reached from
 * `scripts/` (tests/strip-types-db.spec.ts). Nothing here imports catalogue.ts,
 * which imports this: the pass hands in its own `ask`.
 */

/** One AniList request, as catalogue.ts' `anilistPublic` makes it: data, or a throw. */
export type Ask = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

/** A graph older than this is asked for again: a sequel announced, a season airing. */
export const RELATIONS_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How long the background fill leaves a series whose last ask failed (doc/LINKS.md,
 * "How the cache fills"). A series whose walk failed stays due
 * (`relationsStale`), so without this the fill would ask it every tick. A
 * link AniList answered nothing for (a comic's own entry, an anime's first or
 * last season) is recorded instead and waits `RELATIONS_STALE_MS`
 * (`refreshComics`, `refreshRelations`); an ask that threw, or a walk that
 * failed further on, waits this. A link made since the failed ask is another
 * question, and is not kept waiting (`waitsItsTurn`).
 */
export const RELATIONS_RETRY_MS = 24 * 60 * 60 * 1000;
/** Rounds of requests one walk may take: back and forward each step once a round. */
const MAX_ROUNDS = HOPS + 2;
/** Series a pass asks at most: this many anime, and this many comics and novels beside them. */
export const RELATIONS_PER_PASS = 10;
/**
 * The most requests one pass can make when each anime has `seasons` linked
 * seasons: a walk's rounds, each anime's first round re-asked singly if voided
 * (`askAlone`), and the comics' one request re-asked singly if voided. The
 * reasoning is relations-fill.ts' doc comment.
 */
export const worstPassRequests = (seasons: number) =>
	RELATIONS_PER_PASS * (MAX_ROUNDS + seasons) + 1 + RELATIONS_PER_PASS;

const NODE_FIELDS = `id type format status episodes chapters volumes startDate { year } title { english romaji native }`;

type Answered = Omit<RelNode, 'edges' | 'year'> & {
	startDate: { year: number | null } | null;
	relations: { edges: { relationType: string; node: Omit<Answered, 'relations'> }[] } | null;
};

const asNode = (m: Omit<Answered, 'relations'>, edges: RelNode['edges']): RelNode => ({
	id: m.id,
	type: m.type ?? null,
	format: m.format ?? null,
	status: m.status ?? null,
	episodes: m.episodes ?? null,
	chapters: m.chapters ?? null,
	volumes: m.volumes ?? null,
	year: m.startDate?.year ?? null,
	title: {
		english: m.title?.english ?? null,
		romaji: m.title?.romaji ?? null,
		native: m.title?.native ?? null
	},
	edges
});

/** The anime catalogue's rule, asked of the registry (doc/KINDS.md): linked in AniList's ANIME. */
const inAnimeCatalogue = (kind: Kind) => {
	const c = kindFacts(kind).catalogue;
	return c.provider === 'anilist' && c.type === 'ANIME';
};

/** Whether a stored format names a kind other than the series'. Unknown says nothing. */
const otherKinds = (kind: Kind, format: string | null) => {
	const k = format ? candidateKind({ format, country: '' }) : null;
	return k !== null && !sameKind(kind, k);
};

/**
 * Where a series' walk starts, from its own season links: back from the
 * earliest linked season, forward from the latest, and the seasons it holds
 * beyond those that no link names. Null for a series with no AniList id on
 * any season, and for one not in the anime catalogue: no chain to read.
 */
export function walkFrom(seriesId: number, db: Database.Database = getDb()): WalkFrom | null {
	const s = db.prepare(`SELECT kind FROM series WHERE id = ?`).get(seriesId) as
		{ kind: Kind } | undefined;
	if (!s || !inAnimeCatalogue(s.kind)) return null;
	const links = db
		.prepare(
			`SELECT season, anilist_id, format FROM series_season_links
			WHERE series_id = ? AND anilist_id IS NOT NULL ORDER BY season, part`
		)
		.all(seriesId) as { season: number; anilist_id: number; format: string | null }[];
	if (!links.length) return null;
	const first = links[0];
	const last = links[links.length - 1];
	const held = (
		db
			.prepare(
				`SELECT DISTINCT season FROM entries WHERE series_id = ? AND season IS NOT NULL AND season > 0`
			)
			.all(seriesId) as { season: number }[]
	).map((r) => r.season);
	return {
		first: first.anilist_id,
		last: last.anilist_id,
		// A flat list (season 0) has no seasons beside it to count.
		heldBefore: first.season > 0 ? held.filter((x) => x < first.season).length : 0,
		heldAfter: last.season > 0 ? held.filter((x) => x > last.season).length : 0,
		// `type: ANIME` can't answer a link stored as another kind's, and one
		// such id costs every other entry of the request its answer (`askEntries`).
		others: [
			...new Set(links.filter((l) => !otherKinds(s.kind, l.format)).map((l) => l.anilist_id))
		].filter((id) => id !== first.anilist_id && id !== last.anilist_id)
	};
}

/** The comics' and novels' catalogue, asked of the registry: linked in AniList's MANGA. */
const inMangaCatalogue = (kind: Kind) => {
	const c = kindFacts(kind).catalogue;
	return c.provider === 'anilist' && c.type === 'MANGA';
};

/**
 * A comic's or a novel's own AniList entry, for OTHER FORMS: its link,
 * unless that entry is another kind's. A novel linked to its comic only for the
 * cover would otherwise read the comic's relations as its own.
 */
function ownEntry(
	r: { kind: Kind; anilist: number | null; format: string | null } | undefined
): number | null {
	if (!r || r.anilist === null || !r.format || !inMangaCatalogue(r.kind)) return null;
	return sameKind(r.kind, candidateKind({ format: r.format, country: '' })) ? r.anilist : null;
}

/**
 * What one aliased request asks of each entry: the catalogue it is read in
 * (`type`; none asks for an id in either) and the fields, which an edge's
 * node is asked with too. Relations' own is `NODE_FIELDS` in a catalogue;
 * season-links.ts' LINK N SEASONS offers ask theirs with no type.
 */
export type Asking = { type?: 'ANIME' | 'MANGA'; fields?: string };

/** One request for these entries, several to a request (aliases); null for one not answered. */
export async function askEntries<T extends { id: number } = Answered>(
	ids: number[],
	how: Asking,
	ask: Ask
): Promise<Map<number, T | null>> {
	const unique = [...new Set(ids)];
	const fields = how.fields ?? NODE_FIELDS;
	const type = how.type ? `, type: ${how.type}` : '';
	const query = `query (${unique.map((_, i) => `$i${i}: Int`).join(', ')}) {
		${unique
			.map(
				(_, i) =>
					`m${i}: Media(id: $i${i}${type}) { ${fields} relations { edges { relationType node { ${fields} } } } }`
			)
			.join('\n')}
	}`;
	const data = (await ask(
		query,
		Object.fromEntries(unique.map((id, i) => [`i${i}`, id]))
	)) as Record<string, T | null> | null;
	return new Map(
		unique.map((id, i) => {
			const m = data?.[`m${i}`];
			return [id, m && m.id === id ? m : null];
		})
	);
}

/**
 * Whether a request of several answered nothing at all. AniList voids the
 * whole request when one id can't be answered (HTTP 404, every alias null, the
 * good ones too; measured, quoted in tests/other-forms-db.spec.ts),
 * so this says only that one of them is dead, not which.
 */
export const voided = (answers: Map<number, unknown>) =>
	answers.size > 1 && [...answers.values()].every((m) => !m);

/**
 * Ask a voided request's entries one at a time, into `answers`, stopping at
 * the first one `required` says the caller can't do without. Returns the ids
 * it asked: a null among them is AniList's answer, a null left from the void
 * is nobody's.
 */
export async function askAlone<T extends { id: number }>(
	answers: Map<number, T | null>,
	how: Asking,
	ask: Ask,
	required: (id: number) => boolean = () => false
): Promise<Set<number>> {
	const asked = new Set<number>();
	for (const id of answers.keys()) {
		const m = (await askEntries<T>([id], how, ask)).get(id) ?? null;
		answers.set(id, m);
		asked.add(id);
		if (!m && required(id)) break;
	}
	return asked;
}

/**
 * What one walk came to. Only `graph` is stored as one; `dead` is recorded
 * beside the graph the cache holds (`refreshRelations`), and the rest leave
 * the cache as it was.
 * - `graph`: the walk ended, its `others` AniList could not answer named in
 *   `unanswered` (best effort: one only adds OTHER FORMS' reach from that
 *   season, for `relationsStale`).
 * - `dead`: AniList answered the link's `first` or `last` (the ids given)
 *   with nothing. No walk starts without them.
 * - `need`: a later round's entry, one the walk stands on, answered nothing.
 * - `voided`: a later round's request of several was voided, so which one is
 *   dead is not known.
 * - `rounds`: the walk still needed entries after `MAX_ROUNDS`.
 */
export type FetchedGraph =
	| { kind: 'graph'; graph: RelGraph }
	| { kind: 'dead'; ids: number[] }
	| { kind: 'need'; id: number }
	| { kind: 'voided' }
	| { kind: 'rounds' };

/**
 * Ask AniList for the entries the walk needs, with their edges, and walk again
 * until it needs nothing (`FetchedGraph` says what else it can come to). A
 * void in the first round is asked again an entry at a time whenever it held
 * two or more, so a dead `first` or `last` is told from the others by
 * AniList's own answer, never guessed from the void.
 */
export async function fetchGraph(from: WalkFrom, ask: Ask): Promise<FetchedGraph> {
	const graph: RelGraph = { nodes: {} };
	const others = new Set(from.others ?? []);
	const unanswered = new Set<number>();
	let needs = [...new Set([from.first, from.last, ...others])];
	for (let round = 0; needs.length; round++) {
		if (round >= MAX_ROUNDS) return { kind: 'rounds' };
		const answers = await askEntries(needs, { type: 'ANIME' }, ask);
		const wasVoided = voided(answers);
		// Round 0 alone holds the link's own ids: a void there is asked an entry
		// at a time, stopping at a dead `first` or `last`. A later round is the
		// walk's own steps, and any dead one fails it however it is told.
		const asked =
			round === 0 && wasVoided
				? await askAlone(answers, { type: 'ANIME' }, ask, (id) => !others.has(id))
				: null;
		if (round > 0 && wasVoided) return { kind: 'voided' };
		const dead: number[] = [];
		for (const id of needs) {
			const m = answers.get(id);
			if (!m) {
				if (round > 0) return { kind: 'need', id };
				if (others.has(id)) unanswered.add(id);
				// Left null by the void, not asked alone: nobody's answer.
				else if (!asked || asked.has(id)) dead.push(id);
				continue;
			}
			const edges = (m.relations?.edges ?? []).filter((e) => e?.node?.id);
			graph.nodes[String(id)] = asNode(
				m,
				edges.map((e) => ({ type: e.relationType, id: e.node.id }))
			);
			// A neighbour's own facts come with the edge; its edges only when the walk asks.
			for (const e of edges)
				if (!graph.nodes[String(e.node.id)]) graph.nodes[String(e.node.id)] = asNode(e.node, null);
		}
		if (dead.length) return { kind: 'dead', ids: dead };
		needs = walkSeasons(graph, from).needs;
	}
	if (unanswered.size) graph.unanswered = [...unanswered];
	return { kind: 'graph', graph };
}

type CacheRow = { graph: string | null; fetched_at: number | null; tried_at: number };

function cached(seriesId: number, db: Database.Database): RelGraph | null {
	const row = db.prepare(`SELECT graph FROM series_relations WHERE series_id = ?`).get(seriesId) as
		Pick<CacheRow, 'graph'> | undefined;
	if (!row?.graph) return null;
	try {
		return JSON.parse(row.graph) as RelGraph;
	} catch {
		return null;
	}
}

/**
 * Whether a series' cache can't answer for it now: none yet, a graph that
 * needs entries it doesn't hold (a relink, a season linked since), or one
 * older than `RELATIONS_STALE_MS`. A series with no walk (unlinked, not an
 * anime) needs nothing. A season the graph records as `unanswered` is not a
 * need: it waits for the seven days with the rest of the graph, and a relink
 * is another id, which the record doesn't name, so it is asked at once. A dead
 * `first` or `last` is read before the needs: no walk starts from it, so what
 * the kept graph lacks is not asked for until the seven days are out.
 */
export function relationsStale(
	seriesId: number,
	now = Date.now(),
	db: Database.Database = getDb()
): boolean {
	const from = walkFrom(seriesId, db);
	if (!from) return false;
	const row = db
		.prepare(`SELECT graph, fetched_at FROM series_relations WHERE series_id = ?`)
		.get(seriesId) as Pick<CacheRow, 'graph' | 'fetched_at'> | undefined;
	const graph = cached(seriesId, db);
	if (!row?.fetched_at || !graph) return true;
	const unanswered = new Set(graph.unanswered ?? []);
	// A dead end of the link: no walk can start, so the graph's needs say
	// nothing; it waits the seven days like any graph.
	if (unanswered.has(from.first) || unanswered.has(from.last))
		return now - row.fetched_at >= RELATIONS_STALE_MS;
	if (walkSeasons(graph, from).needs.length) return true;
	if ((from.others ?? []).some((id) => !unanswered.has(id) && !graph.nodes[String(id)]?.edges))
		return true;
	return now - row.fetched_at >= RELATIONS_STALE_MS;
}

export type RelationsPass = { refreshed: number; failed: number; dropped: number };

/**
 * Whether a series the fill would otherwise ask has to wait: its last ask
 * failed (asked since its graph was stored, or no graph ever), under `retryMs`
 * ago, and no link has been made since. Only a stamp `tried_at` wrote with no
 * `fetched_at` beside it says "failed": `store` writes the two as one value.
 */
const waitsItsTurn = (
	r: { tried: number | null; fetched: number | null; linked: number },
	now: number,
	retryMs: number | undefined
) =>
	retryMs !== undefined &&
	r.tried !== null &&
	(r.fetched === null || r.tried > r.fetched) &&
	now - r.tried < retryMs &&
	r.linked <= r.tried;

/** A pass with no series left to it: a row whose series has no link any more (UNLINK). */
const ORPHANED = `series_id NOT IN (SELECT series_id FROM series_season_links WHERE anilist_id IS NOT NULL)
	AND series_id NOT IN (SELECT series_id FROM series_links WHERE anilist_id IS NOT NULL)`;

/** Where `refreshLinks` says it is running, in any process (the 2.1 s queue is per process). */
const LINK_PASS_KEY = 'link_pass_until';
/** Long enough for a step of the pass; a pass that dies stops counting after this. */
const LINK_PASS_LEASE_MS = 15 * 60 * 1000;

/**
 * Say a link pass is running, and until when; renewed as it goes. Best effort:
 * a database too busy to say so must not cost the pass itself, and the worst
 * that follows is the two passes sharing AniList's limit for a while.
 */
export function markLinkPass(now = Date.now(), db: Database.Database = getDb()): void {
	try {
		db.prepare(
			`INSERT INTO settings (key, value) VALUES (?, ?)
			ON CONFLICT (key) DO UPDATE SET value = excluded.value`
		).run(LINK_PASS_KEY, String(now + LINK_PASS_LEASE_MS));
	} catch {
		// See above: not the pass's to fail on.
	}
}

export function clearLinkPass(db: Database.Database = getDb()): void {
	try {
		db.prepare(`DELETE FROM settings WHERE key = ?`).run(LINK_PASS_KEY);
	} catch {
		// It ends by itself (`LINK_PASS_LEASE_MS`).
	}
}

/** Whether a link pass is running somewhere, so the background fill stands aside. */
export function linkPassRunning(now = Date.now(), db: Database.Database = getDb()): boolean {
	const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(LINK_PASS_KEY) as
		{ value: string } | undefined;
	return row !== undefined && Number(row.value) > now;
}

/**
 * Count these series' last ask as failed, so the fill's `RELATIONS_RETRY_MS`
 * holds them: the fill's way out of a 5xx that belongs to one series alone
 * (relations-fill.ts). Their graphs are kept; a series gone since has nothing
 * to stamp.
 */
export function stampFailed(
	ids: readonly number[],
	now = Date.now(),
	db: Database.Database = getDb()
): number {
	const stamp = db.prepare(
		`INSERT INTO series_relations (series_id, tried_at) SELECT id, ? FROM series WHERE id = ?
		ON CONFLICT (series_id) DO UPDATE SET tried_at = excluded.tried_at`
	);
	return db.transaction(() => ids.reduce((n, id) => n + stamp.run(now, id).changes, 0))();
}

/**
 * The pass's step (called by `refreshLinks`): up to `limit` anime series whose
 * cache can't answer for them, the ones never asked first, then by when they
 * were last asked, each walked afresh and stored when the walk ends. A walk
 * that fails (an error, a dead step of the walk, too many rounds) keeps the
 * graph the series had and moves only `tried_at`, so the next pass asks the
 * others first. A dead `first` or `last` is the exception: recorded in the
 * kept graph's `unanswered` with `fetched_at`, so it waits the seven days. What
 * `fatal` names (`Unreachable` and `AnilistDown`; catalogue.ts) is
 * not caught here: the pass stops and the next one carries on, as it does for
 * the links. A cache whose series has no link
 * any more (UNLINK) is dropped, so a reader never meets a graph for a link
 * the series doesn't have.
 */
export async function refreshRelations(
	ask: Ask,
	opts: {
		limit?: number;
		now?: number;
		log?: (line: string) => void;
		/** Whether a failure is the pass's to stop on (catalogue.ts' `Unreachable`, `AnilistDown`). */
		fatal?: (e: unknown) => boolean;
		/** The background fill's patience with a series that failed (`waitsItsTurn`). */
		retryMs?: number;
		/** Checked before each series: true ends the pass where it stands, and is no failure. */
		stop?: () => boolean;
		/** Series this pass leaves out: the fill's probe past one that alone answers 5xx. */
		skip?: readonly number[];
		/** The only series this pass may ask, when due: the probe's second ask of them. */
		only?: readonly number[];
		/** Told the series a `fatal` failure stopped the pass on, before it is thrown. */
		stoppedOn?: (ids: number[]) => void;
	} = {},
	db: Database.Database = getDb()
): Promise<RelationsPass> {
	const now = opts.now ?? Date.now();
	const out: RelationsPass = { refreshed: 0, failed: 0, dropped: 0 };
	// Looked for first: an idle tick of the fill takes no write lock.
	if (db.prepare(`SELECT 1 FROM series_relations WHERE ${ORPHANED} LIMIT 1`).get())
		out.dropped = db.prepare(`DELETE FROM series_relations WHERE ${ORPHANED}`).run().changes;
	const rows = db
		.prepare(
			`SELECT l.series_id AS id, r.tried_at AS tried, r.fetched_at AS fetched,
				MAX(l.linked_at) AS linked
			FROM series_season_links l
			LEFT JOIN series_relations r ON r.series_id = l.series_id
			WHERE l.anilist_id IS NOT NULL
			GROUP BY l.series_id
			ORDER BY r.tried_at IS NOT NULL, r.tried_at, l.series_id`
		)
		.all() as { id: number; tried: number | null; fetched: number | null; linked: number }[];
	const due = rows
		.filter(
			(r) =>
				!opts.skip?.includes(r.id) &&
				(!opts.only || opts.only.includes(r.id)) &&
				!waitsItsTurn(r, now, opts.retryMs) &&
				relationsStale(r.id, now, db)
		)
		.slice(0, opts.limit ?? RELATIONS_PER_PASS);
	// By way of `series`, so a series deleted during its own ask has nothing to stamp.
	const stamp = db.prepare(
		`INSERT INTO series_relations (series_id, tried_at) SELECT id, ? FROM series WHERE id = ?
		ON CONFLICT (series_id) DO UPDATE SET tried_at = excluded.tried_at`
	);
	const store = db.prepare(
		`INSERT INTO series_relations (series_id, graph, fetched_at, tried_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (series_id) DO UPDATE SET graph = excluded.graph,
			fetched_at = excluded.fetched_at, tried_at = excluded.tried_at`
	);
	for (const { id } of due) {
		if (opts.stop?.()) break;
		const from = walkFrom(id, db);
		if (!from) continue;
		let got: FetchedGraph | null = null;
		try {
			got = await fetchGraph(from, ask);
		} catch (e) {
			if (opts.fatal?.(e)) {
				opts.stoppedOn?.([id]);
				throw e;
			}
			console.error('tsundoku: an anime’s relations could not be fetched:', id, e);
		}
		// The links may have moved while AniList answered: store only a graph
		// that answers for the links the series has now.
		const still = walkFrom(id, db);
		if (got?.kind === 'graph' && still && !walkSeasons(got.graph, still).needs.length) {
			store.run(id, JSON.stringify(got.graph), now, now);
			out.refreshed += 1;
			continue;
		}
		// A dead `first` or `last` (AniList answered, with nothing): recorded, so
		// it waits the seven days (`relationsStale`) instead of being asked at
		// every pass. A graph the series already has is kept, the seasons and
		// OTHER FORMS still draw from it; with none, the record is the ids alone.
		// Only while the link still names them: a relink is asked at once.
		if (got?.kind === 'dead' && still && still.first === from.first && still.last === from.last) {
			const kept = cached(id, db) ?? { nodes: {} };
			const unanswered = [...new Set([...(kept.unanswered ?? []), ...got.ids])];
			store.run(id, JSON.stringify({ ...kept, unanswered } satisfies RelGraph), now, now);
		} else stamp.run(now, id);
		out.failed += 1;
	}
	const comics = opts.stop?.()
		? { asked: 0, refreshed: 0, failed: 0 }
		: await refreshComics(ask, { ...opts, now }, stamp, store, db);
	out.refreshed += comics.refreshed;
	out.failed += comics.failed;
	if (due.length || comics.asked)
		opts.log?.(
			`relations: ${out.refreshed} of ${due.length + comics.asked} refreshed, ${out.failed} failed`
		);
	return out;
}

/**
 * The comics' and novels' step of the pass: one more ask, in AniList's
 * MANGA catalogue, of up to `limit` series whose one-hop graph is missing, for
 * another entry, or old. It shares the table and the staleness of the anime
 * walk; it has its own `limit`, so a large library of comics cannot keep an
 * anime from its turn. Never called on a page load.
 */
async function refreshComics(
	ask: Ask,
	opts: {
		limit?: number;
		now: number;
		fatal?: (e: unknown) => boolean;
		retryMs?: number;
		skip?: readonly number[];
		only?: readonly number[];
		stoppedOn?: (ids: number[]) => void;
	},
	stamp: Database.Statement,
	store: Database.Statement,
	db: Database.Database
): Promise<{ asked: number; refreshed: number; failed: number }> {
	const rows = db
		.prepare(
			`SELECT l.series_id AS id, l.anilist_id AS anilist, l.format, s.kind,
				r.fetched_at AS fetched, r.tried_at AS tried, l.linked_at AS linked
			FROM series_links l JOIN series s ON s.id = l.series_id
			LEFT JOIN series_relations r ON r.series_id = l.series_id
			WHERE l.anilist_id IS NOT NULL
			ORDER BY r.tried_at IS NOT NULL, r.tried_at, l.series_id`
		)
		.all() as {
		id: number;
		anilist: number;
		format: string | null;
		kind: Kind;
		fetched: number | null;
		tried: number | null;
		linked: number;
	}[];
	// Fresh: a graph under seven days old with this link's edges, or one that
	// records this link as answered by nothing (a dead entry waits the seven
	// days, as an anime's dead season does). A relink is another id,
	// which the record does not name, so it is asked at once.
	const fresh = (r: (typeof rows)[number]) => {
		if (r.fetched === null || opts.now - r.fetched >= RELATIONS_STALE_MS) return false;
		const g = cached(r.id, db);
		return !!g?.nodes[String(r.anilist)]?.edges || !!g?.unanswered?.includes(r.anilist);
	};
	const due = rows
		.filter(
			(r) =>
				!opts.skip?.includes(r.id) &&
				(!opts.only || opts.only.includes(r.id)) &&
				ownEntry(r) !== null &&
				!waitsItsTurn(r, opts.now, opts.retryMs) &&
				!fresh(r)
		)
		.slice(0, opts.limit ?? RELATIONS_PER_PASS);
	if (!due.length) return { asked: 0, refreshed: 0, failed: 0 };
	let answers = new Map<number, Answered | null>();
	// Only an ask that ended says a null is AniList's: a throw (or one partway
	// through the re-ask) leaves nulls nobody answered.
	let answered = false;
	try {
		answers = await askEntries(
			due.map((r) => r.anilist),
			{ type: 'MANGA' },
			ask
		);
		// One dead link must not cost the other nine their answers (`voided`).
		if (voided(answers)) await askAlone(answers, { type: 'MANGA' }, ask);
		answered = true;
	} catch (e) {
		// The batch is one request: a stop belongs to all of it, not to one comic.
		if (opts.fatal?.(e)) {
			opts.stoppedOn?.(due.map((r) => r.id));
			throw e;
		}
		console.error('tsundoku: comics’ relations could not be fetched:', e);
	}
	let refreshed = 0;
	// Every answer of the batch in one transaction, not one commit per series:
	// in the web edition each commit is a write to the tab's storage (c1148).
	db.transaction(() => {
		for (const r of due) {
			const m = answers.get(r.anilist);
			// The link may have moved while AniList answered.
			const now = db
				.prepare(`SELECT anilist_id AS anilist FROM series_links WHERE series_id = ?`)
				.get(r.id) as { anilist: number | null } | undefined;
			if (!m || now?.anilist !== r.anilist) {
				// Dead (AniList answered, with nothing): recorded, so it waits the
				// seven days. A graph the series already has is kept, OTHER FORMS
				// still draws from it, and names the link as answered by nothing;
				// a later living answer writes the graph again without it.
				if (answered && !m && now?.anilist === r.anilist) {
					const kept = cached(r.id, db) ?? { nodes: {} };
					const unanswered = [...new Set([...(kept.unanswered ?? []), r.anilist])];
					store.run(
						r.id,
						JSON.stringify({ ...kept, unanswered } satisfies RelGraph),
						opts.now,
						opts.now
					);
				} else stamp.run(opts.now, r.id);
				continue;
			}
			const edges = (m.relations?.edges ?? []).filter((e) => e?.node?.id);
			const graph: RelGraph = {
				nodes: {
					[String(m.id)]: asNode(
						m,
						edges.map((e) => ({ type: e.relationType, id: e.node.id }))
					)
				}
			};
			for (const e of edges)
				if (!graph.nodes[String(e.node.id)]) graph.nodes[String(e.node.id)] = asNode(e.node, null);
			store.run(r.id, JSON.stringify(graph), opts.now, opts.now);
			refreshed += 1;
		}
	})();
	return { asked: due.length, refreshed, failed: due.length - refreshed };
}

/** One other form of a series' work, as the list's line draws it. */
export type OtherForm = {
	anilistId: number;
	/** The library kind it would be: what FIND asks SEARCH THE SOURCES for. */
	kind: Kind;
	/** `MANGA`, `LIGHT NOVEL`, `ONE-SHOT`, `ANIME`. */
	word: string;
	title: string;
	facts: string[];
	/** Another series' own link to this entry, under the reveal filter; null is FIND. */
	seriesId: number | null;
};

/** The word a form goes by. An anime's format is detail, so all of them read ANIME. */
const formWord = (format: string, kind: Kind): string =>
	kindFacts(kind).medium === 'video'
		? 'ANIME'
		: format === 'NOVEL'
			? 'LIGHT NOVEL'
			: format.replace(/_/g, '-');

/**
 * The same work's other forms, for the series screen: from the cache
 * alone, never AniList, and one hop from the series' own entry or from each
 * season's. In the library means another series whose own link names that
 * entry and whose kind is that form's, never a title, and a hidden series is
 * not one outside reveal. Null where there is nothing to draw.
 */
export function otherFormsOf(
	seriesId: number,
	reveal: boolean,
	db: Database.Database = getDb()
): OtherForm[] | null {
	const s = db.prepare(`SELECT kind FROM series WHERE id = ?`).get(seriesId) as
		{ kind: Kind } | undefined;
	if (!s) return null;
	const link = db
		.prepare(`SELECT anilist_id AS anilist, format FROM series_links WHERE series_id = ?`)
		.get(seriesId) as { anilist: number | null; format: string | null } | undefined;
	const own = link ? ownEntry({ kind: s.kind, ...link }) : null;
	const starts = inAnimeCatalogue(s.kind)
		? (
				db
					.prepare(
						`SELECT DISTINCT anilist_id AS id FROM series_season_links
						WHERE series_id = ? AND anilist_id IS NOT NULL`
					)
					.all(seriesId) as { id: number }[]
			).map((r) => r.id)
		: own !== null
			? [own]
			: [];
	if (!starts.length) return null;
	const graph = cached(seriesId, db);
	if (!graph) return null;
	const kindOf = (format: string | null) =>
		format ? candidateKind({ format, country: '' }) : null;
	const nodes = formNodes(graph, starts, (n) => {
		const k = kindOf(n.format);
		return k !== null && !sameKind(s.kind, k);
	});
	if (!nodes.length) return null;
	const ids = nodes.map((n) => n.id);
	const marks = ids.map(() => '?').join(',');
	const holders = db
		.prepare(
			`SELECT x.anilist, x.series, s.kind FROM (
				SELECT anilist_id AS anilist, series_id AS series FROM series_season_links WHERE anilist_id IN (${marks})
				UNION SELECT anilist_id, series_id FROM series_links WHERE anilist_id IN (${marks})
			) x JOIN series s ON s.id = x.series JOIN roots r ON r.id = s.root_id
			WHERE x.series != ? AND ${libraryWhere(reveal)}
			ORDER BY x.series`
		)
		.all(...ids, ...ids, seriesId) as { anilist: number; series: number; kind: Kind }[];
	return nodes.map((n) => {
		const kind = kindOf(n.format)!;
		return {
			anilistId: n.id,
			kind,
			word: formWord(n.format!, kind),
			title: relTitle(n),
			facts: formFacts(n),
			// A link can be another kind's (a novel on its comic's entry, for the
			// cover): that series is not this form.
			seriesId: holders.find((h) => h.anilist === n.id && sameKind(h.kind, kind))?.series ?? null
		};
	});
}

/**
 * The seasons around a series, for its screen: from the cache alone, never
 * AniList. Null where there is nothing to draw: not an anime in AniList's
 * anime catalogue, no season linked, no graph yet, or a graph that can't
 * answer for the links the series has now (until the next pass). "In the
 * library" is another series' own season link for that entry, under the
 * reveal filter, never a title.
 */
export function seasonsAroundOf(
	seriesId: number,
	reveal: boolean,
	db: Database.Database = getDb()
): SeasonsAround | null {
	const from = walkFrom(seriesId, db);
	if (!from) return null;
	const graph = cached(seriesId, db);
	if (!graph) return null;
	const walked = walkSeasons(graph, from);
	if (walked.needs.length) return null;
	const ids = [...walked.before, ...(walked.next === null ? [] : [walked.next]), ...walked.extras];
	const inLibrary = new Map<number, number>();
	if (ids.length) {
		const rows = db
			.prepare(
				`SELECT l.anilist_id AS anilist, MIN(l.series_id) AS series FROM series_season_links l
				JOIN series s ON s.id = l.series_id JOIN roots r ON r.id = s.root_id
				WHERE l.anilist_id IN (${ids.map(() => '?').join(',')}) AND l.series_id != ?
					AND ${libraryWhere(reveal)}
				GROUP BY l.anilist_id`
			)
			.all(...ids, seriesId) as { anilist: number; series: number }[];
		for (const r of rows) inLibrary.set(r.anilist, r.series);
	}
	const title = (db.prepare(`SELECT title FROM series WHERE id = ?`).get(seriesId) as {
		title: string;
	})!.title;
	return seasonsAround(graph, walked, { title, inLibrary });
}
