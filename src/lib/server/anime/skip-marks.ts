import type Database from 'better-sqlite3';
import { videoKindsSql } from '../../library/kinds.ts';
import { getDb } from '../db.ts';
import { edition, runsFfmpeg } from '../edition.ts';
import { HIDDEN_SQL } from '../visibility.ts';
import { chosenMarks, needsLookup, saveAttempt, saveMark } from './marks.ts';
import { episodeFile, episodeStreams, probe } from './streams.ts';
import { loopback } from './loopback.ts';
import {
	fingerprintFile,
	fingerprintRegions,
	stopFingerprint,
	type Prints
} from './fingerprint.ts';
import { agreedSpan, sharedEnding, sharedIntro } from '../../library/fingerprint.ts';
import { parseAnimeKey } from '../../library/downloads.ts';
import { entryOrigin, entryOriginSql } from '../season-facts.ts';
import type { Range } from '../../library/streams.ts';

/**
 * Finding an opening and an ending in the episodes themselves (doc/ANIME.md,
 * "Openings and endings"). Two episodes of a season share both, so
 * their fingerprints are compared: each pair's longest run of matching
 * points within sane lengths (gaps of a few seconds bridged, the opening
 * free to sit anywhere in its window) is a span for both, and of an
 * episode's spans the one most pairs agree on becomes the mark. A downloaded
 * file is read from disk; a stream through the loopback proxy, at its
 * lowest quality.
 *
 * It runs in the background, one season at a time and one episode at a time:
 * a fingerprint is seconds of ffmpeg, and no request waits for it. A finder
 * that found nothing is remembered as such, so the same episode isn't read
 * again for a fortnight.
 */

/** A fingerprint that found nothing is tried again this much later: a file or a stream may have changed. */
export const FINGERPRINT_RETRY_MS = 14 * 24 * 60 * 60 * 1000;
/** Between two episodes: a season's files shouldn't be read all at once. */
const PAUSE_MS = 1000;

type SeasonRow = {
	id: number;
	position: number;
	season: number | null;
	duration_s: number | null;
	available: number;
	file: string;
};

const sameSeason = (a: { season: number | null }, b: { season: number | null }) =>
	(a.season ?? null) === (b.season ?? null);

/** The season an episode belongs to, with what a fingerprint needs of each episode. */
function seasonOf(
	seriesId: number,
	playingEntryId: number,
	db: Database.Database
): { hidden: boolean; episodes: SeasonRow[]; playing: SeasonRow } | null {
	const series = db
		.prepare(
			`SELECT ${HIDDEN_SQL} AS hidden FROM series s JOIN roots r ON r.id = s.root_id
			WHERE s.id = ? AND ${videoKindsSql('s', { episodic: true })}`
		)
		.get(seriesId) as { hidden: number } | undefined;
	if (!series) return null;
	const rows = db
		.prepare(
			`SELECT e.id, e.position, e.season, e.duration_s, e.available, e.file
			FROM entries e WHERE e.series_id = ? AND e.shadowed = 0 ORDER BY e.position, e.id`
		)
		.all(seriesId) as SeasonRow[];
	const playing = rows.find((r) => r.id === playingEntryId);
	if (!playing) return null;
	return {
		hidden: !!series.hidden,
		episodes: rows.filter((r) => sameSeason(r, playing)),
		playing
	};
}

type Found = { span: Range; seconds: number };

/** Every span an episode's pairs found; agreedSpan picks the one it keeps. */
const keepFound = (found: Map<number, Found[]>, entryId: number, span: Range, seconds: number) => {
	const had = found.get(entryId);
	if (had) had.push({ span, seconds });
	else found.set(entryId, [{ span, seconds }]);
};

/**
 * Which episodes of a season a playing one makes worth fingerprinting from
 * their streams: itself, the next two after it (the ones CONTINUE will reach
 * next), and the one after those, so both next episodes have a pair.
 */
export function streamTargets(episodeIds: number[], playingEntryId: number): number[] {
	const i = episodeIds.indexOf(playingEntryId);
	return i < 0 ? [] : episodeIds.slice(i, i + 4);
}

