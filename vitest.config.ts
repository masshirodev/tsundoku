import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { paraglide } from './paraglide.config.js';

// Separate from vite.config.ts, and without `sveltekit()`, for the reasons
// Kumiko gives in its own vitest.config.ts: specs import plain TypeScript and
// `.svelte.ts` rune modules, and one renders components on the server
// (tests/web/cloud-offered.spec.ts), so the Kit plugin would only contribute
// the $lib alias below while making `svelte-kit sync` a
// prerequisite of every unit test. `vite.config.ts` is also what the Playwright
// webServer builds, so test-only settings there would reach production.
export default defineConfig({
	// The self-hosted build's value (vite.config.ts): specs run its rules.
	define: {
		__WEB_EDITION__: 'false',
		__CLOUD_CONFIG__: JSON.stringify({
			googleClientId: '',
			googlePickerKey: '',
			googleProjectNumber: '',
			dropboxAppKey: '',
			onedriveClientId: ''
		})
	},
	// `svelte()` for `.svelte.ts` and the components a spec renders. configFile:
	// false because there is no svelte.config.js; the compiler options live in
	// vite.config.ts.
	// Paraglide so the specs find src/lib/paraglide compiled (doc/I18N.md).
	plugins: [paraglideVitePlugin(paraglide), svelte({ configFile: false })],
	resolve: {
		alias: {
			$lib: fileURLToPath(new URL('./src/lib', import.meta.url)),
			'$app/paths': fileURLToPath(new URL('./tests/stubs/app-paths.ts', import.meta.url)),
			'$app/environment': fileURLToPath(
				new URL('./tests/stubs/app-environment.ts', import.meta.url)
			),
			'$app/forms': fileURLToPath(new URL('./tests/stubs/app-forms.ts', import.meta.url)),
			'$app/navigation': fileURLToPath(new URL('./tests/stubs/app-navigation.ts', import.meta.url))
		}
	},
	test: {
		// The mirror of `testMatch` in playwright.config.ts. The two globs must
		// stay mutually exclusive.
		include: ['tests/**/*.spec.ts'],
		exclude: ['node_modules/**', 'build/**', '.svelte-kit/**', '.claude/**'],
		environment: 'node',
		globals: false,
		// Each spec file in its own process, asserted by tests/vitest.setup.ts.
		// Once the library database exists every spec will open its own SQLite
		// file, and a shared process would quietly share it. Never `threads`:
		// better-sqlite3 is a native addon.
		pool: 'forks',
		isolate: true,
		// Six forks. Fewer were measured and not taken: whole runs at four took
		// 141 to 177 s and at two 258 to 265 s, against 100 to 129 s for a gate's
		// at six, and at six the specs once seen timing out under load stayed
		// under two fifths of their limits (doc/TESTING.md, "Unit flakes under
		// load"). A run beside other heavy work passes --maxWorkers itself.
		maxWorkers: 6,
		server: { deps: { external: [/better-sqlite3/] } },
		setupFiles: ['./tests/vitest.setup.ts'],
		globalSetup: ['./tests/vitest.global-setup.ts'],
		coverage: {
			provider: 'v8',
			reporter: ['text-summary', 'html', 'lcov'],
			reportsDirectory: './coverage',
			include: ['src/lib/**/*.ts'],
			exclude: ['src/lib/**/*.d.ts']
		}
	}
});
