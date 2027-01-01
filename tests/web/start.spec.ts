/**
 * The web edition's starting screen, its rules (web/start.js;
 * doc/WEB-EDITION.md, "Starting, and when it cannot"): where a start is, what
 * the screen says at each step, and what a failure was. The screens themselves are drawn in a real browser by
 * web/tests/start.e2e.ts.
 */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { tabLocale } from '../../src/lib/i18n/locale';
import {
	FAIL_WORDS,
	OPENED_KEY,
	REVEAL_MS,
	START_KEY,
	START_MARKUP,
	START_STYLE,
	START_WORDS,
	STEPS,
	TSUMIKO_BLOCK,
	TSUMIKO_STYLE,
	TSUMIKO_SVG,
	classify,
	describeBrowser,
	drawStart,
	failScreen,
	missingFeatures,
	paintTheStart,
	relabelStart,
	startLocale,
	startView,
	startWordsFor,
	startWordsOf,
	themeBeforePaint,
	type Probe,
	type StartView
} from '../../web/start.js';

/** Both message files, parsed, and the screens' words out of them as the adapter takes them. */
const messages = Object.fromEntries(
	(['en', 'pt-BR'] as const).map((lang) => [
		lang,
		JSON.parse(readFileSync(new URL(`../../messages/${lang}.json`, import.meta.url), 'utf8'))
	])
) as Record<'en' | 'pt-BR', Record<string, unknown>>;
const WORDS = startWordsOf(messages) as Record<'en' | 'pt-BR', Record<string, string>>;

const UA = {
	chrome:
		'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
	edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
	firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
	androidChrome:
		'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
	safari:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
	mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0; rv:133.0) Gecko/20100101 Firefox/133.0'
};

/** A Storage over a plain object; `refuse` makes every call throw, as a blocked one does. */
function storage(items: Record<string, string> = {}, refuse = false): Storage {
	const no = () => {
		throw new DOMException('The operation is insecure.', 'SecurityError');
	};
	return {
		getItem: (k: string) => (refuse ? no() : (items[k] ?? null)),
		setItem: (k: string, v: string) => (refuse ? no() : void (items[k] = v)),
		removeItem: (k: string) => (refuse ? no() : void delete items[k]),
		clear: () => {},
		key: () => null,
		length: 0
	} as Storage;
}
const win = (local: Storage = storage(), session: Storage = storage()) => ({
	localStorage: local,
	sessionStorage: session
});

describe('where a start is', () => {
	const now = 1_000_000;

	it('is a first visit when the library never opened in this browser', () => {
		expect(startView(win(), now)).toEqual({ first: true, done: 0, since: now, revealed: false });
	});

	it('is a later visit once it has', () => {
		const v = startView(win(storage({ [OPENED_KEY]: '1' })), now);
		expect(v).toEqual({ first: false, done: 0, since: now, revealed: false });
	});

	it('carries the first visit on over its reload: the step reached and when it began', () => {
		const kept = JSON.stringify({ first: true, done: 1, since: now - 400 });
		expect(
			startView(win(storage({ [OPENED_KEY]: '1' }), storage({ [START_KEY]: kept })), now)
		).toEqual({ first: true, done: 1, since: now - 400, revealed: false });
	});

	it('says what this is once the first visit has taken REVEAL_MS, reload or not', () => {
		const at = (ago: number) =>
			startView(
				win(
					storage(),
					storage({ [START_KEY]: JSON.stringify({ first: true, done: 1, since: now - ago }) })
				),
				now
			).revealed;
		expect(REVEAL_MS).toBe(1500);
		expect(at(REVEAL_MS - 1)).toBe(false);
		expect(at(REVEAL_MS)).toBe(true);
		// A later visit never does, however long it takes.
		const later = JSON.stringify({ first: false, done: 1, since: now - 10_000 });
		expect(startView(win(storage(), storage({ [START_KEY]: later })), now).revealed).toBe(false);
	});

	it('starts afresh from a kept place it cannot read, and when storage is refused', () => {
		expect(startView(win(storage(), storage({ [START_KEY]: '{not json' })), now)).toMatchObject({
			first: true,
			done: 0,
			since: now
		});
		expect(startView(win(storage({}, true), storage({}, true)), now)).toMatchObject({
			first: true,
			done: 0
		});
	});
});

