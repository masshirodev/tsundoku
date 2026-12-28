import { beforeEach, describe, expect, it } from 'vitest';

// Before anything imports db.ts: getDb() reads this once and memoises.
process.env.DATABASE_PATH = ':memory:';
process.env.KUMIKO_URL = 'https://kumiko.test';
process.env.KUMIKO_TOKEN = 'test-token';
process.env.KUMIKO_DECK = 'fdk_test';

const { getDb } = await import('$lib/server/db');
const { seedSample } = await import('$lib/server/fixtures');
const mining = await import('$lib/server/languages/ja/mining');
const { INCOGNITO_COOKIE } = await import('$lib/server/prefs');
const { POST } = await import('../src/routes/api/lookups/+server');

const db = getDb();
seedSample(db, Date.UTC(2026, 8, 24));
const seriesOf = (title: string) =>
	(db.prepare(`SELECT id FROM series WHERE title = ?`).get(title) as { id: number }).id;
const visible = seriesOf('Chainsaw Man');
const hidden = (
	db
		.prepare(
			`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id WHERE r.hidden = 1 LIMIT 1`
		)
		.get() as { id: number }
).id;
const day = Date.UTC(2026, 8, 24, 12);
const look = (series: number, lemma: string, surface: string, at: number, sentence = '') =>
	mining.logLookup(
		{
			seriesId: series,
			entryId: null,
			place: 'P. 14',
			lemma,
			surface,
			reading: null,
			pos: '名詞',
			sentence: sentence || `この${surface}を見た。`
		},
		true,
		at
	);

/** A Kumiko that answers with a note id, or refuses from the `failFrom`th card on. */
function fakeKumiko(failFrom = Infinity) {
	const sent: { url: string; body: Record<string, unknown>; auth: string }[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		if (sent.length >= failFrom) return new Response('down', { status: 503 });
		sent.push({
			url,
			body: JSON.parse(String(init.body)),
			auth: String((init.headers as Record<string, string>).authorization)
		});
		return Response.json({ note: { id: `note-${sent.length}` } });
	}) as unknown as typeof fetch;
	return { sent, fetcher };
}

