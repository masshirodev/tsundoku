import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { version } from '$app/environment';
import { env } from '$env/dynamic/private';
import { dataPaths } from './data-dirs.ts';
import { getDb } from './db.ts';
import { join } from './fspath.ts';
import { currentLogin, friendLogin } from './auth.ts';
import { updateView } from './updates.ts';
import type Database from 'better-sqlite3';
import { HIDDEN_SQL, VISIBLE_SQL } from './visibility.ts';
import { wifiStatus } from './wifi.ts';
import { scrub, type Scrub } from './report-scrub.ts';
import { knownSecrets } from './secrets.ts';

/**
 * SAVE A REPORT (SETTINGS › 05 — LIBRARY; doc/LOGS.md): one text
 * file a friend saves and sends when something breaks. Nothing is sent by
 * itself.
 *
 * Hidden means hidden, in a file that leaves the house most of all: the logs
 * are not trusted to be clean, so everything goes through `scrub` on the way
 * in. Secrets (tokens, cookies, pairing links), the data folder's and the
 * user's paths, and every name a hidden series goes by (`hiddenNames`) come out.
 */

const LOG_LINES = 300;

/** The last `n` lines of a file, or nothing. */
function tailOf(file: string, n: number): string {
	try {
		const lines = readFileSync(file, 'utf8').split(/\r?\n/);
		return lines.slice(-n - 1).join('\n');
	} catch {
		return '';
	}
}

/**
 * The shortest chapter title or volume name taken out. `scrub` replaces a
 * string wherever it appears, so "Ch. 1", "Vol. 2" or "Extra" would take every
 * match in the log with it, and alone they name no series. A name (a title,
 * another name, what a source called it) is taken out from scrub's own three
 * characters: it is what a reader would recognise.
 */
const SHORTEST_LABEL = 6;

