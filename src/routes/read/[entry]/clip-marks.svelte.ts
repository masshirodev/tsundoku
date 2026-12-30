import { clipAsk, clipRange, type ClipMark, type ClipRange } from '$lib/library/highlights';
import type { ClipJob } from '$lib/server/highlights/clips';
import { editionHere } from '$lib/web/room';
import { noAnswer } from '$lib/web/words';
import { m } from '$lib/paraglide/messages';

/**
 * The player's side of a clip (Anime.dc.html 01, 02): the marks, the
 * job's band, and the kept ranges on the scrubber. The range arithmetic is
 * `clipRange`; what the workstation is doing is its answer, polled while a job
 * is on the way. Leaving the page does not stop one (A6).
 */

export type { ClipJob };
const POLL_MS = 1000;

export type ClipFailure = NonNullable<ClipJob['why']>;

/**
 * The server that cuts the clip did not answer: the workstation, or in a tab
 * the tab's own (`noAnswer`), read when drawn.
 */
const away = (): string => {
	const on = editionHere();
	return on === 'self' ? "THE WORKSTATION ISN'T ANSWERING" : noAnswer(on);
};

/** Why a clip failed, in the reader's language: getters, since a message is read when drawn. */
export const CLIP_WHY: Record<ClipFailure | 'unreachable', string> = {
	get stream() {
		return m.clip_why_stream();
	},
	get down() {
		return away();
	},
	get unreachable() {
		return away();
	},
	get disk() {
		return m.clip_why_disk();
	},
	get file() {
		return m.clip_why_file();
	},
	get gone() {
		return m.clip_why_gone();
	}
};

/** A KEEP the server answered and refused: no TRY AGAIN, the same ask gets the same no. */
export const CLIP_REFUSED: Record<number, string> = {
	get 400() {
		return m.clip_refused_range();
	},
	get 403() {
		return m.clip_refused_incognito();
	},
	get 404() {
		return m.clip_why_gone();
	},
	// A tab cuts a kept episode only, and THIS PHONE none (`clipReason`'s words).
	get 409() {
		return m.clip_not_kept();
	},
	get 501() {
		return m.clip_not_on_phone();
	}
};

const api = '/api/highlights/clips';

/**
 * The workstation's `sameRange` (`keepClip` in src/lib/server/highlights/clips.ts),
 * which a server module cannot lend the page: the same range read through
 * `clipAsk`, as the ask is, within 0.05 s at each end.
 */
function sameRange(job: { from: number; to: number }, from: number, to: number): boolean {
	const range = clipAsk(from, to);
	return !!range && Math.abs(job.from - range.from) < 0.05 && Math.abs(job.to - range.to) < 0.05;
}

export class ClipMarks {
	mark = $state<ClipMark | null>(null);
	jobs = $state<ClipJob[]>([]);
	kept = $state<{ from: number; to: number; id: number }[]>([]);
	/** A KEEP the workstation never answered: the range is still marked, so TRY AGAIN needs nothing. */
	unreachable = $state(false);
	/** A KEEP it answered with a 400, 403 or 404: why, in the player's words. */
	refused = $state<string | null>(null);
	/** Jobs the player let go of: a poll still in flight mustn't bring one back. */
	#dismissed: string[] = [];
	#entry: number;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#alive = true;

	constructor(entry: number, kept: { from: number; to: number; id: number }[]) {
		this.#entry = entry;
		this.kept = kept;
	}

	range(playhead: number): ClipRange | null {
		return this.mark ? clipRange(this.mark, playhead) : null;
	}

	markIn(at: number) {
		this.#clearAsk();
		// MARK IN again moves the start, keeping an out point still within 3:00 (A3).
		if (!this.mark) {
			this.mark = { in: at, out: null };
			return;
		}
		const out = this.mark.out;
		this.mark = { in: at, out: out !== null && Math.abs(out - at) <= 180 ? out : null };
	}

	markOut(at: number) {
		if (this.mark) this.mark = { ...this.mark, out: at };
	}

	drop() {
		this.mark = null;
		this.#clearAsk();
	}

