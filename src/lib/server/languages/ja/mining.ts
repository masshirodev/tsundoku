import { composeCard, furigana, rankCandidates, type LookupRecord } from 'kotoba';
import { createHash } from 'node:crypto';
import { getDb } from '../../db.ts';
import { HIDDEN_SQL, VISIBLE_SQL } from '../../visibility.ts';
import { kumikoAccount } from '../../service-tokens.ts';
import { inLine, stillHolds, stopsThePass } from '../../outbound.ts';
import { lookupJmdict } from './dict.ts';
import { minesFor } from '../index.ts';

/**
 * Mining (doc/JAPANESE.md): every Japanese lookup is logged, and a lookup in a
 * pack with no mining is not (`mining` on the pack); looked-up words become
 * candidates; a candidate becomes a card in Kumiko (a flashcard app, over its
 * HTTP API) only when approved, in a
 * batch. Nothing is ever sent without approval: auto-mining floods a deck.
 *
 * kotoba decides what's worth a card (`isMineable`, through `rankCandidates`);
 * the review lists what's left newest first.
 */

export type LookupIn = {
	/** The pack the panel looked it up in; none is Japanese (`minesFor`). */
	pack?: string;
	seriesId: number;
	entryId: number | null;
	/** Where in the entry: "P. 14" on a page, "¶ 3" in a book. */
	place: string;
	lemma: string;
	surface: string;
	reading: string | null;
	pos: string;
	/** The block's or paragraph's text: what goes on the card. */
	sentence: string;
};

/**
 * Log a lookup. Only from a pack with mining, and only in a series the viewer
 * can see now (hidden ones with reveal on). Incognito never reaches here: the
 * route refuses, and it answers a pack without mining before asking this too.
 */