describe('mining', () => {
	it('logs lookups only in a series the viewer can see', () => {
		expect(
			mining.logLookup(
				{
					seriesId: hidden,
					entryId: null,
					place: '',
					lemma: '夕立',
					surface: '夕立',
					reading: null,
					pos: '名詞',
					sentence: ''
				},
				false
			)
		).toBe(false);
		expect(look(visible, '描く', '描いた', day, 'この絵、本当に君が描いたのか？')).toBe(true);
		look(visible, '描く', '描いた', day + 60_000, 'この絵、本当に君が描いたのか？');
		look(visible, '東門', '東門', day + 120_000, '明後日の十時に、東門へ。');
		look(visible, 'は', 'は', day + 180_000);
		look(hidden, '夕立', '夕立', day + 240_000);
	});

	it('offers what was looked up, newest first, without particles, hidden only with reveal', () => {
		const shown = mining.candidates(false);
		expect(shown.map((c) => c.lemma)).toEqual(['東門', '描く']);
		const drew = shown[1];
		expect(drew).toMatchObject({
			surface: '描いた',
			before: 'この絵、本当に君が',
			word: '描いた',
			after: 'のか？',
			lookups: 2,
			where: 'P. 14',
			pending: false
		});
		expect(mining.candidates(true).map((c) => c.lemma)).toContain('夕立');
		expect(mining.candidates(true).find((c) => c.lemma === '夕立')?.series.hidden).toBe(true);
	});

	it('sends only what was approved, records what was rejected, and offers neither again', async () => {
		const k = fakeKumiko();
		const r = await mining.decide({ approve: ['描く'], reject: ['東門'] }, k.fetcher);
		expect(r).toEqual({ sent: 1, failed: 0, refused: 0, rejected: 1, setUp: true });
		expect(k.sent).toHaveLength(1);
		expect(k.sent[0].url).toBe('https://kumiko.test/api/flashcards/notes');
		expect(k.sent[0].auth).toBe('Bearer test-token');
		expect(k.sent[0].body).toMatchObject({ front: '描く', noteType: 'basic', deckId: 'fdk_test' });
		expect(String(k.sent[0].body.tags)).toMatch(/^tsundoku,chainsaw-man$/);
		expect(String(k.sent[0].body.back)).toContain('この絵、本当に君が描いたのか？');
		expect(mining.candidates(false).map((c) => c.lemma)).toEqual([]);
		expect(mining.sentCount()).toBe(1);
		// Looked up again later: still decided, not offered again.
		look(visible, '描く', '描く', day + 999_000);
		expect(mining.candidates(false)).toEqual([]);
	});

	it('keeps approvals Kumiko didn’t take, and RETRY sends them', async () => {
		look(visible, '等身大', '等身大', day + 1_000_000);
		look(visible, '所望', '所望', day + 1_100_000);
		const down = fakeKumiko(0);
		const r = await mining.decide({ approve: ['等身大', '所望'], reject: [] }, down.fetcher);
		expect(r).toMatchObject({ sent: 0, failed: 2 });
		expect(
			mining
				.candidates(false)
				.filter((c) => c.pending)
				.map((c) => c.lemma)
				.sort()
		).toEqual(['所望', '等身大'].sort());
		const up = fakeKumiko();
		expect(await mining.flushPending(up.fetcher)).toMatchObject({ sent: 2, failed: 0 });
		expect(mining.candidates(false)).toEqual([]);
		expect(mining.sentCount()).toBe(3);
	});

	it('sends nothing, and keeps the approvals, until Kumiko is set up', async () => {
		look(visible, '執事', '執事', day + 2_000_000);
		const token = process.env.KUMIKO_TOKEN;
		delete process.env.KUMIKO_TOKEN;
		const k = fakeKumiko();
		expect(await mining.decide({ approve: ['執事'], reject: [] }, k.fetcher)).toMatchObject({
			sent: 0,
			setUp: false
		});
		expect(k.sent).toHaveLength(0);
		process.env.KUMIKO_TOKEN = token;
		expect(mining.candidates(false).find((c) => c.lemma === '執事')?.pending).toBe(true);
	});

	it('logs a lookup only from a pack with mining, and reads one naming no pack as Japanese', () => {
		const rows = (lemma: string) =>
			(db.prepare(`SELECT COUNT(*) AS n FROM lookups WHERE lemma = ?`).get(lemma) as { n: number })
				.n;
		const at = day + 3_000_000;
		const lookup = (pack: string | undefined, lemma: string) =>
			mining.logLookup(
				{
					pack,
					seriesId: visible,
					entryId: null,
					place: '¶ 3',
					lemma,
					surface: lemma,
					reading: null,
					pos: 'verb',
					sentence: `He would ${lemma} it back.`
				},
				false,
				at
			);
		// English has no mining: nothing is inserted, though the series is visible.
		expect(lookup('en', 'give')).toBe(false);
		// A name no pack has is refused, not taken for the default pack.
		expect(lookup('xx', 'give')).toBe(false);
		expect(lookup('', 'give')).toBe(false);
		expect(rows('give')).toBe(0);
		// Japanese logs as before, named or not.
		expect(lookup('ja', '返す')).toBe(true);
		expect(lookup(undefined, '返す')).toBe(true);
		expect(rows('返す')).toBe(2);
	});
});

describe('the HIDDEN chip on a word', () => {
	it('is the hidden rule itself: a series made public out of a hidden root is not hidden, its own flag is', () => {
		const inHiddenRoot = db
			.prepare(
				`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
				WHERE r.hidden = 1 AND s.hidden = 0 AND s.id <> ? LIMIT 1`
			)
			.pluck()
			.get(hidden) as number;
		const own = seriesOf('Chainsaw Man');
		const other = db
			.prepare(
				`SELECT s.id FROM series s JOIN roots r ON r.id = s.root_id
				WHERE r.hidden = 0 AND s.hidden = 0 AND s.id <> ? LIMIT 1`
			)
			.pluck()
			.get(own) as number;
		db.prepare(`UPDATE series SET public = 1 WHERE id = ?`).run(inHiddenRoot);
		db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(other);
		try {
			look(inHiddenRoot, '霧雨', '霧雨', day + 900_000);
			look(other, '木漏れ日', '木漏れ日', day + 960_000);
			const shown = mining.candidates(false).find((c) => c.lemma === '霧雨');
			// Offered with reveal off, and not marked: the chip would tell its root is hidden.
			expect(shown?.series.hidden).toBe(false);
			expect(mining.candidates(true).find((c) => c.lemma === '霧雨')?.series.hidden).toBe(false);
			expect(mining.candidates(false).map((c) => c.lemma)).not.toContain('木漏れ日');
			expect(mining.candidates(true).find((c) => c.lemma === '木漏れ日')?.series.hidden).toBe(true);
		} finally {
			db.prepare(`UPDATE series SET public = 0 WHERE id = ?`).run(inHiddenRoot);
			db.prepare(`UPDATE series SET hidden = 0 WHERE id = ?`).run(other);
			db.prepare(`DELETE FROM lookups WHERE lemma IN ('霧雨', '木漏れ日')`).run();
		}
	});
});

