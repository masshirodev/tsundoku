import { fileBytes, rounded, textBytes } from '../../library-file/estimate.ts';
import { fileName } from '../../library-file/name.ts';
import type { Edition } from '../../library/start.ts';
import { isTsundokuApp, isTvApp } from '../../settings/catalog.ts';
import { databasePath, getDb } from '../db.ts';
import { newestSnapshot, type NightlyCopy } from '../backup.ts';
import { installName } from './name.ts';
import { lastSaved, type LastSaved } from './record.ts';
import { goesIn } from './rule.ts';
import { whatGoesIn, type Holds } from './write.ts';

/**
 * What SETTINGS' SAVE row and the SAVE screen are told (doc/LIBRARY-FILE.md,
 * "The screen"). **With reveal off only what shows is counted at all**: a count
 * of everything that no page draws would still be in the page's data.
 */

/**
 * Who may save here, and how. A TV never does. A computer's page inside the
 * phone app saves through the app's door (`door`: SaveDoor.kt, doc/ANDROID.md,
 * "Saving a file"), which goes to Android's own sheet as THIS PHONE's file does,
 * since its WebView saves no download. An app without that door (`app`: an
 * older APK, or a WebView with no web message listener) has no way at all, and
 * a SAVE there would do nothing, so it has nothing to press.
 */
export type Saver = 'here' | 'door' | 'tv' | 'app';

/** The word the app puts after its own once its door is in (SaveDoor.AGENT_WORD). */
const DOOR = /(?:^|\s)TsundokuSave\/\d/;

/**
 * The browser's name. A request that comes to a tab's server carries none, and the
 * browser it names is the one the server runs in.
 */
export const agentOf = (request: Request): string =>
	request.headers.get('user-agent') ?? globalThis.navigator?.userAgent ?? '';
export const tvAsks = (request: Request): boolean => isTvApp(agentOf(request));

export function saverOf(on: Edition, agent: string): Saver {
	if (isTvApp(agent)) return 'tv';
	if (on === 'local' || !isTsundokuApp(agent)) return 'here';
	return DOOR.test(agent) ? 'door' : 'app';
}

/** Whether a SAVE can be pressed: here, or through the app's door. */
export const saves = (by: Saver): boolean => by === 'here' || by === 'door';

export type SaveRow = {
	by: Saver;
	last: LastSaved | null;
	/** Never saved: how big a file would be. Null once one was, and where none can be. */
	about: { series: number; text: number; all: number } | null;
};

export function saveRow(reveal: boolean, by: Saver): SaveRow {
	if (!saves(by)) return { by, last: null, about: null };
	const last = lastSaved(reveal);
	if (last) return { by, last, about: null };
	const holds = whatGoesIn(getDb(), reveal ? 'all' : 'shown');
	return {
		by,
		last,
		about: {
			series: holds.series,
			text: rounded(textBytes(holds)),
			all: rounded(fileBytes(holds, true))
		}
	};
}

export type SaveScreen = {
	by: Saver;
	/** The file with no hidden series: with reveal off, the only one there is. */
	shown: Holds;
	/** With them in, marked: reveal on, and only when there are some. */
	all: Holds | null;
	/** Before it is made. Afterwards the answer's own name is the true one. */
	name: string;
	/** What the chapters kept here take, of the series the screen shows. 0 says nothing. */
	kept: number;
};

export function saveScreen(on: Edition, reveal: boolean, by: Saver, at: Date): SaveScreen {
	const db = getDb();
	const all = reveal ? whatGoesIn(db, 'all') : null;
	return {
		by,
		shown: whatGoesIn(db, 'shown'),
		all: all && all.hidden > 0 ? all : null,
		name: fileName(installName(on), at),
		kept: (
			db
				.prepare(
					// A picked folder's files stay where they are: nothing of them is in a browser.
					`SELECT COALESCE(SUM(e.bytes), 0) AS n FROM entries e JOIN series s ON s.id = e.series_id
					JOIN roots r ON r.id = s.root_id
					WHERE e.available = 1 AND s.in_library = 1 AND ${goesIn(reveal ? 'all' : 'shown').series}
						${on === 'self' ? '' : `AND COALESCE(s.origin_key, '') NOT LIKE 'folder:%'`}`
				)
				.get() as { n: number }
		).n
	};
}

/** The last answer, for a disk that takes longer to wake than a page should wait. */
let known: NightlyCopy | null = null;
const WAIT_MS = 300;

/**
 * The NIGHTLY COPY row: a self-hosted computer's only, and only when there is a
 * copy. The folder is named to whoever reads this at that computer.
 */
export async function nightlyCopy(
	on: Edition,
	atComputer: boolean
): Promise<(Omit<NightlyCopy, 'dir'> & { dir: string | null }) | null> {
	if (on !== 'self') return null;
	const read = newestSnapshot(databasePath()).then((c) => (known = c));
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<NightlyCopy | null>((resolve) => {
		timer = setTimeout(() => resolve(known), WAIT_MS);
	});
	const copy = await Promise.race([read, late]);
	clearTimeout(timer);
	return copy && { ...copy, dir: atComputer ? copy.dir : null };
}