/** JSON lists of names, as `alt_titles` and `other_names` keep them; junk reads as none. */
function namesIn(json: string | null): string[] {
	try {
		const v = JSON.parse(json ?? '[]') as unknown;
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

/**
 * Every string a hidden series is known by that a log line can carry: its
 * titles and other names, what its source called it, its folder, its keys
 * (its own, a season's, a book's, the ones it left), its seasons' folders,
 * its chapters' titles and volumes, and the names of every Work whose parts
 * are all hidden. An engine error quotes a source's title or a key as easily
 * as the app's own title.
 */
export function hiddenNames(db: Database.Database): string[] {
	const out: string[] = [];
	const series = db
		.prepare(
			`SELECT s.id, s.title, s.path, s.alt_titles, s.source_title, s.seen_title, s.names_old,
				s.origin_key, s.former_key
			FROM series s LEFT JOIN roots r ON r.id = s.root_id WHERE ${HIDDEN_SQL}`
		)
		.all() as {
		id: number;
		title: string;
		path: string;
		alt_titles: string;
		source_title: string | null;
		seen_title: string | null;
		names_old: string;
		origin_key: string | null;
		former_key: string | null;
	}[];
	const ids = series.map((s) => s.id);
	for (const s of series)
		out.push(
			s.title,
			s.path,
			...namesIn(s.alt_titles),
			...namesIn(s.names_old),
			s.source_title ?? '',
			s.seen_title ?? '',
			s.origin_key ?? '',
			s.former_key ?? ''
		);
	if (ids.length) {
		const of = `IN (SELECT s.id FROM series s LEFT JOIN roots r ON r.id = s.root_id WHERE ${HIDDEN_SQL})`;
		for (const r of db
			.prepare(
				`SELECT origin_key AS a, source_title AS b, folder AS c FROM series_season_facts WHERE series_id ${of}
				UNION ALL SELECT origin_key, NULL, NULL FROM series_former_keys WHERE series_id ${of}
				UNION ALL SELECT eo.origin_key, eo.source_title, eo.engine_title FROM entry_origins eo
					JOIN entries e ON e.id = eo.entry_id WHERE e.series_id ${of}`
			)
			.all() as { a: string | null; b: string | null; c: string | null }[])
			out.push(r.a ?? '', r.b ?? '', r.c ?? '');
		for (const e of db.prepare(`SELECT title, volume FROM entries WHERE series_id ${of}`).all() as {
			title: string;
			volume: string;
		}[])
			out.push(...[e.title, e.volume].filter((x) => x.trim().length >= SHORTEST_LABEL));
	}
	for (const w of db
		.prepare(
			`SELECT w.name, w.other_names FROM works w
			WHERE EXISTS (SELECT 1 FROM work_series ws WHERE ws.work_id = w.id)
			AND NOT EXISTS (SELECT 1 FROM work_series ws JOIN series s ON s.id = ws.series_id
				JOIN roots r ON r.id = s.root_id WHERE ws.work_id = w.id AND ${VISIBLE_SQL})`
		)
		.all() as { name: string; other_names: string }[])
		out.push(w.name, ...namesIn(w.other_names));
	const roots = db.prepare(`SELECT path FROM roots WHERE hidden = 1`).pluck().all() as string[];
	return [...new Set([...out, ...roots].map((x) => x.trim()).filter(Boolean))];
}

/** What to take out: the secrets this process knows, and every hidden series. */
function scrubbing(): Scrub {
	const home = dataPaths().home;
	const user = process.env.USERPROFILE ?? process.env.HOME ?? '';
	return {
		secrets: knownSecrets(),
		hidden: hiddenNames(getDb()),
		paths: [
			[home, '<data>'],
			[user, '<user>']
		]
	};
}

/**
 * What runs the server. In the web edition it is the reader's browser, whose
 * user agent names it and its version; node:os has no stand-in in a tab.
 */
function system(): string {
	if (__WEB_EDITION__) return `browser, ${navigator.userAgent}`;
	return `${platform()} ${release()} ${arch()}, node ${process.versions.node}`;
}

/** The report, scrubbed whole. */
export async function buildReport(now = new Date()): Promise<string> {
	const home = dataPaths().home;
	const logs = join(home, 'logs');
	const wifi = wifiStatus();
	const updates = updateView();
	const login = currentLogin();
	let engine = 'not set';
	if (env.ENGINE_URL)
		engine = await fetch(`${env.ENGINE_URL.replace(/\/$/, '')}/capabilities`, {
			headers: env.ENGINE_TOKEN ? { authorization: `Bearer ${env.ENGINE_TOKEN}` } : {},
			signal: AbortSignal.timeout(3000)
		}).then(
			(r) => `answers (${r.status})`,
			(e: Error) => `not answering (${e.message})`
		);
	const lines = [
		`tsundoku report, ${now.toISOString()}`,
		'',
		`version     ${version}`,
		`system      ${system()}`,
		`serving     ${env.TSUNDOKU_SERVE ?? 'https'}${friendLogin() ? `, sign-in: ${login?.kind ?? 'not set up'}` : ''}`,
		`wi-fi       ${wifi ? (wifi.on ? `on, ${wifi.listening.length ? 'listening' : 'no address'}` : 'off') : 'not here'}`,
		`updates     ${updates ? (updates.available ? `${updates.available.version} out` : 'up to date') : 'off'}${updates?.error ? `, last check failed: ${updates.error}` : ''}`,
		`engine      ${engine}`,
		`flaresolver ${env.ENGINE_SOLVER_URL ? 'installed' : 'not installed'}`,
		''
	];
	const files = existsSync(logs)
		? readdirSync(logs)
				.filter((f) => f.endsWith('.log'))
				.sort()
		: [];
	for (const f of files) {
		lines.push(
			`---------------- ${f}, last ${LOG_LINES} lines`,
			tailOf(join(logs, f), LOG_LINES),
			''
		);
	}
	if (!files.length) lines.push('(no logs folder: this install keeps no logs)');
	return scrub(lines.join('\n'), scrubbing());
}