	#clearAsk() {
		this.unreachable = false;
		this.refused = null;
	}

	async keep(
		playhead: number,
		tracks: {
			subtitle: string | null;
			audio: string | null;
			audioAt: number | null;
			height: number | null;
		},
		fresh = false
	) {
		const r = this.range(playhead);
		if (!r || r.length <= 0) return;
		const made = await this.#post({ entry: this.#entry, from: r.from, to: r.to, ...tracks, fresh });
		// The workstation dropped this range's failure on taking the ask, as
		// TRY AGAIN does here: its dashed box must not stay under what follows.
		// Only once it answered, since an ask that never arrived dropped nothing.
		if (made)
			for (const j of this.jobs)
				if (j.id !== made.id && j.step === 'failed' && sameRange(j, r.from, r.to))
					this.dismiss(j.id);
	}

	/** TRY AGAIN: asks the stream afresh (?fresh=1 in the player's words, A8). */
	async retry(
		job: ClipJob,
		tracks: {
			subtitle: string | null;
			audio: string | null;
			audioAt: number | null;
			height: number | null;
		}
	) {
		this.dismiss(job.id);
		await this.#post({ entry: this.#entry, from: job.from, to: job.to, ...tracks, fresh: true });
	}

	/** The job the workstation answered with, or null when it refused or never answered. */
	async #post(body: Record<string, unknown>): Promise<ClipJob | null> {
		this.#clearAsk();
		try {
			const r = await fetch(api, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			const refusal = CLIP_REFUSED[r.status];
			if (refusal) {
				this.refused = refusal;
				return null;
			}
			if (!r.ok) throw new Error(String(r.status));
			const job = (await r.json()) as ClipJob;
			this.#merge([job]);
			if (job.step === 'failed') this.#reMark(job);
			else this.mark = null;
			if (job.step === 'made') this.#learnKept(job);
			this.#poll();
			return job;
		} catch {
			// No answer at all: the range stands and the band says so.
			this.unreachable = true;
			return null;
		}
	}

	dismiss(id: string) {
		this.#dismissed.push(id);
		this.jobs = this.jobs.filter((j) => j.id !== id);
	}

	/** ✕ on the band: stops the job and drops the range (A6). */
	async stop(job: ClipJob) {
		this.dismiss(job.id);
		this.mark = null;
		await fetch(`${api}/${job.id}`, { method: 'DELETE' }).catch(() => {});
	}

	#reMark(job: ClipJob) {
		if (!this.mark) this.mark = { in: job.from, out: job.to };
	}

	#learnKept(job: ClipJob) {
		if (job.highlightId !== null && !this.kept.some((k) => k.id === job.highlightId))
			this.kept = [...this.kept, { from: job.from, to: job.to, id: job.highlightId }];
	}

	#merge(incoming: ClipJob[]) {
		const next = [...this.jobs];
		for (const j of incoming) {
			if (this.#dismissed.includes(j.id)) continue;
			const i = next.findIndex((x) => x.id === j.id);
			if (i < 0) {
				// A clip made before this page opened is a box, not news: its band
				// said its piece to whoever pressed KEEP.
				if (j.step === 'made') this.#learnKept(j);
				else next.push(j);
				continue;
			}
			if (next[i].step !== j.step) {
				if (j.step === 'made') this.#learnKept(j);
				if (j.step === 'failed') this.#reMark(j);
			}
			next[i] = j;
		}
		this.jobs = next;
	}

	/** What the workstation has for this episode now, and again while something is on the way. */
	async refresh() {
		try {
			const r = await fetch(`${api}?entry=${this.#entry}`);
			if (r.ok) {
				const got = (await r.json()) as ClipJob[];
				this.#merge(got);
				for (const j of got) if (j.step === 'made') this.#learnKept(j);
			}
		} catch {
			// The next tick; a workstation away is said by a KEEP that gets no answer, and
			// a poll that gets one says nothing about that KEEP: its band stays till the next.
		}
	}

	#poll() {
		clearTimeout(this.#timer);
		if (!this.#alive) return;
		this.#timer = setTimeout(async () => {
			await this.refresh();
			if (
				this.jobs.some((j) => j.step === 'waiting' || j.step === 'fetching' || j.step === 'cutting')
			)
				this.#poll();
		}, POLL_MS);
	}

	start() {
		void this.refresh().then(() => {
			if (this.jobs.some((j) => j.step !== 'made' && j.step !== 'failed')) this.#poll();
		});
	}

	stopPolling() {
		this.#alive = false;
		clearTimeout(this.#timer);
	}
}
