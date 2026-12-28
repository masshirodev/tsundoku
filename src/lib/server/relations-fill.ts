import {
	fillRelations,
	refreshPublicScores,
	releaseAnilistWaits,
	type FillResult
} from './catalogue.ts';
import { skipIfBusy } from '../in-line.ts';

/**
 * The relation cache's own timer (doc/LINKS.md, "How the cache
 * fills"), started from `init` in hooks.server.ts, so a friend's install fills
 * too: `ops/systemd/` exists only on the workstation.
 *
 * Imports are relative and extension-ful, as catalogue.ts' are.
 *
 * **Why ten minutes.** AniList's limit is 30 requests a minute (the live
 * answer's `x-ratelimit-limit: 30`), and the queue spaces them
 * 2.1 s apart, so a pass can't pass 28.6 a minute however long it runs. What
 * the interval decides is how much of that a pass may take:
 *
 *   an anime's walk      at most HOPS + 2 = 14 rounds, a request each
 *   plus, once           one request per linked season if the first round voids
 *   10 anime             10 x (14 + S), for S linked seasons a show
 *   10 comics            1 request of ten, then 10 singly if it comes back void
 *   worst, S = 5         10 x 19 + 11 = 201 requests = 422 s at 2.1 s
 *
 * So 600 s is the shortest round figure the worst case at S = 5 fits inside (201
 * requests in ten minutes is 20 a minute, two thirds of the limit, leaving the
 * rest of the queue to whatever else asks), and the usual pass is far under it:
 * ten comics are one request. A library of 474 takes about 48 passes, so about
 * eight hours, once. A shorter interval would only push that case against the
 * limit. 201 is the figure at S = 5 (`worstPassRequests`): shows with more linked
 * seasons can take longer than the interval (351 requests, 737 s, at S = 20).
 * That only skips ticks, since a tick that lands on a pass still running is
 * never queued, and never passes the limit, since the queue's spacing holds
 * whatever a pass takes. While a series is held (`HOSTAGE_TICKS`), every tick
 * is a probe, until one gets through. Down, a probe is one request as any down
 * tick. The tick that gets through asks the first `HELD_ASKED` (4) held, an
 * anime or a comics batch each, once more beside its pass: 14 + S requests a held
 * anime at worst, so 277 at S = 5 (582 s, still inside the interval), however
 * many a long outage held. The others were only asked past, which costs no
 * request, and are due again as they were at the next tick. That happens once,
 * as the hold ends, and the series refused again then wait the day.
 *
 * Two requests more a tick are the public scores (`refreshPublicScores`): 586 s at worst.
 */
export const FILL_EVERY_MS = 10 * 60 * 1000;
/** After startup settles: migrations are done by now, and nothing here races them. */
export const FIRST_FILL_MS = 60 * 1000;

export type Cadence = { first: number; every: number };

/**
 * When the timer runs, or null for not at all. `TSUNDOKU_ANILIST=off` is how
 * every e2e server runs: no timer, no request, no line. A server pointed at a
 * stand-in (`TSUNDOKU_ANILIST_URL`) runs its own passes on purpose, so the
 * timer starts there only when `TSUNDOKU_RELATIONS_FILL_MS` asks; the interval
 * is honoured nowhere else, and an installer drops the stand-in's address.
 */
export function fillCadence(env: NodeJS.ProcessEnv = process.env): Cadence | null {
	if (env.TSUNDOKU_ANILIST === 'off') return null;
	if (env.TSUNDOKU_ANILIST_URL) {
		const ms = Number(env.TSUNDOKU_RELATIONS_FILL_MS);
		return ms > 0 ? { first: ms, every: ms } : null;
	}
	return { first: FIRST_FILL_MS, every: FILL_EVERY_MS };
}

type Fill = (opts: {
	log: (line: string) => void;
	stop: () => boolean;
	hostages?: readonly number[];
	past?: readonly number[];
}) => Promise<FillResult>;

/**
 * A tick's work: the relations, then the public scores that are due (doc/RATINGS.md,
 * "What everyone gives it"). One tick, so the two never run beside each other. Scores
 * that can't be had wait a day (`refreshPublicScores`) and are no series' to be held
 * for, so a failure of theirs is only said.
 */
const work: Fill = async (o) => {
	const r = await fillRelations(o);
	if (r.unreachable || r.skipped || o.stop()) return r;
	try {
		await refreshPublicScores();
	} catch (e) {
		o.log(`public scores: ${e instanceof Error ? e.message : String(e)}`);
	}
	return r;
};

/**
 * Down ticks in a row stopped on the same series before the next tick asks
 * past it (`fillRelations`' `hostages`). catalogue.ts reads any 5xx or 403 as
 * AniList down (`AnilistDown`), and a down pass stamps nothing, so one series
 * whose request AniList fails alone would otherwise stay first in the order
 * and hold the whole queue, for good. The same count runs while a probe is
 * stopped by another series (a second one failing alone, or the comics batch
 * behind an anime), which joins the held ones, so no number of them holds the
 * queue. In a real outage the probe costs nothing: the tick still makes one
 * request, of the next series, and stamps nothing; a series held then only
 * because the outage met it there is asked again as the hold ends, and an
 * answer is stored as any. Five ticks is under an hour; a 5xx of AniList's own
 * that lands on one series' request seldom lasts that long.
 */
