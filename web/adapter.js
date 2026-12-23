// The web edition's SvelteKit adapter (doc/WEB-EDITION.md). An adapter is
// SvelteKit's public way to package an app for a runtime; this one packages
// it for a browser tab:
//
//   build-web/                   static files, served as they are
//     index.html                 the app's shell (SvelteKit's SPA fallback), started by boot.js
//     _app/...                   the client, exactly as the Node build has it
//     service-worker.js          the app's own service worker, built with __WEB_EDITION__
//     boot.js                    starts the tab: the service worker, the lead, the server, the engine
//     plugin-frame.html          the box a novel plugin's worker is made in, sent as it is
//     engine-worker.js           the extension engine's worker (CheerpJ, from its CDN)
//     engine/engine-browser.jar  tsundoku-engine's slim browser jar, when the build is given one
//     server/worker.js           SvelteKit's Server and every route's server code, for a Worker
//     server/files.json          the files above that the service worker keeps for offline use
//
// The self-hosted build never sees this file: vite.config.ts picks it only
// when TSUNDOKU_WEB=1.
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { nodeStubs } from './node-stubs.js';
import { paintTheStart, startWordsOf } from './start.js';

const here = (/** @type {string} */ f) => fileURLToPath(new URL(f, import.meta.url));

/** @param {string} dir @param {string} [root] @returns {string[]} */
function files(dir, root = dir) {
	return readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		return statSync(p).isDirectory() ? files(p, root) : [`/${relative(root, p)}`];
	});
}

/** SvelteKit's shell starts the client from an inline script; the shell must
 * wait for boot.js, so that script becomes a function boot.js calls. */
