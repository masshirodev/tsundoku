import { madeShare } from '$lib/library-file/estimate';
import { filenameFrom } from '$lib/web/download';
import type { Progress } from '$lib/server/library-file/saves';
import type { End, Out } from './out';
import { readReminder } from './remind.svelte';

/**
 * One save, from the press to the file (doc/LIBRARY-FILE.md, "Following a
 * save"). The screen draws `state`; this makes the file, follows it on the
 * server, hands it out, and says it was really saved.
 *
 * **CANCEL is said to the server, not only to the fetch**: in a tab, letting a
 * fetch go never reaches the server's worker, which would go on making the file.
 */
export type Choices = {
	pictures: boolean;
	hidden: boolean;
	password: string | null;
	/** What the file should weigh, by part: the progress bar's measure. */
	about: { text: number; pictures: number };
	/** The phone's, for the name; only THIS PHONE's server takes one. */
	model: string | null;
};

export type State =
	| { at: 'before' }
	| { at: 'making'; bytes: number; progress: Progress | null; share: number; leftMs: number | null }
	| { at: 'sheet'; bytes: number }
	| {
			at: 'saved';
			name: string;
			place: 'downloads' | null;
			bytes: number;
			when: number;
			/** Null when the server no longer says: the file is none the worse. */
			series: number | null;
			missing: number;
			/** Hidden series may be in it: only a screen with reveal on says its numbers. */
			all: boolean;
	  }
	| {
			at: 'not';
			why: Exclude<End['end'], 'saved'>;
			free: number | null;
			left: boolean;
			/** What the person chose was an earlier file, lost on the way: the library itself is as it was. */
			gone: boolean;
			pictures: boolean;
			all: boolean;
	  };

const ROUTE = '/api/library-file';
const ASK_MS = 500;
/** And each time this much more has come, so a server that waits for the page goes on. */
const ASK_EVERY = 2 * 1024 * 1024;
/** Before this, and before a twentieth of it, how long is left would be a guess. */
const GUESS_AFTER_MS = 3_000;

/** The page may be on its way out. Firefox sends such a request past the service worker (web/keepalive.js). */
const KEEPALIVE = !__WEB_EDITION__;

/** 32 hex digits. `crypto.randomUUID` is not there on plain http, where a phone reads a computer's app. */
export const newId = (): string =>
	[...crypto.getRandomValues(new Uint8Array(16))]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');

/** A save in hand. */
type Job = {
	id: string;
	out: Out;
	stop: AbortController;
	timer?: ReturnType<typeof setTimeout>;
	/** What the page has and has handed out, and as much as the server was told of. */
	got: number;
	told: number;
};

export class LibrarySaving {
	state = $state<State>({ at: 'before' });
	/** The save in hand. Anything that comes back for an older one is dropped. */
	#now: Job | null = null;

	/** Whether something would be lost by leaving. */
	get busy(): boolean {
		return this.state.at === 'making' || this.state.at === 'sheet';
	}