export function logLookup(l: LookupIn, reveal: boolean, now = Date.now()): boolean {
	if (!minesFor(l.pack)) return false;
	const db = getDb();
	const seen = db
		.prepare(
			`SELECT 1 FROM series s JOIN roots r ON r.id = s.root_id WHERE s.id = ? AND (? OR ${VISIBLE_SQL})`
		)
		.get(l.seriesId, reveal ? 1 : 0);
	if (!seen || !l.lemma) return false;
	db.prepare(
		`INSERT INTO lookups (at, series_id, entry_id, place, lemma, surface, reading, pos, sentence)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		now,
		l.seriesId,
		l.entryId,
		l.place.slice(0, 40),
		l.lemma.slice(0, 80),
		l.surface.slice(0, 80),
		l.reading?.slice(0, 80) ?? null,
		l.pos.slice(0, 40),
		l.sentence.slice(0, 400)
	);
	return true;
}

/** A local day, as a number: a reading "session" for ranking, an evening's reading. */
const dayOf = (at: number) => {
	const d = new Date(at);
	return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
};

export type Candidate = {
	lemma: string;
	surface: string;
	reading: string | null;
	/** The first sense's meanings, for the row. */
	meaning: string;
	/** The sentence it was last met in, split around the word as written there. */
	before: string;
	word: string;
	after: string;
	series: { id: number; title: string; hidden: boolean };
	/** "CH. 41 · P. 14" */
	where: string;
	lookups: number;
	lastAt: number;
	/** Approved, not in Kumiko yet: Kumiko didn't answer. Never a word Kumiko refused. */
	pending: boolean;
	/**
	 * Approved, and Kumiko answered that it won't take it: when, and its
	 * answer's status. No pass asks it again until the reader's next ✓ or ✕.
	 */
	refused: { at: number; error: string } | null;
};

type Row = {
	id: number;
	at: number;
	series_id: number;
	lemma: string;
	surface: string;
	reading: string | null;
	pos: string;
	sentence: string;
	place: string;
	title: string;
	hidden: number;
	label: string | null;
	status: string | null;
	failed_at: number | null;
	error: string | null;
};

/**
 * What's waiting for review: words looked up and not yet sent or rejected,
 * newest first. Hidden series' words only with reveal on.
 */
export function candidates(reveal: boolean): Candidate[] {
	const db = getDb();
	const rows = db
		.prepare(
			`SELECT l.id, l.at, l.series_id, l.lemma, l.surface, l.reading, l.pos, l.sentence, l.place,
				s.title, ${HIDDEN_SQL} AS hidden, e.label, m.status, m.failed_at, m.error
			FROM lookups l
			JOIN series s ON s.id = l.series_id JOIN roots r ON r.id = s.root_id
			LEFT JOIN entries e ON e.id = l.entry_id
			LEFT JOIN mined m ON m.lemma = l.lemma
			WHERE (m.status IS NULL OR m.status = 'pending') AND (? OR ${VISIBLE_SQL})
			ORDER BY l.at`
		)
		.all(reveal ? 1 : 0) as Row[];
	const byId = new Map(rows.map((r) => [r.id, r]));
	const records: LookupRecord[] = rows.map((r) => ({
		lemma: r.lemma,
		surface: r.surface,
		pos: r.pos,
		sessionId: dayOf(r.at),
		at: r.at,
		lineId: r.id
	}));
	return rankCandidates(records)
		.map((c): Candidate => {
			const r = byId.get(c.lineId!)!;
			const at = r.sentence.indexOf(r.surface);
			const entry = lookupJmdict({
				lemma: r.lemma,
				surface: r.surface,
				reading: r.reading ?? undefined
			})[0];
			return {
				lemma: c.lemma,
				surface: r.surface,
				reading: r.reading ?? entry?.kana[0] ?? null,
				meaning: entry?.senses[0]?.gloss.slice(0, 3).join('; ') ?? '',
				before: at >= 0 ? r.sentence.slice(0, at) : r.sentence,
				word: at >= 0 ? r.surface : '',
				after: at >= 0 ? r.sentence.slice(at + r.surface.length) : '',
				series: { id: r.series_id, title: r.title, hidden: r.hidden === 1 },
				where: [r.label?.toUpperCase(), r.place].filter(Boolean).join(' · '),
				lookups: c.lookups,
				lastAt: c.lastAt,
				pending: r.status === 'pending' && r.failed_at === null,
				refused:
					r.status === 'pending' && r.failed_at !== null
						? { at: r.failed_at, error: r.error ?? '' }
						: null
			};
		})
		.sort((a, b) => b.lastAt - a.lastAt);
}

/** How many words have gone to Kumiko: "31 SENT SO FAR". */
export function sentCount(): number {
	return (
		getDb().prepare(`SELECT COUNT(*) AS n FROM mined WHERE status = 'sent'`).get() as { n: number }
	).n;
}

// ---- Kumiko -----------------------------------------------------------------------

type Kumiko = { url: string; token: string; deck: string };

/**
 * Where approved words go: a deck in Kumiko (doc/JAPANESE.md). Null until set
 * up. The token and deck are the environment's (`KUMIKO_TOKEN`,
 * `KUMIKO_DECK`), else the ones typed in SETTINGS › CATALOGUES
 * (service-tokens.ts); Kumiko's address is the environment's alone.
 */
export function kumiko(): Kumiko | null {
	const { token, deck } = kumikoAccount();
	if (!token || !deck) return null;
	return { url: (process.env.KUMIKO_URL ?? 'https://kumiko.ink').replace(/\/$/, ''), token, deck };
}

/** One card (kotoba's composeCard), tagged as tsundoku's. */
function cardFor(lemma: string) {
	const db = getDb();
	const last = db
		.prepare(
			`SELECT l.surface, l.reading, l.sentence, s.title FROM lookups l JOIN series s ON s.id = l.series_id
			WHERE l.lemma = ? ORDER BY l.at DESC LIMIT 1`
		)
		.get(lemma) as
		{ surface: string; reading: string | null; sentence: string; title: string } | undefined;
	const entry = lookupJmdict({
		lemma,
		surface: last?.surface,
		reading: last?.reading ?? undefined
	})[0];
	const reading = last?.reading ?? entry?.kana[0] ?? null;
	return composeCard({
		lemma,
		reading,
		wordSegments: furigana(lemma, reading),
		glosses: entry?.senses.flatMap((s) => s.gloss) ?? [],
		speaker: null,
		annotatedSentence: last?.sentence || null,
		sentenceTranslation: null,
		enrichment: null,
		tags: `tsundoku,${slug(last?.title ?? '')}`.replace(/,$/, '')
	});
}

const slug = (t: string) =>
	t
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 40);

export type SendResult = {
	sent: number;
	failed: number;
	/**
	 * Of `failed`, the words Kumiko answered and would not take in this pass:
	 * set aside and remembered, the rest sent. `failed` and `refused` count this
	 * pass's words only; a word refused in an earlier pass is not asked, so it
	 * is in neither.
	 */
	refused: number;
	rejected: number;
	setUp: boolean;
};

/**
 * The review's SEND: rejected words are recorded; approved ones become
 * 'pending' and are sent to Kumiko one by one, each marked 'sent' only once
 * Kumiko confirms. What Kumiko doesn't answer for stays pending, for RETRY;
 * what it refuses is remembered and waits for the reader. A ✓ or ✕ given
 * again on a refused word clears its refusal: a ✓ sends it in this pass.
 */
export async function decide(
	o: { approve: string[]; reject: string[]; now?: number },
	fetcher: typeof fetch = fetch
): Promise<SendResult> {
	const db = getDb();
	const now = o.now ?? Date.now();
	const put = db.prepare(
		`INSERT INTO mined (lemma, status, decided_at) VALUES (?, ?, ?)
		ON CONFLICT (lemma) DO UPDATE SET status = excluded.status, decided_at = excluded.decided_at,
			failed_at = NULL, error = NULL
		WHERE mined.status != 'sent'`
	);
	db.transaction(() => {
		for (const l of o.reject) put.run(l, 'rejected', now);
		for (const l of o.approve) put.run(l, 'pending', now);
	}).immediate();
	const r = await flushPending(fetcher, now);
	return { ...r, rejected: o.reject.length };
}

/**
 * The idempotency key a word is sent with: the same for the same word into
 * the same deck, on every pass, so a RETRY after a timeout whose note did land
 * makes no second note. From the word's own row, not `decided_at`, which an
 * approve of a still-pending word rewrites. Hashed, since a header is Latin-1
 * and a lemma is Japanese.
 */
export const wordKey = (deck: string, lemma: string) =>
	`tsundoku-word-${createHash('sha256').update(`${deck}\0${lemma}`).digest('hex')}`;

/**
 * Send every approved word Kumiko doesn't have yet and hasn't refused. RETRY
 * is this. One pass at a time: a call made while one runs waits for it, then
 * sends what is still pending.
 *
 * A word Kumiko answers but won't take (a 4xx other than the token's or the
 * rate's) is set aside and remembered (`failed_at`, and the answer's status in
 * `error`), counts in this pass's `failed` and `refused`, and the rest go. No
 * later pass asks it again until the reader's next ✓ or ✕ on it (`decide`
 * clears it). The refusal is written only on a row that still holds the
 * decision that went (doc/SENDING.md): a ✓ or ✕ given while its POST was out
 * is the reader's newer word. An answer with no note id is not remembered:
 * it stays pending, since with the key asking again is safe. What ends the
 * pass is Kumiko not answering (a thrown fetch, a timeout) or answering for
 * every word (`stopsThePass`: a 5xx, the token's 401 or 403, the rate's
 * 429): the rest stay pending, for RETRY. A 429 is not waited out: RETRY is
 * the next try (doc/SENDING.md).
 */
export function flushPending(
	fetcher: typeof fetch = fetch,
	now = Date.now()
): Promise<{ sent: number; failed: number; refused: number; setUp: boolean }> {
	// SEND and RETRY pressed together would post a word twice before either
	// marks it. Nothing inside a pass calls flushPending: it would wait on itself.
	return inLine('kumiko', () => onePass(fetcher, now));
}

async function onePass(
	fetcher: typeof fetch,
	now: number
): Promise<{ sent: number; failed: number; refused: number; setUp: boolean }> {
	const db = getDb();
	const pending = db
		.prepare(
			`SELECT lemma, status, decided_at FROM mined
			WHERE status = 'pending' AND failed_at IS NULL ORDER BY decided_at`
		)
		.all() as { lemma: string; status: string; decided_at: number }[];
	const k = kumiko();
	if (!k) return { sent: 0, failed: pending.length, refused: 0, setUp: false };
	let sent = 0;
	let refused = 0;
	for (const word of pending) {
		const { lemma } = word;
		const card = cardFor(lemma);
		let res: Response;
		try {
			res = await fetcher(`${k.url}/api/flashcards/notes`, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${k.token}`,
					'content-type': 'application/json',
					'idempotency-key': wordKey(k.deck, lemma)
				},
				body: JSON.stringify({
					front: card.front,
					back: card.back,
					tags: card.tags,
					noteType: 'basic',
					deckId: k.deck
				}),
				signal: AbortSignal.timeout(15_000)
			});
		} catch {
			// Kumiko didn't answer (`stopsThePass(undefined)`): the rest stay pending, for RETRY.
			break;
		}
		if (stopsThePass(res.status)) break;
		if (!res.ok) {
			// This word refused: set aside and remembered, and the rest go. Not
			// over a ✓ or ✕ given while it went: that decision is the reader's.
			const held = stillHolds(word, ['status', 'decided_at']);
			db.prepare(`UPDATE mined SET failed_at = ?, error = ? WHERE lemma = ? AND ${held.sql}`).run(
				now,
				String(res.status),
				lemma,
				...held.args
			);
			refused += 1;
			continue;
		}
		const body = (await res.json().catch(() => ({}))) as { id?: string; note?: { id?: string } };
		// Sent only with Kumiko's word for it: a note id. Without one it waits.
		const id = body.note?.id ?? body.id;
		if (typeof id !== 'string') continue;
		// Whatever the word says by now: Kumiko holds the note, so the row says
		// so, with its id. A NO given while the note was going does not undo
		// the note, and a row that said rejected would hide a note Kumiko has.
		db.prepare(
			`UPDATE mined SET status = 'sent', decided_at = ?, note_id = ?, failed_at = NULL, error = NULL
			WHERE lemma = ?`
		).run(now, id, lemma);
		sent += 1;
	}
	return { sent, failed: pending.length - sent, refused, setUp: true };
}