/** A stream's own quality to fingerprint: the lowest at most 480p. A source that
 * offers nothing that low, or that names no height at all, gives its lowest
 * instead: reading audio costs the same at any video height. */
function lowestQuality(server: {
	qualities: {
		src: string;
		kind: 'hls' | 'file';
		height: number | null;
		audio: { src: string }[];
	}[];
}) {
	const qs = server.qualities;
	if (!qs.length) return null;
	const known = qs.filter((q) => q.height !== null);
	if (!known.length) return qs[0];
	const low = [...known].sort((a, b) => a.height! - b.height!);
	return low[0];
}

type Server = {
	name: string;
	qualities: {
		src: string;
		kind: 'hls' | 'file';
		height: number | null;
		audio: { src: string }[];
	}[];
};

/**
 * The servers and qualities to read, best first: a server with a quality at
 * or below 480p beats one without, then an unknown height, then one above;
 * within a rank, the lowest happens first and the source's own server order
 * breaks ties. So a 1080p-only server first never pre-empts a later server's
 * 360p, and a source that names one height only still gives something to
 * read.
 */
function qualitiesToRead(
	servers: Server[]
): { server: Server; q: NonNullable<ReturnType<typeof lowestQuality>> }[] {
	const out: {
		server: Server;
		q: NonNullable<ReturnType<typeof lowestQuality>>;
		rank: number;
		order: number;
	}[] = [];
	servers.forEach((server, order) => {
		const q = lowestQuality(server);
		if (!q) return;
		out.push({ server, q, rank: q.height === null ? 1 : q.height <= 480 ? 0 : 2, order });
	});
	return out
		.sort((a, b) => a.rank - b.rank || (a.q.height ?? 0) - (b.q.height ?? 0) || a.order - b.order)
		.map(({ server, q }) => ({ server, q }));
}

/** One line for the log, INFO or WARN, so "why no skip on this episode" is answerable. */
const info = (line: string) => console.log(`tsundoku: skip-marks: ${line}`);
const warn = (line: string) => console.error(`tsundoku: skip-marks: WARN ${line}`);

/** A download of the same source is running: don't read its streams at the same time. */
function sameSourceDownloading(entryId: number, db: Database.Database): boolean {
	const key = parseAnimeKey(entryOrigin(entryId, db));
	if (!key) return false;
	return !!db
		.prepare(
			`SELECT 1 FROM download_queue q JOIN series s ON s.id = q.series_id
			JOIN entries e ON e.id = q.entry_id
			WHERE q.state = 'downloading' AND ${entryOriginSql('e', 's')} LIKE ?`
		)
		.get(`aniyomi:${key.sourceId}:%`);
}

/**
 * Fingerprints an episode through the streams the player would use: a
 * quality at or below 480p where there is one, else the lowest there is, a
 * separate audio rendition where the source offers one, through the loopback
 * proxy, seeking to the minutes it needs. Servers are tried in the ranked
 * order `qualitiesToRead` gives, and one that fails says so in the log
 * with the step and the server's name.
 */
async function streamPrints(
	entryId: number,
	durationS: number | null,
	db: Database.Database
): Promise<Prints | null> {
	const streams = await episodeStreams(entryId, true).catch((e: unknown) => {
		warn(`episode ${entryId}: the streams could not be resolved (${(e as Error).message})`);
		return null;
	});
	if (!streams) return null;
	if (!streams.servers.length) {
		warn(`episode ${entryId}: the source named no server`);
		return null;
	}
	const { port, secret } = await loopback();
	const readable = qualitiesToRead(streams.servers);
	if (!readable.length) {
		warn(`episode ${entryId}: no server named a quality to read`);
		return null;
	}
	for (const { server, q } of readable) {
		let duration = durationS;
		if (!duration) {
			const measured = await probe(q.src).catch((e: unknown) => {
				warn(
					`episode ${entryId} · ${server.name || 'server'}: the length probe failed (${(e as Error).message})`
				);
				return null;
			});
			if (!measured?.seconds) {
				warn(
					`episode ${entryId} · ${server.name || 'server'}: no length, so no ending can be placed`
				);
				continue;
			}
			duration = measured.seconds;
			db.prepare(`UPDATE entries SET duration_s = COALESCE(duration_s, ?) WHERE id = ?`).run(
				Math.round(duration),
				entryId
			);
		}
		// A separate audio rendition is the smallest thing that carries the
		// opening and ending; without one, the video stream's own audio.
		const src = q.audio[0]?.src ?? q.src;
		const prints = await fingerprintRegions(`http://127.0.0.1:${port}${src}`, duration, {
			header: `x-tsundoku: ${secret}`,
			hls: q.audio.length > 0 || q.kind === 'hls'
		}).catch((e: unknown) => {
			warn(
				`episode ${entryId} · ${server.name || 'server'}: the fingerprint failed at ${q.height ?? '?'}p (${(e as Error).message})`
			);
			return null;
		});
		if (prints && (prints.intro || prints.ending)) return prints;
		if (prints)
			warn(`episode ${entryId} · ${server.name || 'server'}: read, and the regions share nothing`);
	}
	return null;
}

