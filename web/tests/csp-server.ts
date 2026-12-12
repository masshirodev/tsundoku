/**
 * The web edition's Content-Security-Policy (doc/WEB-EDITION.md, "The
 * Content-Security-Policy"), three policies, and a static host that sends
 * them: build-web/ served as web/serve.js serves it (the shell for any
 * address, byte ranges for the engine's jar), the engine worker and the novel
 * plugins' box each with its own policy and every other answer with the
 * page's, as the Caddy site block sends them, and every violation report the
 * browsers post kept for the test.
 *
 * Used by web/tests/csp.e2e.ts and novels.e2e.ts on ports of their own, and by hand to run the
 * whole web suite against a host carrying the policy (doc/WEB-EDITION.md,
 * "How the policy was fitted"):
 *
 *   node web/tests/csp-server.ts --port 4185 --mode report-only --log <file.jsonl>
 *   PLAYWRIGHT_NO_SERVER=1 yarn run test:web
 *
 * Self-contained (no imports but Node's), so Node runs it as it stands.
 */
import { appendFileSync, createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';

/** CheerpJ's CDN: its loader, runtime and the JDK's classes (web/engine-worker.js). */
const CHEERPJ = 'https://cjrtnc.leaningtech.com';

/**
 * The policy for everything but the engine worker and the plugin box: the shell and every page,
 * the service worker and the server worker. Each source is here for something
 * the edition really loads; doc/WEB-EDITION.md says what, and how it was
 * measured.
 */
export const CSP: Record<string, string[]> = {
	'default-src': ["'self'"],
	// The shell's inline scripts change with every build (its version,
	// SvelteKit's start): no hash in a host's fixed header can name them.
	'script-src': ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", 'https://apis.google.com'],
	'style-src': ["'self'", "'unsafe-inline'"],
	// Catalogues' pictures drawn straight from their hosts: AniList's covers on
	// the links screen, TMDB's backdrop on a film's stage. A list would miss
	// the next catalogue, as connect-src would; a picture runs no script.
	'img-src': ["'self'", 'blob:', 'data:', 'https:'],
	'font-src': ["'self'", 'data:'],
	// The server worker reads a site straight when no fetcher answers: any
	// repository, catalogue or cloud service that allows it.
	'connect-src': ["'self'", 'https:', 'data:'],
	// An episode: every address is this origin's, and hls.js plays one by
	// attaching a `blob:` made here. `default-src` alone would refuse that.
	'media-src': ["'self'", 'blob:'],
	'worker-src': ["'self'", 'blob:'],
	// The box novel plugins run in (FRAME_CSP), and Google's picker.
	'frame-src': ["'self'", 'https://docs.google.com'],
	'manifest-src': ["'self'"],
	'object-src': ["'none'"],
	'base-uri': ["'none'"],
	'form-action': ["'self'"],
	'frame-ancestors': ["'none'"]
};

/**
 * The engine worker's own (`/engine-worker.js`): CheerpJ from its CDN, which
 * compiles Java to JavaScript as it runs (`new Function`), and the script
 * sandbox it makes, a `data:` worker that takes this policy and runs an
 * extension's script with `eval` (web/script-sandbox.js).
 */
export const ENGINE_CSP: Record<string, string[]> = {
	'default-src': ["'self'"],
	'script-src': ["'self'", "'unsafe-eval'", "'wasm-unsafe-eval'", CHEERPJ],
	'connect-src': ["'self'", CHEERPJ],
	'worker-src': ['data:']
};

/**
 * The plugin box's own (`/plugin-frame.html`, doc/NOVELS.md, "The browser
 * host"). The page carries the same rules in a `<meta>` of its own, since no
 * host has to send any; this says who may frame it, which a `<meta>` can't,
 * and the page's policy would refuse it: its `frame-ancestors` is nobody, and
 * it has no `'unsafe-eval'`, which a plugin is compiled with.
 */
export const FRAME_CSP: Record<string, string[]> = {
	'default-src': ["'none'"],
	'script-src': ["'unsafe-inline'", "'unsafe-eval'", 'blob:'],
	'worker-src': ['blob:'],
	'frame-ancestors': ["'self'"]
};

/** A policy as one header value, its directives in the order given. */
export const policyText = (csp: Record<string, string[]>) =>
	Object.entries(csp)
		.map(([name, sources]) => [name, ...sources].join(' '))
		.join('; ');

/** The policies as the Caddy site block sends them. */
export const POLICY = policyText(CSP);
export const ENGINE_POLICY = policyText(ENGINE_CSP);
export const FRAME_POLICY = policyText(FRAME_CSP);

/** The one path that takes ENGINE_POLICY, and the one that takes FRAME_POLICY. */
export const ENGINE_PATH = '/engine-worker.js';
export const FRAME_PATH = '/plugin-frame.html';

/**
 * A worker of this host's own, for the test only, served with ENGINE_POLICY
 * as the engine worker is: it makes the script sandbox the way the engine
 * worker does, where the test can talk to it (web/tests/csp.e2e.ts).
 */
export const ENGINE_PROBE_PATH = '/__engine-policy-probe.js';
const ENGINE_PROBE = `onmessage = ({ data }) => {
	const sandbox = new Worker('data:text/javascript,' + encodeURIComponent(data.source));
	sandbox.onmessage = (e) => postMessage(e.data);
	sandbox.onerror = (e) => { e.preventDefault(); postMessage('refused: ' + (e.message || 'the sandbox failed')); };
	sandbox.postMessage(data.script);
};`;

/** Where the browsers post their reports, on this host. */
export const REPORT_PATH = '/__csp-report';

/** One violation, as a browser reports it (`application/csp-report`). */
export type CspReport = {
	'document-uri'?: string;
	'violated-directive'?: string;
	'effective-directive'?: string;
	'blocked-uri'?: string;
	'source-file'?: string;
	'line-number'?: number;
	'script-sample'?: string;
	disposition?: string;
	/** Added here: which browser sent it, from its User-Agent. */
	browser?: string;
};

const types: Record<string, string> = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.wasm': 'application/wasm',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.woff2': 'font/woff2',
	'.webmanifest': 'application/manifest+json',
	'.jar': 'application/java-archive'
};

