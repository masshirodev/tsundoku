import { homedir } from 'node:os';
import { pathsFor } from './fspath.ts';

/**
 * Where tsundoku keeps what isn't the code: the library, covers, trash, the
 * engine's store, OCR scratch and database snapshots (doc/DISTRIBUTION.md,
 * "One data directory").
 *
 * Everything derives from one folder, TSUNDOKU_HOME, so an install needs one
 * setting. Each folder's own variable (LIBRARY_ROOT, COVER_DIR, ...) still
 * wins over the derived default.
 *
 * Unset, TSUNDOKU_HOME is the platform's place for app data. An install that
 * keeps its data elsewhere says so itself (TSUNDOKU_HOME in .env and every
 * unit, doc/SERVING.md).
 */

type Env = Record<string, string | undefined>;
type Platform = NodeJS.Platform;

/** The platform's app-data folder for tsundoku, when TSUNDOKU_HOME is unset. */
export function defaultHome(
	platform: Platform = process.platform,
	env: Env = process.env,
	home: string = homedir()
): string {
	const p = pathsFor(platform);
	if (platform === 'win32')
		return p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'tsundoku');
	if (platform === 'darwin') return p.join(home, 'Library', 'Application Support', 'tsundoku');
	return p.join(env.XDG_DATA_HOME || p.join(home, '.local', 'share'), 'tsundoku');
}

/** Every folder tsundoku keeps, as this environment says. */
export function dataPaths(
	env: Env = process.env,
	platform: Platform = process.platform,
	home: string = homedir()
) {
	const p = pathsFor(platform);
	// A folder given by its own variable is written the same way as a derived one.
	const given = (value: string | undefined) => (value ? p.join(value) : undefined);
	const root = given(env.TSUNDOKU_HOME) ?? defaultHome(platform, env, home);
	const engineStore = given(env.ENGINE_STORE) ?? p.join(root, 'engine', 'store');
	return {
		home: root,
		library: given(env.LIBRARY_ROOT) ?? p.join(root, 'library'),
		covers: given(env.COVER_DIR) ?? p.join(root, 'covers'),
		trash: given(env.TRASH_DIR) ?? p.join(root, 'trash'),
		backups: given(env.BACKUP_DIR) ?? p.join(root, 'backups'),
		engineStore,
		novelStore: given(env.NOVEL_STORE) ?? p.join(engineStore, 'novels'),
		ocrScratch: given(env.OCR_SCRATCH) ?? p.join(root, 'ocr-scratch'),
		// Language packs: dictionaries downloaded on demand, never bundled
		// (doc/LANGUAGES.md).
		packs: given(env.PACK_DIR) ?? p.join(root, 'packs'),
		// A Python venv keeps its programs in Scripts\ on Windows, bin/ elsewhere.
		mokuro:
			given(env.MOKURO_BIN) ??
			(platform === 'win32'
				? p.join(root, 'mokuro', 'venv', 'Scripts', 'mokuro.exe')
				: p.join(root, 'mokuro', 'venv', 'bin', 'mokuro'))
	};
}

/**
 * Where IMPORT A BACKUP keeps the files it is given (doc/IMPORT-BACKUP.md):
 * the data folder's import area, never the library, so a backup is never
 * scanned as a book and never moves with the library. `IMPORT_DIR` wins, as
 * each folder's own variable does. Kept apart from dataPaths so its shape,
 * which other code and specs read whole, does not change.
 */
export function importArea(
	env: Env = process.env,
	platform: Platform = process.platform,
	home: string = homedir()
): string {
	const p = pathsFor(platform);
	return env.IMPORT_DIR
		? p.join(env.IMPORT_DIR)
		: p.join(dataPaths(env, platform, home).home, 'imports');
}

/**
 * Where highlights keep their copies (doc/HIGHLIGHTS.md): the data
 * folder's own `highlights/`, never the library, so a delete's trash never
 * takes a copy and a scan never reads one as a book. `pages/`, `clips/` and
 * `stills/` under it. `HIGHLIGHTS_DIR` wins, as each folder's own variable
 * does. Its own function, as `importArea` is, so dataPaths' shape (read whole
 * by tests/data-dirs.spec.ts and, for `home`, by the launcher under ops/)
 * does not change.
 */
export function highlightsArea(
	env: Env = process.env,
	platform: Platform = process.platform,
	home: string = homedir()
): { root: string; pages: string; clips: string; stills: string } {
	const p = pathsFor(platform);
	const root = env.HIGHLIGHTS_DIR
		? p.join(env.HIGHLIGHTS_DIR)
		: p.join(dataPaths(env, platform, home).home, 'highlights');
	return {
		root,
		pages: p.join(root, 'pages'),
		clips: p.join(root, 'clips'),
		stills: p.join(root, 'stills')
	};
}

/**
 * Where pictures chosen as covers are kept (doc/COVERS.md, "Keeping a
 * picture"): the data folder's own `cover-pictures/`. Not `COVER_DIR`, whose
 * thumbnails can be thrown away and made again, and never the library: a
 * picture of the reader's exists nowhere else. `COVER_PICTURES_DIR` wins, as
 * each folder's own variable does. Its own function, as `highlightsArea` is, so
 * dataPaths' shape does not change.
 */
export function coverPicturesArea(
	env: Env = process.env,
	platform: Platform = process.platform,
	home: string = homedir()
): string {
	const p = pathsFor(platform);
	return env.COVER_PICTURES_DIR
		? p.join(env.COVER_PICTURES_DIR)
		: p.join(dataPaths(env, platform, home).home, 'cover-pictures');
}