/** @param {string} html */
export function holdTheStart(html) {
	const start = /<script>(\s*\{[\s\S]*?kit\.start\([\s\S]*?)<\/script>/;
	if (!start.test(html)) throw new Error('tsundoku-web: no kit.start script in the fallback page');
	return (
		html
			// The start finds its place through document.currentScript, which is
			// only set while the script first runs: it is kept for the later call.
			.replace(
				start,
				(/** @type {string} */ _, /** @type {string} */ body) =>
					`<script>window.__tsundokuStart = ((__script) => () => ${body.replaceAll('document.currentScript', '__script')})(document.currentScript);</script>`
			)
			.replace('</head>', '<script type="module" src="/boot.js"></script></head>')
	);
}

/** The module web/worker.js imports a plugin's runtime from: its text. */
const PLUGIN_RUNTIME = 'tsundoku-web:plugin-runtime';

/**
 * web/plugin-worker.js and its libraries, in their browser builds, as one
 * classic script.
 * @returns {Promise<string>}
 */
export async function pluginRuntime() {
	const entry = 'tsundoku-web:plugin-worker';
	const built = await build({
		configFile: false,
		logLevel: 'warn',
		plugins: [
			{
				name: 'tsundoku-web-plugin-worker',
				enforce: 'pre',
				// Vite makes a library's entry a path first.
				resolveId: (id) => (id.endsWith(entry) ? entry : null),
				load: (id) =>
					id === entry
						? `import { start } from ${JSON.stringify(here('./plugin-worker.js'))};\nstart(self);`
						: null
			}
		],
		resolve: { conditions: ['worker', 'browser', 'import', 'module', 'default'] },
		define: { 'process.env.NODE_ENV': '"production"' },
		build: {
			write: false,
			target: 'es2022',
			minify: true,
			lib: { entry, formats: ['iife'], name: 'tsundokuPlugin', fileName: () => 'plugin-worker.js' }
		}
	});
	const { output } = /** @type {{ output: { code: string }[] }} */ (
		Array.isArray(built) ? built[0] : built
	);
	if (output.length !== 1) throw new Error('tsundoku-web: the plugin runtime is not one script');
	// Its shims are lnreader-plugins', whose licence goes with every copy; the
	// minifier drops the notice the source carries.
	const licence = readFileSync(
		here('../src/lib/server/novels/LICENSE-lnreader-plugins.txt'),
		'utf8'
	).trim();
	return `/*! The @libs shims, from lnreader-plugins:\n${licence}\n*/\n${output[0].code}`;
}

/**
 * @param {{ out?: string, define?: Record<string, string> }} [opts] `define`:
 * the build's constants (vite.config.ts) for the tab's and the server worker's
 * own bundles too, which are built here outside the app's Vite config.
 */
export default function webAdapter({ out = 'build-web', define = {} } = {}) {
	return {
		name: 'tsundoku-web',
		/** @param {import('@sveltejs/kit').Builder} builder */
		async adapt(builder) {
			builder.rimraf(out);
			mkdirSync(out, { recursive: true });
			builder.writeClient(out);
			builder.writePrerendered(out);

			const server = builder.getBuildDirectory('tsundoku-web');
			builder.rimraf(server);
			mkdirSync(server, { recursive: true });
			builder.writeServer(server);
			writeFileSync(
				join(server, 'manifest.js'),
				`export const manifest = ${builder.generateManifest({ relativePath: './' })};\n`
			);

			await builder.generateFallback(join(out, 'index.html'));
			writeFileSync(
				join(out, 'index.html'),
				// The starting screen is the shell's own first paint (web/start.js),
				// carrying its words in every language messages/ has.
				paintTheStart(holdTheStart(readFileSync(join(out, 'index.html'), 'utf8')), {
					build: builder.config.kit.version.name,
					words: startWordsOf(
						Object.fromEntries(
							readdirSync(here('../messages'))
								.filter((f) => f.endsWith('.json'))
								.map((f) => [
									f.slice(0, -'.json'.length),
									JSON.parse(readFileSync(here(`../messages/${f}`), 'utf8'))
								])
						)
					)
				})
			);

			// boot.js and the engine's worker are the tab's own code, built from
			// web/ with the app's $lib, not the server's stand-ins.
			const lib = fileURLToPath(new URL('../src/lib', import.meta.url));
			/** @param {string} entry @param {'es' | 'iife'} format @param {string} file */
			const tabBuild = (entry, format, file) =>
				build({
					configFile: false,
					logLevel: 'warn',
					define,
					resolve: { alias: { $lib: lib } },
					build: {
						outDir: out,
						emptyOutDir: false,
						target: 'es2022',
						minify: true,
						lib: { entry: here(entry), formats: [format], name: 'tsundoku', fileName: () => file }
					}
				});
			await tabBuild('./boot.js', 'es', 'boot.js');
			// A classic worker: CheerpJ's loader is a classic script, read by importScripts.
			await tabBuild('./engine-worker.js', 'iife', 'engine-worker.js');

			// The box novel plugins run in (doc/NOVELS.md, "The browser host"), and
			// what runs in it: one script as text, which the server worker imports
			// when the first plugin is asked, as a chunk named by its content.
			cpSync(here('./plugin-frame.html'), join(out, 'plugin-frame.html'));
			const runtime = await pluginRuntime();

			// The engine (doc/WEB-EDITION.md, "The engine") comes from
			// tsundoku-engine's `:browser:slimJar`. Without one, the build has no
			// engine: the tab says so and the library works without sources.
			const engineJar = process.env.TSUNDOKU_ENGINE_JAR;
			if (engineJar) {
				mkdirSync(join(out, 'engine'), { recursive: true });
				cpSync(engineJar, join(out, 'engine', 'engine-browser.jar'));
			} else builder.log.warn('tsundoku-web: no TSUNDOKU_ENGINE_JAR, so this build has no engine');

			await build({
				configFile: false,
				logLevel: 'warn',
				plugins: [
					nodeStubs(),
					{
						name: 'tsundoku-web-server',
						// Before Vite's own resolver, or it finds the real packages.
						enforce: 'pre',
						load: (id) =>
							id === PLUGIN_RUNTIME ? `export default ${JSON.stringify(runtime)};` : null,
						resolveId(id) {
							if (id === PLUGIN_RUNTIME) return id;
							if (id === 'tsundoku-web:server') return join(server, 'index.js');
							if (id === 'tsundoku-web:manifest') return join(server, 'manifest.js');
							if (id === 'better-sqlite3') return here('./sqlite.js');
							if (id === 'undici') return here('./undici.js');
							if (id === 'sharp') return here('./sharp.js');
							return null;
						}
					}
				],
				resolve: { conditions: ['worker', 'browser', 'import', 'module', 'default'] },
				define: { ...define, 'process.env.NODE_ENV': '"production"' },
				build: {
					outDir: out,
					emptyOutDir: false,
					target: 'es2022',
					minify: true,
					lib: { entry: here('./worker.js'), formats: ['es'], fileName: () => 'server/worker.js' },
					rollupOptions: {
						output: {
							chunkFileNames: 'server/[name]-[hash].js',
							assetFileNames: 'server/[name]-[hash][extname]'
						}
					}
				}
			});
			// What the service worker keeps beside the client's own files (which
			// `$service-worker` lists for it): the shell, boot.js and the server.
			const own = [
				'/index.html',
				'/boot.js',
				'/engine-worker.js',
				...(engineJar ? ['/engine/engine-browser.jar'] : []),
				...files(join(out, 'server'), out)
			];
			writeFileSync(join(out, 'server', 'files.json'), JSON.stringify(own));
			builder.log.minor(`tsundoku-web: ${out}/ (${own.length} files of its own)`);
		}
	};
}
