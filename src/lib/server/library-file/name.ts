import { hostname } from 'node:os';
import type { Edition } from '../../library/start.ts';

/**
 * What this install calls itself in a library file and in its name
 * (doc/LIBRARY-FILE.md, "The file's name"): a computer's name, or the browser
 * the library lives in. The phone app's is a plain word: the server in it is
 * not told the phone's model.
 */
export function installName(
	edition: Edition,
	agent: string = globalThis.navigator?.userAgent ?? ''
): string {
	if (edition === 'self') return hostname() || 'computer';
	if (edition === 'local') return 'phone';
	// Edge and Opera say Chrome too, and every one of them says Safari.
	const names: [RegExp, string][] = [
		[/firefox\//i, 'firefox'],
		[/edg[a-z]*\//i, 'edge'],
		[/opr\//i, 'opera'],
		[/chrom(e|ium)\//i, 'chrome'],
		[/safari\//i, 'safari']
	];
	return `web-${names.find(([r]) => r.test(agent))?.[1] ?? 'browser'}`;
}

/**
 * `tsundoku-<install>-<day>.tsundoku`: never a title or a count, nor whether
 * anything in it is hidden. The day is this computer's.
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
