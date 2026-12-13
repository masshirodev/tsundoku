import { hostname } from 'node:os';
import type { Edition } from '../../library/start.ts';

export { fileName } from '../../library-file/name.ts';

/**
 * What this install calls itself in a library file and in its name
 * (doc/LIBRARY-FILE.md, "The file's name"): a computer's name, or the browser
 * the library lives in. The phone app's is the phone's model, which only its
 * native side knows, so the page says it; a plain word when nobody did.
 */
export function installName(
	edition: Edition,
	agent: string = globalThis.navigator?.userAgent ?? '',
	model: unknown = null
): string {
	if (edition === 'self') return hostname() || 'computer';
	if (edition === 'local')
		return typeof model === 'string' && /[a-z0-9]/i.test(model) ? model.slice(0, 100) : 'phone';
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
