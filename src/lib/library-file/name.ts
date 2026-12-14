/** What an open's job is called, on the band and in the log: a library file is never a backup. */
export const FILE_LABEL = 'LIBRARY FILE';

/**
 * `tsundoku-<install>-<day>.tsundoku`: never a title or a count, nor whether
 * anything in it is hidden (doc/LIBRARY-FILE.md, "The file's name"). Here and
 * not beside the writer, so the SAVE screen can show the name before there is a
 * file. The day is the one of whoever asks, in their own time zone.
 */
export function fileName(install: string, at: Date): string {
	const safe = install
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, 60)
		.replace(/^-+|-+$/g, '');
	const two = (n: number) => String(n).padStart(2, '0');
	const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
	return `tsundoku-${safe || 'library'}-${day}.tsundoku`;
}