describe('the reader’s theme, before the first paint', () => {
	const run = (local: Storage, cookie = '') => {
		const doc = { cookie, documentElement: { dataset: {} as Record<string, string> } };
		// The shell inlines the function's own text: run that, so a name from
		// outside it would fail here as it would in the page.
		new Function('document', 'window', `(${themeBeforePaint})(document, window);`)(doc, {
			localStorage: local
		});
		return doc.documentElement.dataset.theme;
	};

	it('is the app’s own record of it, then the cookie, else left as the shell has it', () => {
		expect(run(storage({ 'tsundoku.theme': '"light"' }))).toBe('light');
		expect(run(storage({ 'tsundoku.theme': '"dark"' }), 'tsundoku_theme=light')).toBe('dark');
		expect(run(storage(), 'a=1; tsundoku_theme=light')).toBe('light');
		expect(run(storage({ 'tsundoku.theme': '"sepia"' }))).toBeUndefined();
		expect(run(storage({}, true), 'tsundoku_theme=light')).toBe('light');
		expect(run(storage({ 'tsundoku.theme': '{oops' }))).toBeUndefined();
	});
});

/** The starting screen's parts drawStart reads and writes, as plain objects. */
function screen() {
	const text = (t = '') => ({ textContent: t });
	const attrs = new Set<string>();
	const rows = STEPS.map(() => ({
		dataset: {} as Record<string, string>,
		status: text(),
		querySelector() {
			return this.status;
		}
	}));
	const parts: Record<string, unknown> = {
		'.ws-label-left': text(),
		'.ws-label-right': text(),
		'.ws-fill': { style: { width: '' } }
	};
	const root = {
		dataset: {} as Record<string, string>,
		toggleAttribute: (name: string, on: boolean) =>
			void (on ? attrs.add(name) : attrs.delete(name)),
		querySelector: (sel: string) => parts[sel] ?? null,
		querySelectorAll: () => rows
	};
	const doc = { getElementById: (id: string) => (id === 'web-start' ? root : null) };
	const draw = (v: StartView, words?: Record<string, string>) =>
		new Function('document', 'view', 'words', `(${drawStart})(document, view, words);`)(
			doc,
			v,
			words
		);
	const read = () => ({
		left: (parts['.ws-label-left'] as { textContent: string }).textContent,
		right: (parts['.ws-label-right'] as { textContent: string }).textContent,
		fill: (parts['.ws-fill'] as { style: { width: string } }).style.width,
		step: root.dataset.step,
		first: attrs.has('data-first'),
		revealed: attrs.has('data-revealed'),
		rows: rows.map((r) => `${r.dataset.state}:${r.status.textContent}`)
	});
	return { draw, read, root };
}

describe('the starting screen at each step', () => {
	it('fills the header’s rule a quarter for each step finished', () => {
		const s = screen();
		for (const done of [0, 1, 2, 3, 4]) {
			s.draw({ first: false, done, since: 0, revealed: false });
			expect(s.read().fill).toBe(`${done * 25}%`);
			expect(s.read().step).toBe(String(done));
		}
	});

	it('says only STARTING · OPENING THE LIBRARY on a later visit', () => {
		const s = screen();
		s.draw({ first: false, done: 2, since: 0, revealed: true });
		expect(s.read()).toMatchObject({
			left: '00 — STARTING',
			right: 'OPENING THE LIBRARY',
			first: false,
			revealed: false
		});
	});

	it('says FIRST VISIT at once, and the step under way', () => {
		const s = screen();
		s.draw({ first: true, done: 0, since: 0, revealed: false });
		expect(s.read()).toMatchObject({
			left: '00 — FIRST VISIT',
			right: 'GETTING READY',
			first: true
		});
		expect(s.read().revealed).toBe(false);
	});

	it('counts the steps once it says what this is, marking each DONE, NOW or not yet', () => {
		const s = screen();
		s.draw({ first: true, done: 1, since: 0, revealed: true });
		expect(s.read()).toMatchObject({ right: '2 OF 4 · STARTING', revealed: true });
		expect(s.read().rows).toEqual(['done:DONE', 'now:NOW', 'todo:', 'todo:']);
		s.draw({ first: true, done: 3, since: 0, revealed: true });
		expect(s.read().right).toBe('4 OF 4 · SETTING IT UP');
		expect(s.read().rows).toEqual(['done:DONE', 'done:DONE', 'done:DONE', 'now:NOW']);
		// All four done: the last stays named until the app replaces the screen.
		s.draw({ first: true, done: 4, since: 0, revealed: true });
		expect(s.read().right).toBe('4 OF 4 · SETTING IT UP');
		expect(s.read().rows).toEqual(['done:DONE', 'done:DONE', 'done:DONE', 'done:DONE']);
	});

	it('leaves a failed start saying why', () => {
		const s = screen();
		s.root.dataset.failed = 'unknown';
		s.draw({ first: true, done: 3, since: 0, revealed: true });
		expect(s.read().left).toBe('');
	});

	it('names the steps as the handoff does, the last one a first visit’s only', () => {
		expect(STEPS.map((st) => st.label)).toEqual([
			'GETTING READY',
			'STARTING',
			'OPENING THE LIBRARY',
			'SETTING IT UP'
		]);
		expect(START_MARKUP).toContain('FIRST VISIT ONLY');
	});
});