/**
 * Fingerprints one season's downloaded episodes and keeps what the pairs
 * agree on. Returns how many episodes were read and how many got a mark.
 * Nothing happens for a hidden series, for an episode whose series has fewer
 * than two readable episodes, or for one already resolved by any finder.
 */
export async function fingerprintSeason(
	seriesId: number,
	playingEntryId: number,
	opts: {
		now?: number;
		db?: Database.Database;
		pauseMs?: number;
		/** Only a player's resolve allows streams: the next episodes after it. */
		allowStreams?: boolean;
	} = {}
): Promise<{ episodes: number; found: number }> {
	const db = opts.db ?? getDb();
	const now = opts.now ?? Date.now();
	const pauseMs = opts.pauseMs ?? PAUSE_MS;
	const season = seasonOf(seriesId, playingEntryId, db);
	if (!season || season.hidden) return { episodes: 0, found: 0 };
	// A download of the same source is busy: its streams are left alone.
	if (sameSourceDownloading(playingEntryId, db)) {
		info(`series ${seriesId}: a download of the same source is running, so nothing was read`);
		return { episodes: 0, found: 0 };
	}
	const streamIds = opts.allowStreams
		? new Set(
				streamTargets(
					season.episodes.map((e) => e.id),
					playingEntryId
				)
			)
		: new Set<number>();
	const seasonNo = season.playing.season === null ? '' : ` season ${season.playing.season}`;
	info(
		`series ${seriesId}${seasonNo}: episode ${playingEntryId} played, ${season.episodes.length} in the season, ${streamIds.size} to read from streams`
	);

	const prints = new Map<number, Prints>();
	const missing = new Map<number, { intro: boolean; ending: boolean }>();
	for (const episode of season.episodes) {
		if (stopped) break;
		if (!needsLookup(episode.id, 'fingerprint', FINGERPRINT_RETRY_MS, now, db)) continue;
		const chosen = chosenMarks(episode.id, db);
		if (chosen.intro && chosen.ending) continue;
		const file = episodeFile(episode.id);
		let p: Prints | null = null;
		if (file) p = await fingerprintFile(file, episode.duration_s).catch(() => null);
		else if (streamIds.has(episode.id)) {
			// A download may have started since the season was read.
			if (sameSourceDownloading(playingEntryId, db)) break;
			p = await streamPrints(episode.id, episode.duration_s, db);
		}
		if (!p || (!p.intro && !p.ending)) {
			if (p) info(`episode ${episode.id}: read, and neither region holds a mark`);
			continue;
		}
		info(
			`episode ${episode.id}: ${file ? 'its file' : 'its stream'} gave ${p.intro ? 'an opening' : 'no opening'} and ${p.ending ? 'an ending' : 'no ending'}`
		);
		prints.set(episode.id, p);
		missing.set(episode.id, { intro: !chosen.intro, ending: !chosen.ending });
		if (pauseMs) await new Promise((ok) => setTimeout(ok, pauseMs));
	}

	// One episode is no pair: a season with nothing to compare leaves no mark
	// and no memory, so the next episode to arrive can still be its partner.
	if (prints.size < 2) {
		info(
			`series ${seriesId}: ${prints.size} episode${prints.size === 1 ? '' : 's'} read, and a pair needs two, so nothing was kept`
		);
		return { episodes: prints.size, found: 0 };
	}

	const intro = new Map<number, Found[]>();
	const ending = new Map<number, Found[]>();
	const ids = [...prints.keys()];
	for (let i = 0; i < ids.length; i++)
		for (let j = i + 1; j < ids.length; j++) {
			// A pair is tens of milliseconds of comparing since the opening may sit
			// anywhere in its window, and a downloaded season is hundreds of
			// pairs: the app's requests go between them, not after them all.
			await new Promise((ok) => setImmediate(ok));
			const a = prints.get(ids[i])!;
			const b = prints.get(ids[j])!;
			if (a.intro && b.intro) {
				const run = sharedIntro(a.intro, b.intro);
				if (run) {
					keepFound(intro, ids[i], run.a, run.seconds);
					keepFound(intro, ids[j], run.b, run.seconds);
				}
			}
			if (a.ending && b.ending) {
				const run = sharedEnding(a.ending, b.ending);
				if (run) {
					keepFound(ending, ids[i], run.a, run.seconds);
					keepFound(ending, ids[j], run.b, run.seconds);
				}
			}
		}

	let found = 0;
	for (const id of ids) {
		const want = missing.get(id)!;
		const gotIntro = want.intro ? agreedSpan(intro.get(id) ?? []) : null;
		const gotEnding = want.ending ? agreedSpan(ending.get(id) ?? []) : null;
		if (!gotIntro && !gotEnding) {
			saveAttempt(id, 'fingerprint', db, now);
			info(`episode ${id}: no shared run with another episode, kept as a negative`);
			continue;
		}
		saveMark(
			id,
			'fingerprint',
			{ intro: gotIntro?.span ?? null, ending: gotEnding?.span ?? null },
			db,
			now
		);
		found += 1;
	}
	info(`series ${seriesId}: ${prints.size} read, ${found} with a mark`);
	return { episodes: prints.size, found };
}