// ---- counts the screens show ---------------------------------------------------

/** The lookup panel's footer: "3RD LOOKUP" of this word, "7 THIS SESSION" (today). */
export function lookupCounts(lemma: string, now = Date.now()): { nth: number; session: number } {
	const db = getDb();
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	const nth = (
		db.prepare(`SELECT COUNT(*) AS n FROM lookups WHERE lemma = ?`).get(lemma) as { n: number }
	).n;
	const session = (
		db.prepare(`SELECT COUNT(*) AS n FROM lookups WHERE at >= ?`).get(start.getTime()) as {
			n: number;
		}
	).n;
	return { nth, session };
}

/** The series screen's WORDS row: "14 TO REVIEW · 31 SENT". */
export function wordsOf(seriesId: number, reveal: boolean): { toReview: number; sent: number } {
	const toReview = candidates(reveal).filter((c) => c.series.id === seriesId).length;
	const sent = (
		getDb()
			.prepare(
				`SELECT COUNT(DISTINCT m.lemma) AS n FROM mined m JOIN lookups l ON l.lemma = m.lemma
				WHERE m.status = 'sent' AND l.series_id = ?`
			)
			.get(seriesId) as { n: number }
	).n;
	return { toReview, sent };
}

/** The end page's WORDS row: "7 LOOKED UP IN CH. 41" (distinct words). */
export function lookedUpIn(entryId: number): number {
	return (
		getDb()
			.prepare(`SELECT COUNT(DISTINCT lemma) AS n FROM lookups WHERE entry_id = ?`)
			.get(entryId) as { n: number }
	).n;
}
