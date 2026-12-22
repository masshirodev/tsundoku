import { describe, expect, it, vi } from 'vitest';
import { scrub } from '../src/lib/server/report-scrub.ts';

// report.ts reads SvelteKit's private env, as tests/secrets.spec.ts stands it in.
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
process.env.DATABASE_PATH = ':memory:';

const s = {
	secrets: ['tok-AbCdEf123456', 'eng-secret-0001'],
	hidden: ['Secret Series', 'C:/Users/ami/AppData/Local/tsundoku/library/Hidden/Secret Series'],
	paths: [
		['C:/Users/ami/AppData/Local/tsundoku', '<data>'],
		['C:/Users/ami', '<user>']
	] as [string, string][]
};

describe('a report’s scrubbing: hidden means hidden, in a file that leaves the house', () => {
	it('takes out tokens, cookies and pairing links, whatever their values', () => {
		const out = scrub(
			[
				'signed in with tok-AbCdEf123456',
				'cookie: tsundoku_session=abc123def; tsundoku_paired=zzz',
				// Named for its origin (pairing.ts, pairedCookie).
				'cookie: tsundoku_paired_42143=yyy; tsundoku_paired_s443=xxx',
				'GET /pair/PoJ8cBL1qtir9cPx 303',
				'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9xyz'
			].join('\n'),
			s
		);
		expect(out).not.toMatch(
			/tok-AbCdEf123456|abc123def|zzz|yyy|xxx|PoJ8cBL1qtir9cPx|eyJhbGciOiJIUzI1NiJ9/
		);
		expect(out).toContain('tsundoku_paired_42143=[secret]; tsundoku_paired_s443=[secret]');
		expect(out).toContain('/pair/[code]');
		expect(out).toContain('tsundoku_session=[secret]');
	});

	it('takes out every hidden title and folder, whatever the case or slashes', () => {
		const out = scrub(
			[
				'scanning C:\\Users\\ami\\AppData\\Local\\tsundoku\\library\\Hidden\\Secret Series\\ch1.cbz',
				'imported "secret series" (3 chapters)',
				'imported "Open Series"'
			].join('\n'),
			s
		);
		expect(out.toLowerCase()).not.toContain('secret series');
		expect(out).toContain('Open Series');
	});

	it('shortens the data folder and the user’s home', () => {
		const out = scrub(
			'reading C:/Users/ami/AppData/Local/tsundoku/tsundoku.sqlite and C:\\Users\\ami\\Downloads',
			s
		);
		expect(out).toBe('reading <data>/tsundoku.sqlite and <user>\\Downloads');
	});
});

describe('what a report takes out of a hidden series, beyond its title and folder', async () => {
	const { getDb } = await import('$lib/server/db');
	const { hiddenNames } = await import('$lib/server/report');
	const db = getDb();
	db.exec(`
		INSERT INTO roots (id, name, path) VALUES (1, 'Mihon', '/lib/Mihon');
		INSERT INTO series (id, root_id, title, kind, added_at, path, hidden, alt_titles, source_title,
			origin_key, former_key) VALUES
			(1, 1, 'Moonlit Garden', 'manga', 1, '/lib/Mihon/Moonlit Garden', 1,
				'["Tsukiyo no Niwa", "MG"]', 'Moonlit Garden (Official)', 'mihon:777:/manga/moonlit',
				'mihon:555:/m/old-moonlit'),
			(2, 1, 'Moonlit', 'manga', 1, '/lib/Mihon/Moonlit', 0, '[]', NULL, 'mihon:777:/manga/open', NULL),
			(3, 1, 'Second Hidden', 'manga', 1, '', 1, '[]', NULL, NULL, NULL);
		INSERT INTO series_season_facts (series_id, season, origin_key, source_title) VALUES
			(1, 2, 'aniyomi:888:/anime/moon-s2', 'Garden Under The Moon S2');
		INSERT INTO entries (id, series_id, position, label, title, volume, added_at) VALUES
			(10, 1, 1, 'Ch. 1', 'The Night Gardener', 'Book of Petals', 1),
			(11, 1, 2, 'Ch. 2', 'Ch. 2', 'Vol 1', 1),
			(20, 2, 1, 'Ch. 1', 'Ch. 1', '', 1);
		INSERT INTO entry_origins (entry_id, origin_key, source_title) VALUES
			(10, 'mihon:999:/manga/petals-one-shot', 'Petals One Shot');
		INSERT INTO works (id, name, created_at, order_mode, other_names) VALUES
			(1, 'The Garden Saga', 1, 'hand', '["Niwa Saga"]'),
			(2, 'Half Seen Saga', 2, 'hand', '[]');
		INSERT INTO work_series (work_id, series_id, position) VALUES (1, 1, 1), (1, 3, 2), (2, 2, 1);
	`);
	const lines = [
		'engine: search "Tsukiyo no Niwa" failed',
		'engine: Moonlit Garden (Official) answered 3 chapters',
		'downloads: mihon:777:/manga/moonlit 2 queued',
		'move: left mihon:555:/m/old-moonlit',
		'seasons: aniyomi:888:/anime/moon-s2 "Garden Under The Moon S2"',
		'reader: opened The Night Gardener in Book of Petals',
		'books: mihon:999:/manga/petals-one-shot Petals One Shot',
		'works: The Garden Saga, also Niwa Saga'
	];

	it('takes out its other names, what its source said, its keys, its chapters and its Work all hidden', () => {
		const out = scrub(lines.join('\n'), { secrets: [], hidden: hiddenNames(db), paths: [] });
		for (const gone of [
			'Tsukiyo no Niwa',
			'Official',
			'mihon:777:/manga/moonlit',
			'old-moonlit',
			'moon-s2',
			'Garden Under The Moon S2',
			'The Night Gardener',
			'Book of Petals',
			'petals-one-shot',
			'Petals One Shot',
			'The Garden Saga',
			'Niwa Saga'
		])
			expect(out, gone).not.toContain(gone);
		expect(out.split('\n')).toHaveLength(lines.length);
	});

	it("leaves a visible series' look-alike title, its key, a short label and a Work it shows a part of", () => {
		const names = hiddenNames(db);
		const out = scrub(
			[
				'opened Moonlit',
				'downloads: mihon:777:/manga/open',
				'reader: Ch. 2 of Vol 1, MG',
				'works: Half Seen Saga'
			].join('\n'),
			{ secrets: [], hidden: names, paths: [] }
		);
		expect(out).toBe(
			[
				'opened Moonlit',
				'downloads: mihon:777:/manga/open',
				'reader: Ch. 2 of Vol 1, MG',
				'works: Half Seen Saga'
			].join('\n')
		);
		// The short ones are left by length: a chapter label and a volume under six
		// characters, and scrub's own floor for a name under three.
		expect(names).not.toContain('Ch. 2');
		expect(names).not.toContain('Vol 1');
	});
});