export const HOSTAGE_TICKS = 5;

/**
 * How many of the held the tick that gets through asks again, the first held first. A
 * long outage holds one more every `HOSTAGE_TICKS` ticks, some 28 a day, and asking them
 * all would cost that tick N times a walk. What is capped is the asking, not the holding:
 * were only four held, five that each fail alone would take turns at the front of the
 * order, and nothing behind them would ever be asked.
 */
export const HELD_ASKED = 4;

/**
 * The ticks. A tick that finds a pass running does nothing, so a slow pass
 * (a 429's wait included) is never joined and never queued behind. A pass that
 * can't reach AniList, or a database another process has locked for longer than
 * `busy_timeout`, says so once and is quiet until it next gets through. Down
 * ticks that stop on the same series `HOSTAGE_TICKS` times in a row hold it
 * (`held`), and every tick after asks past all that are held, until one gets
 * through; a tick that gets through clears them.
 */
export function fillLoop(cadence: Cadence, fill: Fill = work) {
	let stopped = false;
	let said: string | null = null;
	// The series held: every tick asks past them. And the series the last down
	// ticks stopped on, and how many ticks in a row, which joins them at HOSTAGE_TICKS.
	// One element is what one request stopped on: an anime, or a comics batch of ten.
	let held: number[][] = [];
	let streak: { key: string; ids: number[]; ticks: number } | null = null;
	const note = (why: string) => {
		if (said !== why) console.log(`[relations] ${why}: the next pass carries on`);
		said = why;
	};
	// Skipped while a pass is out (`skipIfBusy`), and started in the caller's
	// own turn; a throw frees the next tick, and reaches `tick` below.
	const pass = skipIfBusy(async () => {
		if (stopped) return;
		const r = await fill({
			log: (line) => console.log(`[relations] ${line}`),
			stop: () => stopped,
			hostages: held.length ? held.slice(0, HELD_ASKED).flat() : undefined,
			past: held.length > HELD_ASKED ? held.slice(HELD_ASKED).flat() : undefined
		});
		if (r.unreachable) {
			// A probe's stop counts as any tick's: a second series failing alone
			// is held in its turn. In a real outage this holds the series the
			// outage met, which the tick that gets through asks again.
			const key = r.stoppedAt?.join(',') ?? '';
			streak = !key
				? null
				: streak?.key === key
					? { ...streak, ticks: streak.ticks + 1 }
					: { key, ids: r.stoppedAt!, ticks: 1 };
			if (streak && streak.ticks >= HOSTAGE_TICKS) {
				held = [...held, streak.ids];
				streak = null;
			}
			note('AniList is unreachable');
		} else if (!r.skipped) {
			// A tick that got through clears what is held: the probe asked them
			// again and released (stamped) those refused, or found nothing else
			// due to ask, and the next tick asks them as before, with those past
			// HELD_ASKED, which it did not ask.
			held = [];
			streak = null;
			said = null;
		}
	});
	const tick = async () => {
		try {
			await pass();
		} catch (e) {
			if ((e as { code?: string }).code === 'SQLITE_BUSY') note('the database is busy');
			else console.error('tsundoku: the relations pass failed:', e);
		}
	};
	let every: ReturnType<typeof setInterval> | null = null;
	const first = setTimeout(() => {
		void tick();
		every = setInterval(() => void tick(), cadence.every);
		every.unref();
	}, cadence.first);
	first.unref();
	const stop = () => {
		stopped = true;
		clearTimeout(first);
		if (every) clearInterval(every);
	};
	return { tick, stop };
}

const SIGNALS = ['SIGTERM', 'SIGINT', 'sveltekit:shutdown'] as const;
/** Across a dev server's reload of this module, so a second timer never joins the first. */
const running = globalThis as { __tsundokuRelationsFill?: () => void };

/**
 * Start the timer, once a process. A pass stopped by a shutdown ends at the
 * next series, and every write it made is whole: each is one statement.
 */
export function startRelationsFill(env: NodeJS.ProcessEnv = process.env): (() => void) | null {
	running.__tsundokuRelationsFill?.();
	const cadence = fillCadence(env);
	if (!cadence) return null;
	const loop = fillLoop(cadence);
	const stop = () => {
		loop.stop();
		for (const s of SIGNALS) process.off(s as NodeJS.Signals, stopping);
		if (running.__tsundokuRelationsFill === stop) delete running.__tsundokuRelationsFill;
	};
	const stopping = () => {
		stop();
		releaseAnilistWaits();
	};
	for (const s of SIGNALS) process.once(s as NodeJS.Signals, stopping);
	running.__tsundokuRelationsFill = stop;
	return stop;
}