const probe = (over: Partial<Probe> = {}): Probe => ({
	secure: true,
	serviceWorker: true,
	moduleWorkers: true,
	locks: true,
	storageDirectory: true,
	...over
});

describe('what a failure to start was', () => {
	const at = 'registering';

	it('is a plain-http address when the page is no secure context, before anything it takes away', () => {
		// What a plain-http address measured: every part the context withholds missing too.
		const plain = probe({
			secure: false,
			serviceWorker: false,
			locks: false,
			storageDirectory: false
		});
		for (const userAgent of [UA.firefox, UA.chrome])
			expect(classify({ error: new Error('x'), at, probe: plain, userAgent })).toMatchObject({
				kind: 'insecure',
				missing: []
			});
		// A browser that does not say counts as secure: its missing parts are its own.
		const unsaid: Probe = {
			serviceWorker: false,
			moduleWorkers: true,
			locks: false,
			storageDirectory: false
		};
		expect(classify({ error: null, at, probe: unsaid, userAgent: UA.firefox }).kind).toBe(
			'private'
		);
		expect(classify({ error: null, at, probe: unsaid, userAgent: UA.chrome }).kind).toBe('old');
	});

	it('is a private window when Firefox has no service workers', () => {
		const f = classify({
			error: new Error('x'),
			at,
			probe: probe({ serviceWorker: false }),
			userAgent: UA.firefox
		});
		expect(f.kind).toBe('private');
	});

	it('is a browser too old elsewhere without them, naming each part missing', () => {
		const f = classify({
			error: null,
			at,
			probe: probe({ serviceWorker: false, locks: false }),
			userAgent: UA.chrome
		});
		expect(f).toMatchObject({ kind: 'old', missing: ['SERVICE WORKERS', 'WEB LOCKS'] });
		expect(missingFeatures(probe({ moduleWorkers: false, storageDirectory: false }))).toEqual([
			'MODULE WORKERS',
			'PRIVATE FILE STORAGE'
		]);
		expect(missingFeatures(probe())).toEqual([]);
	});

	it('is a browser too old when the server worker finds a part missing', () => {
		const error = Object.assign(new Error('missing'), { missing: ['SYNCHRONOUS FILE ACCESS'] });
		expect(classify({ error, at, probe: probe(), userAgent: UA.firefox })).toMatchObject({
			kind: 'old',
			missing: ['SYNCHRONOUS FILE ACCESS']
		});
	});

	it('is storage turned off when the browser refuses the site storage', () => {
		const refused = (name: string, message = 'refused') =>
			classify({ error: new DOMException(message, name), at, probe: probe(), userAgent: UA.chrome })
				.kind;
		// OPFS, and Chrome's registration with site data blocked.
		expect(refused('SecurityError')).toBe('storage');
		expect(refused('NotAllowedError', 'The user denied permission to use Service Worker.')).toBe(
			'storage'
		);
		// The server worker's SQLite pool, whose error arrives as text with its name.
		const pool = Object.assign(
			new Error('SecurityError: Security error when calling GetDirectory'),
			{
				name: 'Error'
			}
		);
		expect(classify({ error: pool, at, probe: probe(), userAgent: UA.chrome }).kind).toBe(
			'storage'
		);
	});

	it('is unknown otherwise, keeping where it was and what it said', () => {
		const f = classify({
			error: new TypeError('an invented failure'),
			at: 'starting the server',
			probe: probe(),
			userAgent: UA.chrome
		});
		expect(f).toEqual({
			kind: 'unknown',
			missing: [],
			at: 'starting the server',
			text: 'TypeError: an invented failure'
		});
		expect(classify({ error: 'plain text', at, probe: probe(), userAgent: UA.chrome }).text).toBe(
			'plain text'
		);
		expect(classify({ error: undefined, at, probe: probe(), userAgent: UA.chrome }).text).toBe('');
	});
});