describe('POST /api/lookups', () => {
	const cookies = (incognito = false) => ({
		get: (name: string) => (incognito && name === INCOGNITO_COOKIE ? '1' : undefined)
	});
	const post = async (body: Record<string, unknown>, incognito = false) => {
		const res = await POST({
			request: new Request('http://x/api/lookups', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			}),
			cookies: cookies(incognito)
		} as unknown as Parameters<typeof POST>[0]);
		return { status: res.status, body: (await res.json()) as { logged: boolean; nth: number } };
	};
	const body = (lemma: string, extra: Record<string, unknown> = {}) => ({
		seriesId: visible,
		entryId: null,
		place: '¶ 1',
		lemma,
		surface: lemma,
		pos: '',
		sentence: '',
		at: day + 4_000_000,
		...extra
	});
	const rows = (lemma: string) =>
		(db.prepare(`SELECT COUNT(*) AS n FROM lookups WHERE lemma = ?`).get(lemma) as { n: number }).n;

	it('answers a pack without mining 200 and not logged, so a device does not keep resending it', async () => {
		// flushLookups drops a body on success or 404 and keeps any other answer.
		expect(await post(body('take', { pack: 'en' }))).toEqual({
			status: 200,
			body: { logged: false, nth: 0, session: 0 }
		});
		expect(await post(body('take', { pack: 'xx' }))).toMatchObject({
			status: 200,
			body: { logged: false }
		});
		expect(rows('take')).toBe(0);
	});

	it('logs a body with no pack as Japanese: what a device queued before the panel sent one', async () => {
		expect(await post(body('取る'))).toMatchObject({ status: 200, body: { logged: true, nth: 1 } });
		expect(await post(body('取る', { pack: 'ja' }))).toMatchObject({
			status: 200,
			body: { logged: true, nth: 2 }
		});
		expect(rows('取る')).toBe(2);
	});

	it('still logs nothing in incognito', async () => {
		expect(await post(body('取る', { pack: 'ja' }), true)).toMatchObject({
			status: 200,
			body: { logged: false }
		});
		expect(rows('取る')).toBe(2);
	});
});

describe('Kumiko typed in SETTINGS', () => {
	const env = { token: process.env.KUMIKO_TOKEN, deck: process.env.KUMIKO_DECK };
	const restore = async () => {
		const { removeKumiko } = await import('$lib/server/service-tokens');
		removeKumiko();
		process.env.KUMIKO_TOKEN = env.token;
		process.env.KUMIKO_DECK = env.deck;
	};

	it('sends with the token and deck typed here when the environment names no token', async () => {
		const { saveKumiko } = await import('$lib/server/service-tokens');
		try {
			delete process.env.KUMIKO_TOKEN;
			delete process.env.KUMIKO_DECK;
			expect(mining.kumiko()).toBeNull();
			expect(saveKumiko('plant-kumiko-typed-7k7k', 'plant-deck-typed')).toBe('ok');
			// Kumiko's address stays the environment's.
			expect(mining.kumiko()).toEqual({
				url: 'https://kumiko.test',
				token: 'plant-kumiko-typed-7k7k',
				deck: 'plant-deck-typed'
			});
			look(visible, '手袋', '手袋', day + 4_000_000);
			const k = fakeKumiko();
			// What waited from an earlier case goes too: every send carries the typed pair.
			expect(await mining.decide({ approve: ['手袋'], reject: [] }, k.fetcher)).toMatchObject({
				failed: 0,
				setUp: true
			});
			expect(k.sent.some((c) => String(c.body.front).includes('手袋'))).toBe(true);
			for (const c of k.sent) {
				expect(c.auth).toBe('Bearer plant-kumiko-typed-7k7k');
				expect(c.body.deckId).toBe('plant-deck-typed');
			}
		} finally {
			await restore();
		}
	});

	it('the environment’s pair wins as soon as it names a token, its own deck or none', async () => {
		const { saveKumiko } = await import('$lib/server/service-tokens');
		try {
			expect(saveKumiko('plant-kumiko-typed-7k7k', 'plant-deck-typed')).toBe('ok');
			process.env.KUMIKO_TOKEN = 'plant-kumiko-env-5e5e';
			process.env.KUMIKO_DECK = 'plant-deck-env';
			expect(mining.kumiko()).toMatchObject({
				token: 'plant-kumiko-env-5e5e',
				deck: 'plant-deck-env'
			});
			// A token in the environment with no deck is not half the screen's.
			delete process.env.KUMIKO_DECK;
			expect(mining.kumiko()).toBeNull();
		} finally {
			await restore();
		}
	});
});