	async start(choices: Choices, out: Out): Promise<void> {
		if (this.busy) return;
		const id = newId();
		const now: Job = {
			id,
			out,
			stop: new AbortController(),
			got: 0,
			told: 0
		};
		this.#now = now;
		this.state = { at: 'making', bytes: 0, progress: null, share: 0, leftMs: null };
		const body = JSON.stringify({
			pictures: choices.pictures,
			hidden: choices.hidden,
			password: choices.password ?? undefined,
			follow: id,
			model: choices.model ?? undefined
		});
		// Sent once, and kept nowhere after.
		choices.password = null;
		const ours = () => this.#now === now;
		const not = (end: Exclude<End, { end: 'saved' }>) => {
			if (!ours()) return;
			this.#letGo(now);
			const free = end.end === 'full' ? end.free : null;
			this.state = {
				at: 'not',
				why: end.end,
				free,
				left: 'left' in end && end.left === true,
				gone: 'gone' in end && end.gone === true,
				pictures: choices.pictures,
				all: choices.hidden
			};
		};
		try {
			const refused = await out.begin();
			if (refused) return not(refused as Exclude<End, { end: 'saved' }>);
			if (!ours()) return;
			const res = await fetch(ROUTE, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body,
				signal: now.stop.signal
			});
			if (!res.ok || !res.body) return not({ end: 'failed' });
			const name = filenameFrom(
				res.headers.get('content-disposition'),
				'tsundoku-library.tsundoku'
			);
			this.#follow(now, choices, Date.now());
			const reader = (res.body as ReadableStream<Uint8Array<ArrayBuffer>>).getReader();
			let bytes = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (!ours()) return;
				if (done) break;
				const end = await out.write(value);
				if (!ours()) return;
				if (end) return not(end as Exclude<End, { end: 'saved' }>);
				bytes += value.length;
				now.got = bytes;
				if (bytes - now.told >= ASK_EVERY) void this.#ask(now);
				if (this.state.at === 'making') this.state.bytes = bytes;
			}
			clearTimeout(now.timer);
			const made = await this.#ask(now);
			if (!ours()) return;
			// The server counted another number of bytes: part of it was lost on the way.
			if (made && (made.state !== 'made' || made.bytes !== bytes)) return not({ end: 'failed' });
			if (out.asks) this.state = { at: 'sheet', bytes };
			const end = await out.finish(name);
			if (!ours()) return;
			if (end.end !== 'saved') return not(end);
			this.#said(id, end.name, bytes);
			this.#now = null;
			this.state = {
				at: 'saved',
				name: end.name,
				place: end.place,
				bytes,
				when: Date.now(),
				series: made?.series ?? null,
				missing: made?.missing ?? 0,
				all: choices.hidden
			};
		} catch {
			not({ end: 'failed' });
		}
	}

	/** CANCEL, and leaving the screen while a file is made. Nothing is left of it. */
	cancel(): void {
		if (this.state.at !== 'making' || !this.#now) return;
		this.#letGo(this.#now);
		this.state = { at: 'before' };
	}

	/** Back to the choices. */
	again(): void {
		if (!this.busy) this.state = { at: 'before' };
	}

	#letGo(now: Job): void {
		this.#now = null;
		clearTimeout(now.timer);
		now.stop.abort();
		now.out.drop();
		void fetch(`${ROUTE}/${now.id}`, { method: 'DELETE', keepalive: KEEPALIVE }).catch(() => {});
	}

	async #ask(now: Job): Promise<Progress | null> {
		now.told = now.got;
		try {
			const r = await fetch(`${ROUTE}/${now.id}?got=${now.got}`, { cache: 'no-store' });
			return r.ok ? ((await r.json()) as Progress) : null;
		} catch {
			return null;
		}
	}

	/**
	 * The file is the person's now; the row in SETTINGS is told. If that is lost
	 * (a takeover, a restart), the file is still there: the row keeps its old line.
	 */
	#said(id: string, name: string, bytes: number): void {
		void fetch(`${ROUTE}/${id}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name, bytes }),
			keepalive: KEEPALIVE
		})
			.then(readReminder)
			.catch(() => {});
	}

	#follow(now: Job, choices: Choices, since: number): void {
		const again = async () => {
			const progress = await this.#ask(now);
			if (this.#now !== now || this.state.at !== 'making') return;
			if (progress) {
				const about = {
					text: choices.about.text,
					pictures: choices.pictures ? choices.about.pictures : 0
				};
				const share = Math.max(this.state.share, madeShare(about, progress));
				const spent = Date.now() - since;
				this.state.progress = progress;
				this.state.share = share;
				this.state.leftMs =
					spent > GUESS_AFTER_MS && share > 0.05 ? (spent * (1 - share)) / share : null;
			}
			now.timer = setTimeout(again, ASK_MS);
		};
		void again();
	}
}