describe('the could-not-start screens', () => {
	const ctx = { host: 'library.example', userAgent: UA.firefox, build: '2026.11.25' };
	const of = (kind: 'insecure' | 'private' | 'storage' | 'old' | 'unknown', extra = {}) =>
		failScreen(
			{ kind, missing: [], at: 'starting the server', text: 'Error: boom', ...extra },
			ctx
		);

	it('say what happened, what to do, and the reason, each in its own words', () => {
		expect(of('insecure')).toMatchObject({
			right: 'PLAIN HTTP',
			title: 'tsundoku needs a secure address.',
			primary: { label: 'Copy the address', act: 'copy-address' },
			more: { label: 'How to reach it →' },
			foot: 'PLAIN HTTP · NOT A SECURE ADDRESS',
			report: null
		});
		expect(of('insecure').body).toContain(
			'library.example is plain http. Open https://library.example, or localhost on that computer.'
		);
		expect(of('private')).toMatchObject({
			right: 'PRIVATE WINDOW',
			title: 'A private window can’t keep a library.',
			primary: { label: 'Copy the address', act: 'copy-address' },
			foot: 'FIREFOX · PRIVATE WINDOW · NO SERVICE WORKERS',
			report: null
		});
		expect(of('storage')).toMatchObject({
			right: 'STORAGE TURNED OFF',
			title: 'This browser isn’t letting library.example keep anything.',
			primary: { label: 'Try again', act: 'reload' },
			foot: 'SITE DATA BLOCKED'
		});
		expect(of('old', { missing: ['MODULE WORKERS', 'WEB LOCKS'] })).toMatchObject({
			right: 'BROWSER TOO OLD',
			foot: 'MISSING · MODULE WORKERS · WEB LOCKS',
			primary: { act: 'copy-address' }
		});
		expect(of('private').body).toContain('Open library.example in a normal window.');
	});

	it('carry the unknown failure’s text, where it was, the browser and the build', () => {
		const s = of('unknown');
		expect(s).toMatchObject({ right: 'UNKNOWN', foot: 'NOTHING IN THE LIBRARY WAS CHANGED' });
		expect(s.report).toBe(
			'At: starting the server\nError: boom\nFirefox 133 · Linux · tsundoku 2026.11.25'
		);
		expect(of('unknown', { text: '' }).report).toContain('\nError: no message\n');
	});

	it('lead each to its part of the web edition’s document', () => {
		for (const kind of ['insecure', 'private', 'storage', 'old', 'unknown'] as const)
			expect(of(kind).more.href).toMatch(
				/^https:\/\/github\.com\/masshirodev\/tsundoku\/blob\/main\/doc\/WEB-EDITION\.md#/
			);
		expect(of('insecure').more.href).toMatch(/#a-plain-http-address$/);
	});
});

describe('the browser, as the report names it', () => {
	it('names the browser, its version and the system', () => {
		expect(describeBrowser(UA.firefox)).toBe('Firefox 133 · Linux');
		expect(describeBrowser(UA.chrome)).toBe('Chrome 153 · Linux');
		expect(describeBrowser(UA.edge)).toBe('Edge 150 · Windows');
		expect(describeBrowser(UA.androidChrome)).toBe('Chrome 150 · Android');
		expect(describeBrowser(UA.safari)).toBe('Safari 18 · iOS');
		expect(describeBrowser(UA.mac)).toBe('Firefox 133 · macOS');
		expect(describeBrowser('Mozilla/5.0 (X11; CrOS x86_64) Chrome/150.0 Safari/537.36')).toBe(
			'Chrome 150 · ChromeOS'
		);
		expect(describeBrowser('curl/8')).toBe('An unknown browser');
	});
});

describe('the shell', () => {
	const shell =
		'<!doctype html><html data-theme="dark"><head><title>t</title></head><body data-x="1"><div style="display: contents"></div></body></html>';

	it('paints the starting screen first in the body, its style and theme in the head', () => {
		const html = paintTheStart(shell, { build: '2026.11.25' });
		const head = html.slice(0, html.indexOf('</head>'));
		expect(head).toContain('<style id="web-start-style">');
		expect(head).toContain('(document, window);</script>');
		expect(html).toMatch(/<body data-x="1"><div id="web-start"/);
		expect(html).toContain('dataset.build = "2026.11.25"');
		// The screen comes before the element the app mounts in.
		expect(html.indexOf('id="web-start"')).toBeLessThan(html.indexOf('display: contents'));
		// Tsumiko comes with the shell's first bytes, not later.
		expect(html.slice(html.indexOf('<body'))).toContain('class="ws-she"');
	});

	it('refuses a shell it cannot paint in', () => {
		expect(() => paintTheStart('<html></html>', { build: 'x' })).toThrow('no <head> or <body>');
	});
});

describe('Tsumiko, on the starting screens', () => {
	const count = (text: string, part: string) => text.split(part).length - 1;

	it('sits after the could-not-start screen, inside the screen’s main column', () => {
		const fail = START_MARKUP.indexOf('<div class="ws-fail" hidden></div>');
		const she = START_MARKUP.indexOf(TSUMIKO_BLOCK);
		expect(fail).toBeGreaterThan(-1);
		expect(she).toBeGreaterThan(fail);
		expect(START_MARKUP.slice(fail, she)).toBe('<div class="ws-fail" hidden></div>\n');
		// Then `.ws-main` closes, then the screen.
		expect(START_MARKUP.slice(she + TSUMIKO_BLOCK.length)).toBe('\n</div>\n</div>');
		expect(TSUMIKO_BLOCK).toContain(`<div class="ws-she-fig">${TSUMIKO_SVG}</div>`);
		expect(count(START_MARKUP, 'class="ws-she"')).toBe(1);
	});

	it('is a drawing hidden from assistive technology, one group per expression', () => {
		expect(TSUMIKO_SVG).toMatch(/^<svg class="tk" viewBox="0 0 200 220" aria-hidden="true">/);
		expect(TSUMIKO_SVG.endsWith('</svg>')).toBe(true);
		const groups = [...TSUMIKO_SVG.matchAll(/<g class="([^"]+)"/g)].map((g) => g[1]);
		expect(groups.sort()).toEqual(
			['tk-cross', 'tk-fluster', 'tk-peek', 'tk-pleased', 'tk-sorry', 'tk-wait', 'tk-weary'].sort()
		);
		// Nothing for the page to fetch: no image, link or script in her.
		expect(TSUMIKO_BLOCK).not.toMatch(/<(img|image|use|script|link)\b|href=|src=|url\(/);
	});

	it('has one line for each step’s face and each failure, in English', () => {
		const lines = [
			...TSUMIKO_BLOCK.matchAll(/<p class="ws-she-line" data-for="([^"]+)">([^<]+)<\/p>/g)
		];
		expect(lines.map((l) => l[1])).toEqual([
			'wait',
			'peek',
			'pleased',
			'private',
			'storage',
			'old',
			'unknown'
		]);
		expect(count(TSUMIKO_BLOCK, 'class="ws-she-line"')).toBe(7);
		expect(lines.find((l) => l[1] === 'storage')?.[2]).toBe(
			'No storage, no shelves. Take it up with your browser.'
		);
		expect(TSUMIKO_BLOCK).toContain('TSUMIKO<span lang="ja">積子</span>');
	});

	it('is styled with the screen, her short-window rule last', () => {
		expect(START_STYLE).toContain(TSUMIKO_STYLE);
		expect(TSUMIKO_STYLE).toContain(
			'@media (max-height:519px){\n.ws-she{display:none!important}\n}'
		);
		expect(
			START_STYLE.trim().endsWith('@media (max-height:519px){\n.ws-she{display:none!important}\n}')
		).toBe(true);
		// Every expression and every line is picked only where the start has not failed,
		// or by the failure itself.
		for (const rule of TSUMIKO_STYLE.split('\n').filter((r) =>
			/tk-(wait|peek|pleased)|data-for=(wait|peek|pleased)/.test(r)
		))
			for (const sel of rule.slice(0, rule.indexOf('{')).split(','))
				if (/tk-(wait|peek|pleased)|data-for=(wait|peek|pleased)/.test(sel))
					expect(sel).toContain(':not([data-failed])');
	});

	it('weighs what the handoff budgets: the drawing under 8 KB, all of her under 3 KB gzipped', () => {
		const own = TSUMIKO_BLOCK.replace(TSUMIKO_SVG, '');
		expect(Buffer.byteLength(TSUMIKO_SVG)).toBeLessThan(8 * 1024);
		expect(gzipSync(TSUMIKO_SVG + TSUMIKO_STYLE + own).length).toBeLessThan(3 * 1024);
	});
});

describe('the screens’ words, in English and Portuguese', () => {
	const pt = WORDS['pt-BR'];

	it('are messages: the English drawn without words is messages/en.json’s, word for word', () => {
		expect({ ...START_WORDS, ...FAIL_WORDS }).toEqual(WORDS.en);
		// Two tables, no word in both: boot.js takes the failures’ alone.
		const shared = Object.keys(START_WORDS).filter((k) => k in FAIL_WORDS);
		expect(shared).toEqual([]);
		expect(Object.keys(pt).sort()).toEqual(Object.keys(WORDS.en).sort());
		// The markup is built in them: each step, its note, the prose, and Tsumiko’s lines.
		for (const st of STEPS) expect(st.label).toBe(START_WORDS[`step_${st.id}` as 'step_ready']);
		for (const [, key, text] of START_MARKUP.matchAll(/data-w="([^"]+)">([^<]+)</g))
			expect(text, key).toBe(START_WORDS[key as keyof typeof START_WORDS]);
		expect([...START_MARKUP.matchAll(/data-w="/g)]).toHaveLength(7);
		for (const [, key, text] of TSUMIKO_BLOCK.matchAll(
			/<p class="ws-she-line" data-for="([^"]+)">([^<]+)<\/p>/g
		))
			expect(text, key).toBe(START_WORDS[`she_${key}` as keyof typeof START_WORDS]);
	});

	it('take only the screens’ messages, and refuse one that is not a plain string', () => {
		expect(Object.keys(WORDS)).toEqual(['en', 'pt-BR']);
		expect(WORDS.en.step_ready).toBe('GETTING READY');
		expect(Object.keys(WORDS.en).every((k) => !k.startsWith('web_start_'))).toBe(true);
		expect(
			startWordsOf({ en: { web_start_a: 'A', name_library: 'LIBRARY', $schema: 'x' } })
		).toEqual({ en: { a: 'A' } });
		expect(() => startWordsOf({ en: { web_start_n: [{ match: {} }] } })).toThrow(
			'must be a plain string'
		);
	});

	it('draw the starting screen in Portuguese, and in English without words', () => {
		const english = screen();
		const listed = screen();
		const portuguese = screen();
		for (const v of [
			{ first: false, done: 2, since: 0, revealed: false },
			{ first: true, done: 0, since: 0, revealed: false },
			{ first: true, done: 1, since: 0, revealed: true },
			{ first: true, done: 4, since: 0, revealed: true }
		]) {
			english.draw(v);
			listed.draw(v, WORDS.en);
			expect(listed.read()).toEqual(english.read());
			// A word missing from what is handed in is drawn in English.
			listed.draw(v, {});
			expect(listed.read()).toEqual(english.read());
		}
		portuguese.draw({ first: true, done: 1, since: 0, revealed: true }, pt);
		expect(portuguese.read()).toMatchObject({
			left: pt.label_first,
			right: `2/4 · ${pt.step_server}`
		});
		expect(portuguese.read().rows).toEqual([`done:${pt.done}`, `now:${pt.now}`, 'todo:', 'todo:']);
		portuguese.draw({ first: false, done: 2, since: 0, revealed: false }, pt);
		expect(portuguese.read()).toMatchObject({
			left: pt.label_starting,
			right: pt.step_library
		});
	});

	it('draw each could-not-start screen in Portuguese, the host and the parts filled in', () => {
		const ctx = { host: 'library.example', userAgent: UA.firefox, build: '2026.11.25' };
		const of = (
			kind: 'insecure' | 'private' | 'storage' | 'old' | 'unknown',
			missing: string[] = []
		) => failScreen({ kind, missing, at: 'starting the server', text: 'Error: boom' }, ctx, pt);
		expect(of('insecure')).toMatchObject({
			right: pt.insecure_right,
			title: pt.insecure_title,
			primary: { label: pt.copy_address, act: 'copy-address' },
			more: { label: pt.insecure_more },
			foot: pt.insecure_foot,
			report: null
		});
		expect(of('insecure').body).toBe(pt.insecure_body.replaceAll('{host}', 'library.example'));
		expect(of('private')).toMatchObject({
			right: pt.private_right,
			title: pt.private_title,
			primary: { label: pt.copy_address, act: 'copy-address' },
			more: { label: pt.private_more },
			foot: pt.private_foot,
			report: null
		});
		expect(of('private').body).toBe(pt.private_body.replace('{host}', 'library.example'));
		expect(of('storage')).toMatchObject({
			title: pt.storage_title.replace('{host}', 'library.example'),
			primary: { label: pt.try_again, act: 'reload' },
			foot: pt.storage_foot
		});
		// The parts keep the platform's own names.
		expect(of('old', ['MODULE WORKERS', 'WEB LOCKS']).foot).toBe(
			'FALTANDO · MODULE WORKERS · WEB LOCKS'
		);
		const unknown = of('unknown');
		expect(unknown).toMatchObject({ right: pt.unknown_right, foot: pt.unknown_foot });
		// The report is what is sent with a bug report: English in every language.
		expect(unknown.report).toBe(
			'At: starting the server\nError: boom\nFirefox 133 · Linux · tsundoku 2026.11.25'
		);
		for (const s of [
			of('insecure'),
			of('private'),
			of('storage'),
			of('old', ['WEB LOCKS']),
			unknown
		])
			expect(JSON.stringify(s)).not.toMatch(/\{(host|features)\}/);
		// Without words, the English, as the English cases above read it.
		expect(failScreen({ kind: 'storage', missing: [], at: '', text: '' }, ctx).title).toBe(
			'This browser isn’t letting library.example keep anything.'
		);
	});
});

describe('the words boot.js picks as its module is evaluated', () => {
	it('picks the cookie’s, then the browser’s, then English', () => {
		expect(startWordsFor(WORDS, 'tsundoku_lang=pt-BR', ['en-US'])).toBe(WORDS['pt-BR']);
		expect(startWordsFor(WORDS, '', ['pt-BR'])).toBe(WORDS['pt-BR']);
		expect(startWordsFor(WORDS, '', ['fr'])).toBe(WORDS.en);
		expect(startWordsFor(null, 'tsundoku_lang=pt-BR', ['pt-BR'])).toBeUndefined();
	});

	it('gives English for a cookie that cannot be decoded, and never throws', () => {
		expect(() => tabLocale('tsundoku_lang=%E0', ['en-US'])).toThrow();
		expect(startWordsFor(WORDS, 'tsundoku_lang=%E0', ['en-US'])).toBe(WORDS.en);
	});
});

describe('the shell’s copy of tabLocale’s rule', () => {
	const locales = Object.keys(WORDS);
	const table: [string, string[] | undefined][] = [
		['tsundoku_lang=pt-BR', ['en-US']],
		['tsundoku_lang=en', ['pt-BR']],
		['', ['pt-PT']],
		['', ['pt']],
		['', ['fr', 'pt-BR']],
		['', ['fr']],
		['', []],
		['', undefined],
		['', ['PT-br']],
		['', [' en-GB ', 'pt-BR']],
		['theme=dark; tsundoku_lang=pt-BR; other=1', ['en']],
		['tsundoku_lang=pt-BR', ['fr']],
		['tsundoku_lang=auto', ['pt-BR']],
		['tsundoku_lang=fr', ['fr', 'pt-BR']],
		['tsundoku_lang=pt-br', ['en']],
		['tsundoku_lang=pt%2DBR', ['en']],
		['tsundoku_lang=', ['pt-BR']],
		['xtsundoku_lang=pt-BR', ['en']]
	];

	it('answers what tabLocale answers, the cookie first', () => {
		for (const [cookie, languages] of table)
			expect(startLocale(cookie, languages, locales), `${cookie} ${languages}`).toBe(
				tabLocale(cookie, languages)
			);
		// The table reaches both answers, and a cookie that disagrees with the languages wins.
		expect(startLocale('tsundoku_lang=pt-BR', ['en-US'], locales)).toBe('pt-BR');
		expect(startLocale('tsundoku_lang=en', ['pt-BR'], locales)).toBe('en');
		expect(startLocale('', ['fr', 'pt-BR'], locales)).toBe('pt-BR');
	});

	it('takes a cookie it cannot decode for no choice, where tabLocale would throw', () => {
		expect(startLocale('tsundoku_lang=%E0', ['pt-BR'], locales)).toBe('pt-BR');
		expect(() => tabLocale('tsundoku_lang=%E0', ['pt-BR'])).toThrow();
	});
});

/** A document for the shell's script: the words element, the screen's
 * relabelled parts, and what drawStart reads, as plain objects. */
function shellDoc(html: string, cookie: string) {
	const carried = /<script type="application\/json" id="web-start-words">(.*?)<\/script>/.exec(
		html
	);
	const el = (dataset: Record<string, string>, textContent = '') => ({ dataset, textContent });
	const relabelled = [
		el({ w: 'title' }),
		el({ w: 'step_setup_note' }),
		el({ for: 'storage' }),
		el({ w: 'missing_word' }, 'kept')
	];
	const label = { left: el({}), right: el({}) };
	const root = {
		dataset: {} as Record<string, string>,
		toggleAttribute: () => {},
		querySelector: (sel: string) =>
			sel === '.ws-label-left' ? label.left : sel === '.ws-label-right' ? label.right : null,
		querySelectorAll: (sel: string) =>
			sel === '[data-w]'
				? relabelled.filter((e) => e.dataset.w)
				: sel === '.ws-she-line[data-for]'
					? relabelled.filter((e) => e.dataset.for)
					: []
	};
	const doc = {
		cookie,
		documentElement: { lang: 'en', dataset: {} },
		getElementById: (id: string) =>
			id === 'web-start'
				? root
				: id === 'web-start-words' && carried
					? { textContent: carried[1] }
					: null
	};
	return { doc, relabelled, label };
}

describe('the shell, in the tab’s language', () => {
	const shell =
		'<!doctype html><html><head><title>t</title></head><body><div style="display: contents"></div></body></html>';
	const script = (html: string) =>
		/<body><div id="web-start"[\s\S]*?<\/div>\s*<\/div>\s*<script>([\s\S]*?)<\/script>/.exec(
			html
		)![1];
	const run = (html: string, cookie: string, languages: string[]) => {
		const d = shellDoc(html, cookie);
		const window = { localStorage: storage(), sessionStorage: storage() };
		new Function('document', 'navigator', 'window', script(html))(d.doc, { languages }, window);
		return d;
	};

	it('carries every language’s words inert in the head, nothing able to close it', () => {
		const html = paintTheStart(shell, {
			build: '1',
			words: { ...WORDS, en: { ...WORDS.en, title: '</script><b>x' } }
		});
		const head = html.slice(0, html.indexOf('</head>'));
		const carried = /<script type="application\/json" id="web-start-words">(.*?)<\/script>/.exec(
			head
		);
		expect(carried).not.toBeNull();
		expect(JSON.parse(carried![1]).en.title).toBe('</script><b>x');
		expect(JSON.parse(carried![1])['pt-BR']).toEqual(WORDS['pt-BR']);
		// Without words, the shell is as it was: no element, English.
		expect(paintTheStart(shell, { build: '1' })).not.toContain('id="web-start-words"');
	});

	it('puts the screen into the cookie’s language, else the browser’s, before drawing', () => {
		const html = paintTheStart(shell, { build: '1', words: WORDS });
		const pt = run(html, 'tsundoku_lang=pt-BR', ['en-US']);
		expect(pt.doc.documentElement.lang).toBe('pt-BR');
		expect(pt.relabelled.map((e) => e.textContent)).toEqual([
			WORDS['pt-BR'].title,
			WORDS['pt-BR'].step_setup_note,
			WORDS['pt-BR'].she_storage,
			'kept'
		]);
		expect(pt.label.left.textContent).toBe(WORDS['pt-BR'].label_first);
		const browser = run(html, '', ['fr', 'pt-BR']);
		expect(browser.doc.documentElement.lang).toBe('pt-BR');
		expect(browser.label.right.textContent).toBe(WORDS['pt-BR'].step_ready);
		const english = run(html, 'tsundoku_lang=en', ['pt-BR']);
		expect(english.doc.documentElement.lang).toBe('en');
		expect(english.relabelled[0].textContent).toBe(START_WORDS.title);
		expect(english.label.left.textContent).toBe('00 — FIRST VISIT');
		// A shell without words draws its English and leaves <html lang> alone.
		const bare = run(paintTheStart(shell, { build: '1' }), 'tsundoku_lang=pt-BR', ['pt-BR']);
		expect(bare.doc.documentElement.lang).toBe('en');
		expect(bare.label.left.textContent).toBe('00 — FIRST VISIT');
	});

	it('relabels nothing without words', () => {
		const d = shellDoc('', '');
		relabelStart(d.doc as unknown as Document, 'pt-BR', undefined);
		expect(d.doc.documentElement.lang).toBe('en');
		expect(d.relabelled.map((e) => e.textContent)).toEqual(['', '', '', 'kept']);
	});
});