describe('sending to Kumiko, word by word', () => {
	/**
	 * A stand-in Kumiko that answers each word as the case says, and records
	 * every POST with its idempotency key. Like Kumiko's notes API it makes one
	 * note per key: a key it has seen answers the note it made then.
	 */
	type Answer = 'note' | number | 'down' | 'lands-then-down' | 'no-id';
	function kumiko(answer: (front: string, n: number) => Answer, slow = 0) {
		const posts: { front: string; key: string | null }[] = [];
		const notes = new Map<string, string>();
		const fetcher = (async (_url: string, init: RequestInit) => {
			const front = String(JSON.parse(String(init.body)).front);
			const key = new Headers(init.headers).get('idempotency-key');
			posts.push({ front, key });
			if (slow) await new Promise((r) => setTimeout(r, slow));
			const a = answer(front, posts.filter((p) => p.front === front).length);
			if (a === 'down') throw new TypeError('fetch failed');
			if (typeof a === 'number') return new Response('no', { status: a });
			if (a === 'no-id') return Response.json({});
			const id = (key && notes.get(key)) ?? `note-${notes.size + 1}`;
			if (key) notes.set(key, id);
			// The note is made, and the answer never arrives: a timeout that landed.
			if (a === 'lands-then-down') throw new DOMException('timed out', 'TimeoutError');
			return Response.json({ note: { id } });
		}) as unknown as typeof fetch;
		return { posts, notes, fetcher };
	}
	const approve = (...lemmas: string[]) =>
		lemmas.forEach((l, i) =>
			db
				.prepare(`INSERT INTO mined (lemma, status, decided_at) VALUES (?, 'pending', ?)`)
				.run(l, i + 1)
		);
	const status = (lemma: string) =>
		db.prepare(`SELECT status FROM mined WHERE lemma = ?`).pluck().get(lemma);
	/** What a word's row remembers of a refusal: when, and Kumiko's answer. */
	const refusal = (lemma: string) =>
		db.prepare(`SELECT failed_at, error FROM mined WHERE lemma = ?`).get(lemma);
	const none = { failed_at: null, error: null };
	const postsOf = (k: { posts: { front: string }[] }, front: string) =>
		k.posts.filter((p) => p.front === front).length;

	beforeEach(() => {
		db.prepare(`DELETE FROM mined`).run();
	});

	it('sends each word with a key of its own, ASCII, the same on RETRY after a timeout that landed', async () => {
		approve('手紙', '夕焼け');
		const k = kumiko((front, n) => (front === '手紙' && n === 1 ? 'lands-then-down' : 'note'));
		// The first word's note is made, its answer lost: the pass stops, both kept.
		expect(await mining.flushPending(k.fetcher)).toEqual({
			sent: 0,
			failed: 2,
			refused: 0,
			setUp: true
		});
		expect(status('手紙')).toBe('pending');
		expect(await mining.flushPending(k.fetcher)).toMatchObject({ sent: 2, failed: 0 });
		const tegami = k.posts.filter((p) => p.front === '手紙');
		expect(tegami).toHaveLength(2);
		expect(tegami[0].key).toBe(mining.wordKey('fdk_test', '手紙'));
		expect(tegami[0].key).toMatch(/^[\x21-\x7e]+$/);
		expect(tegami[1].key).toBe(tegami[0].key);
		// Another word, another key; and one note each, the retried word included.
		expect(k.posts.find((p) => p.front === '夕焼け')?.key).not.toBe(tegami[0].key);
		expect(k.notes.size).toBe(2);
		expect(db.prepare(`SELECT note_id FROM mined WHERE lemma = '手紙'`).pluck().get()).toBe(
			'note-1'
		);
	});

	it('sets a word Kumiko refuses aside and remembers it, sends the rest, and no later pass asks it again', async () => {
		approve('一', '二', '三');
		const k = kumiko((front) => (front === '一' ? 400 : 'note'));
		expect(await mining.flushPending(k.fetcher, 5_000)).toEqual({
			sent: 2,
			failed: 1,
			refused: 1,
			setUp: true
		});
		expect([status('一'), status('二'), status('三')]).toEqual(['pending', 'sent', 'sent']);
		// When, at the pass's own clock, and the answer's status.
		expect(refusal('一')).toEqual({ failed_at: 5_000, error: '400' });
		expect([refusal('二'), refusal('三')]).toEqual([none, none]);
		// RETRY asks nothing: the refused word is not in its count either.
		expect(await mining.flushPending(k.fetcher, 6_000)).toEqual({
			sent: 0,
			failed: 0,
			refused: 0,
			setUp: true
		});
		// Nor does another word's SEND.
		expect(await mining.decide({ approve: ['四'], reject: [], now: 7_000 }, k.fetcher)).toEqual({
			sent: 1,
			failed: 0,
			refused: 0,
			rejected: 0,
			setUp: true
		});
		expect(k.posts.map((p) => p.front)).toEqual(['一', '二', '三', '四']);
		expect(refusal('一')).toEqual({ failed_at: 5_000, error: '400' });
		// An answer with no note id keeps its word too, and the pass goes on; it
		// is not remembered, so the next pass asks it again.
		db.prepare(`DELETE FROM mined`).run();
		approve('四', '五');
		const quiet = kumiko((front) => (front === '四' ? 'no-id' : 'note'));
		expect(await mining.flushPending(quiet.fetcher)).toMatchObject({ sent: 1, failed: 1 });
		expect([status('四'), status('五')]).toEqual(['pending', 'sent']);
		expect(refusal('四')).toEqual(none);
		expect(await mining.flushPending(quiet.fetcher)).toMatchObject({ sent: 0, failed: 1 });
		expect(postsOf(quiet, '四')).toBe(2);
	});

	it('names a refused word in the candidates, not as pending; a word Kumiko did not answer for stays pending', async () => {
		look(visible, '花火', '花火', day + 5_000_000);
		look(visible, '夕立', '夕立', day + 5_000_001);
		approve('花火', '夕立');
		// The first refused, then Kumiko goes quiet for the second.
		const k = kumiko((front) => (front === '花火' ? 422 : 'down'));
		expect(await mining.flushPending(k.fetcher, 8_000)).toEqual({
			sent: 0,
			failed: 2,
			refused: 1,
			setUp: true
		});
		const shown = mining.candidates(false);
		const of = (lemma: string) => {
			const c = shown.find((w) => w.lemma === lemma);
			return c && { pending: c.pending, refused: c.refused };
		};
		expect(of('花火')).toEqual({ pending: false, refused: { at: 8_000, error: '422' } });
		expect(of('夕立')).toEqual({ pending: true, refused: null });
	});

	it('clears a refusal when the reader marks the word again: a ✓ sends it in that pass, a ✕ rejects it', async () => {
		approve('一', '二');
		const k = kumiko((_front, n) => (n === 1 ? 400 : 'note'));
		expect(await mining.flushPending(k.fetcher, 5_000)).toMatchObject({ refused: 2 });
		expect(await mining.decide({ approve: ['一'], reject: ['二'], now: 6_000 }, k.fetcher)).toEqual(
			{ sent: 1, failed: 0, refused: 0, rejected: 1, setUp: true }
		);
		expect(
			db.prepare(`SELECT status, note_id, failed_at, error FROM mined WHERE lemma = '一'`).get()
		).toEqual({
			status: 'sent',
			note_id: 'note-1',
			failed_at: null,
			error: null
		});
		expect(status('二')).toBe('rejected');
		expect(refusal('二')).toEqual(none);
		// The ✕ holds: no pass asks a rejected word.
		await mining.flushPending(k.fetcher, 7_000);
		expect([postsOf(k, '一'), postsOf(k, '二')]).toEqual([2, 1]);
	});

	it('does not mark a word refused when a ✓ or ✕ was given on it while its POST was out', async () => {
		approve('一', '二');
		const again: Promise<unknown>[] = [];
		const k = kumiko((front, n) => {
			// The reader's newer word lands while the refused POST is out: the real
			// writer, decide(). A ✓ again on 一, a ✕ on 二.
			if (n === 1 && front === '一')
				again.push(mining.decide({ approve: ['一'], reject: [], now: 9_000 }, k.fetcher));
			if (n === 1 && front === '二')
				again.push(mining.decide({ approve: [], reject: ['二'], now: 9_001 }, k.fetcher));
			return n === 1 ? 400 : 'note';
		});
		expect(await mining.flushPending(k.fetcher, 8_000)).toEqual({
			sent: 0,
			failed: 2,
			refused: 2,
			setUp: true
		});
		await Promise.all(again);
		// The ✓ given again stood, so its own pass sent the word; the ✕ stood.
		expect(
			db.prepare(`SELECT status, failed_at, error FROM mined WHERE lemma = '一'`).get()
		).toEqual({
			status: 'sent',
			...none
		});
		expect(
			db.prepare(`SELECT status, failed_at, error FROM mined WHERE lemma = '二'`).get()
		).toEqual({
			status: 'rejected',
			...none
		});
		expect([postsOf(k, '一'), postsOf(k, '二')]).toEqual([2, 1]);
	});

	it('remembers nothing when Kumiko is not set up', async () => {
		approve('一');
		const token = process.env.KUMIKO_TOKEN;
		delete process.env.KUMIKO_TOKEN;
		try {
			const k = kumiko(() => 400);
			expect(await mining.flushPending(k.fetcher, 5_000)).toEqual({
				sent: 0,
				failed: 1,
				refused: 0,
				setUp: false
			});
			expect(k.posts).toHaveLength(0);
			expect([status('一'), refusal('一')]).toEqual(['pending', none]);
		} finally {
			process.env.KUMIKO_TOKEN = token;
		}
	});

	it('stops the pass when Kumiko is down for every word: a 5xx, the token, the rate, no answer', async () => {
		for (const down of [500, 503, 401, 403, 429, 'down'] as const) {
			db.prepare(`DELETE FROM mined`).run();
			approve('一', '二', '三');
			const k = kumiko(() => down);
			expect(await mining.flushPending(k.fetcher), String(down)).toEqual({
				sent: 0,
				failed: 3,
				refused: 0,
				setUp: true
			});
			expect(k.posts, String(down)).toHaveLength(1);
			// Kumiko down is not a refusal: nothing is remembered, and RETRY asks again.
			expect([refusal('一'), refusal('二'), refusal('三')], String(down)).toEqual([
				none,
				none,
				none
			]);
		}
	});

	it('marks a word sent with its note when a NO was given while the note was going', async () => {
		approve('一');
		let no: Promise<unknown> = Promise.resolve();
		const k = kumiko((front) => {
			// The reader's NO lands while the POST is out: the real writer, decide().
			if (front === '一') no = mining.decide({ approve: [], reject: ['一'] }, k.fetcher);
			return 'note';
		});
		expect(await mining.flushPending(k.fetcher)).toMatchObject({ sent: 1, failed: 0 });
		await no;
		// Kumiko holds the note: the row says so, and the NO's pass posts nothing more.
		expect(k.posts.map((p) => p.front)).toEqual(['一']);
		expect(db.prepare(`SELECT status, note_id FROM mined WHERE lemma = '一'`).get()).toEqual({
			status: 'sent',
			note_id: 'note-1'
		});
	});

	it('posts each word once when SEND and RETRY run at once', async () => {
		approve('一', '二');
		const k = kumiko(() => 'note', 20);
		const [a, b] = await Promise.all([
			mining.flushPending(k.fetcher),
			mining.flushPending(k.fetcher)
		]);
		expect(k.posts.map((p) => p.front)).toEqual(['一', '二']);
		expect(a.sent + b.sent).toBe(2);
		expect([status('一'), status('二')]).toEqual(['sent', 'sent']);
	});
});