// ---- the background queue ---------------------------------------------------------------------

type Job = { seriesId: number; playingEntryId: number };
const queue = new Map<string, Job>();
let draining: Promise<void> | null = null;
let stopped = false;

/** The series and episode a job is for: the same episode asks once. */
const keyOf = (j: Job) => `${j.seriesId}:${j.playingEntryId}`;

/**
 * Asks for a season's openings and endings, in the background: the player
 * asks, never the functions it calls, so a spec that resolves streams starts
 * nothing. Hidden series are left alone, and incognito never gets here. An
 * edition without ffmpeg reads no sound, so it asks for none of the streams.
 */
export function wantSkipMarks(entryId: number, opts: { db?: Database.Database } = {}): void {
	if (!runsFfmpeg(edition())) return;
	const db = opts.db ?? getDb();
	const row = db.prepare(`SELECT series_id FROM entries WHERE id = ?`).get(entryId) as
		{ series_id: number } | undefined;
	if (!row) return;
	const season = seasonOf(row.series_id, entryId, db);
	if (!season || season.hidden) return;
	const job = { seriesId: row.series_id, playingEntryId: entryId };
	queue.set(keyOf(job), job);
	if (!draining)
		draining = drain(db).finally(() => {
			draining = null;
		});
}

async function drain(db: Database.Database): Promise<void> {
	while (!stopped && queue.size) {
		const job = queue.values().next().value!;
		queue.delete(keyOf(job));
		await fingerprintSeason(job.seriesId, job.playingEntryId, { db, allowStreams: true }).catch(
			() => undefined
		);
	}
}

/** Resolves when the queue is empty: tests wait on it. */
export const skipMarksIdle = () => draining ?? Promise.resolve();

/**
 * On SIGTERM adapter-node waits for the process; a fingerprint in flight is
 * seconds of ffmpeg, and a stopping server shouldn't sit out the timeout.
 * The children are killed and no new job starts.
 */
function stopAll() {
	stopped = true;
	queue.clear();
	stopFingerprint();
}
process.once('SIGTERM', stopAll);
process.once('SIGINT', stopAll);