export type CspServer = {
	base: string;
	reports: CspReport[];
	close: () => Promise<void>;
};

/**
 * Serves build-web/ with `policy` as `Content-Security-Policy` (the engine
 * worker with `enginePolicy`, the plugin box with `framePolicy`), or as `Content-Security-Policy-Report-Only`
 * when `reportOnly`, reporting to this host. Port 0 takes a free one from the
 * OS.
 */
export async function startCspServer({
	port = 0,
	policy = POLICY,
	enginePolicy = ENGINE_POLICY,
	framePolicy = FRAME_POLICY,
	reportOnly = false,
	log
}: {
	port?: number;
	policy?: string;
	enginePolicy?: string;
	framePolicy?: string;
	reportOnly?: boolean;
	/** A file each report is appended to, one JSON object a line. */
	log?: string;
} = {}): Promise<CspServer> {
	const root = normalize(join(process.cwd(), 'build-web'));
	const header = reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
	const value = `${policy}; report-uri ${REPORT_PATH}`;
	const engineValue = `${enginePolicy}; report-uri ${REPORT_PATH}`;
	const frameValue = `${framePolicy}; report-uri ${REPORT_PATH}`;
	const reports: CspReport[] = [];
	const server: Server = createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://x');
		if (req.method === 'POST' && url.pathname === REPORT_PATH) {
			const chunks: Buffer[] = [];
			req.on('data', (c: Buffer) => chunks.push(c));
			req.on('end', () => {
				try {
					const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
					const ua = req.headers['user-agent'] ?? '';
					const report: CspReport = {
						...(body['csp-report'] ?? body),
						browser: /Firefox\//.test(ua) ? 'firefox' : /Chrome\//.test(ua) ? 'chromium' : ua
					};
					reports.push(report);
					if (log) appendFileSync(log, `${JSON.stringify(report)}\n`);
				} catch {
					// Not a report: nothing to keep.
				}
				res.writeHead(204).end();
			});
			return;
		}
		if (url.pathname === ENGINE_PROBE_PATH) {
			res.writeHead(200, { [header]: engineValue, 'Content-Type': 'text/javascript' });
			res.end(ENGINE_PROBE);
			return;
		}
		const path = decodeURIComponent(url.pathname);
		let file = normalize(join(root, path === '/' ? 'index.html' : path));
		if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory())
			file = join(root, 'index.html');
		const own: Record<string, string> = { [ENGINE_PATH]: engineValue, [FRAME_PATH]: frameValue };
		res.setHeader(header, own[url.pathname] ?? value);
		res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
		res.setHeader('Accept-Ranges', 'bytes');
		const size = statSync(file).size;
		const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
		if (range && (range[1] !== '' || range[2] !== '')) {
			const start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
			const end =
				range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), size - 1) : size - 1;
			if (start >= size || start > end) {
				res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
				return;
			}
			res.writeHead(206, {
				'Content-Range': `bytes ${start}-${end}/${size}`,
				'Content-Length': String(end - start + 1)
			});
			createReadStream(file, { start, end }).pipe(res);
			return;
		}
		res.setHeader('Content-Length', String(size));
		createReadStream(file).pipe(res);
	});
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
	const { port: at } = server.address() as AddressInfo;
	return {
		base: `http://localhost:${at}`,
		reports,
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}

// By hand: `node web/tests/csp-server.ts --port <n> [--mode report-only|enforce]
// [--policy '<text>'] [--engine-policy '<text>'] [--frame-policy '<text>']
// [--log <file>]`.
if (import.meta.filename === process.argv[1]) {
	const arg = (name: string) => {
		const i = process.argv.indexOf(`--${name}`);
		return i > 0 ? process.argv[i + 1] : undefined;
	};
	const s = await startCspServer({
		port: Number(arg('port') ?? 4185),
		policy: arg('policy') ?? POLICY,
		enginePolicy: arg('engine-policy') ?? ENGINE_POLICY,
		framePolicy: arg('frame-policy') ?? FRAME_POLICY,
		reportOnly: arg('mode') === 'report-only',
		log: arg('log')
	});
	console.log(`build-web with its policy on ${s.base}/ (${arg('mode') ?? 'enforce'})`);
}
