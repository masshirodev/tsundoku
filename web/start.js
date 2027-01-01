// The web edition's starting screen and its could-not-start screens
// (doc/WEB-EDITION.md, "Starting, and when it cannot"; handoff
// `web-edition-start`). The shell paints it from the first byte, before any
// of the app's code has loaded, so it is plain HTML and CSS reading the app's
// own tokens (the shell links the app's stylesheets). web/boot.js moves it on
// as each step really finishes, and the app then opens in place over it.
// Tsumiko, the screens' own character (handoff `starting-mascot`), is part of
// the markup and its CSS: no script of hers, no file.
//
// Three kinds of code live here, each for its own runtime:
// - the markup and its CSS, put into index.html by the adapter at build time;
// - `themeBeforePaint`, `startView`, `wordsIn`, `startLocale`, `relabelStart`
//   and `drawStart`, self-contained so the adapter can inline them as the
//   shell's own scripts, which run before the first paint;
// - the pure rules (where a start is, what a failure was, what a browser is
//   missing), imported by boot.js (bundled into it) and by the unit spec.
// Nothing here may import anything: the adapter inlines parts of it in the
// shell by their own text.
//
// The words are messages like every other word (`web_start_*` in
// messages/), in English and Portuguese. The adapter reads both files at
// build time and the shell carries them as one inert JSON element
// (`paintTheStart`); its first script picks the tab's language by
// `tabLocale`'s rule before anything is drawn, and boot.js asks the real
// `tabLocale` for the same pick. The English below is what the markup is
// built in and what every function draws when no words are handed to it;
// tests/web/start.spec.ts holds it equal to messages/en.json.

/** sessionStorage: how far this tab's start got, so the first visit's reload
 * carries the same picture on (`{ first, done, since }`). */
export const START_KEY = 'tsundoku.web.start';
/** localStorage: the library has opened in this browser before. Kept beside
 * the library's own storage, so clearing the site's data clears both, and the
 * next visit is a first visit again. */
export const OPENED_KEY = 'tsundoku.web.opened';
/** A first visit says what this is after this long, not at once: a later
 * visit is over before then and never shows it. */
export const REVEAL_MS = 1500;

/** The prefix of the screens' messages in messages/: `web_start_<key>`. */
export const WORDS_PREFIX = 'web_start_';

/**
 * The starting screen's words in English (messages/en.json's
 * `web_start_<key>`): what the shell's markup is built in. Only the markup
 * reads this table, so the bundle of boot.js, which takes the rules alone,
 * drops it with Tsumiko's lines.
 */
export const START_WORDS = {
	step_ready: 'GETTING READY',
	step_server: 'STARTING',
	step_library: 'OPENING THE LIBRARY',
	step_setup: 'SETTING IT UP',
	step_setup_note: 'FIRST VISIT ONLY',
	step_of: '{n} OF {total} · {step}',
	label_first: '00 — FIRST VISIT',
	label_starting: '00 — STARTING',
	done: 'DONE',
	now: 'NOW',
	title: 'A library that lives in this browser.',
	body: 'Nothing is uploaded. What you add is kept here, on this device, in the browser’s own storage. A first visit takes a few seconds to set up.',
	she_wait: 'I wasn’t waiting for you. I just happened to be here.',
	she_peek: 'Don’t stare at me. Watch the steps.',
	she_pleased: 'There. Not that I did it for you.',
	she_private: 'A private window? Everything I keep would be thrown out.',
	she_storage: 'No storage, no shelves. Take it up with your browser.',
	she_old: 'This browser is older than half my stack.',
	she_unknown: 'That wasn’t supposed to happen. Try again. Please.'
};

/**
 * The could-not-start screens' words in English (messages/en.json's
 * `web_start_<key>`), what `failScreen` and `drawFailure` draw when no words
 * are handed to them. `{host}` and `{features}` are filled where drawn.
 */
export const FAIL_WORDS = {
	fail_label: '00 — COULD NOT START',
	copy: 'COPY',
	copied: 'COPIED',
	report_label: 'WHAT IT SAID',
	copy_address: 'Copy the address',
	try_again: 'Try again',
	private_right: 'PRIVATE WINDOW',
	private_title: 'A private window can’t keep a library.',
	private_body:
		'Firefox turns off what tsundoku needs in a private window, and would throw the library away when the window closes. Open {host} in a normal window.',
	private_more: 'How it works →',
	private_foot: 'FIREFOX · PRIVATE WINDOW · NO SERVICE WORKERS',
	storage_right: 'STORAGE TURNED OFF',
	storage_title: 'This browser isn’t letting {host} keep anything.',
	storage_body:
		'Site storage is turned off, for this site or for every site, so there is nowhere to put the library. Allow {host} to store data in the browser’s settings, then try again.',
	storage_more: 'Show me where →',
	storage_foot: 'SITE DATA BLOCKED',
	old_right: 'BROWSER TOO OLD',
	old_title: 'This browser is too old for tsundoku.',
	old_body:
		'tsundoku runs inside the browser, and this version is missing a part it needs. Update it, or open {host} in a current Chrome or Firefox.',
	old_more: 'What it needs →',
	old_foot: 'MISSING · {features}',
	unknown_right: 'UNKNOWN',
	unknown_title: 'tsundoku couldn’t start.',
	unknown_body:
		'Something went wrong while it was starting. Trying again usually works. If it keeps happening, the text below is what to send with a report.',
	unknown_more: 'How to report it →',
	unknown_foot: 'NOTHING IN THE LIBRARY WAS CHANGED',
	insecure_right: 'PLAIN HTTP',
	insecure_title: 'tsundoku needs a secure address.',
	insecure_body:
		'A browser gives what tsundoku needs only to an address it trusts: one that starts with https, or localhost on the computer that serves it. {host} is plain http. Open https://{host}, or localhost on that computer.',
	insecure_more: 'How to reach it →',
	insecure_foot: 'PLAIN HTTP · NOT A SECURE ADDRESS'
};

/** @typedef {Record<string, string>} Words One language's `web_start_*` words, keyed without the prefix. */

/** The four steps, in order. `done` counts the steps finished. A step's
 * words are `step_<id>` (START_WORDS). */
export const STEPS = [
	{ id: 'ready', label: 'GETTING READY' },
	{ id: 'server', label: 'STARTING' },
	{ id: 'library', label: 'OPENING THE LIBRARY' },
	{ id: 'setup', label: 'SETTING IT UP', note: 'FIRST VISIT ONLY' }
];

/**
 * @typedef {{ first: boolean, done: number, since: number, revealed: boolean }} StartView
 *   `first`: a first visit; `done`: steps finished, 0 to 4; `since`: when this
 *   start began (ms since the epoch), carried over the reload; `revealed`:
 *   the first visit's line and steps are showing.
 */

/**
 * Draws the starting screen for `view`. Self-contained (no outside names) so
 * the shell can inline it and draw before the first paint; boot.js calls the
 * same function as each step finishes. `words` are the tab's language's
 * (`wordsIn`); a word they lack is drawn in English, which is START_WORDS'
 * own, repeated here because nothing outside may be named.
 *
 * @param {Document} doc
 * @param {StartView} view
 * @param {Record<string, string>} [words]
 */
export function drawStart(doc, view, words) {
	/** @type {Record<string, string>} */
	const english = {
		step_ready: 'GETTING READY',
		step_server: 'STARTING',
		step_library: 'OPENING THE LIBRARY',
		step_setup: 'SETTING IT UP',
		step_of: '{n} OF {total} · {step}',
		label_first: '00 — FIRST VISIT',
		label_starting: '00 — STARTING',
		done: 'DONE',
		now: 'NOW'
	};
	const w = (/** @type {string} */ key) =>
		words && typeof words[key] === 'string' ? words[key] : english[key];
	const labels = [w('step_ready'), w('step_server'), w('step_library'), w('step_setup')];
	const root = doc.getElementById('web-start');
	// A start that failed keeps saying why: a late step or the reveal's timer
	// must not draw the starting line back over it.
	if (!root || root.dataset.failed) return;
	const done = Math.max(0, Math.min(labels.length, view.done));
	// The step under way; once all four are done, the last one stays named
	// until the app replaces the screen.
	const now = Math.min(done, labels.length - 1);
	root.dataset.step = String(done);
	root.toggleAttribute('data-first', view.first);
	root.toggleAttribute('data-revealed', view.first && view.revealed);
	const set = (/** @type {string} */ sel, /** @type {string} */ text) => {
		const el = root.querySelector(sel);
		if (el) el.textContent = text;
	};
	set('.ws-label-left', view.first ? w('label_first') : w('label_starting'));
	set(
		'.ws-label-right',
		!view.first
			? w('step_library')
			: view.revealed
				? w('step_of')
						.replace('{n}', String(now + 1))
						.replace('{total}', String(labels.length))
						.replace('{step}', labels[now])
				: labels[now]
	);
	const fill = /** @type {HTMLElement | null} */ (root.querySelector('.ws-fill'));
	if (fill) fill.style.width = `${(done / labels.length) * 100}%`;
	root.querySelectorAll('.ws-step').forEach((row, i) => {
		const state = i < done ? 'done' : i === now ? 'now' : 'todo';
		/** @type {HTMLElement} */ (row).dataset.state = state;
		const status = row.querySelector('.ws-status');
		if (status) status.textContent = state === 'done' ? w('done') : state === 'now' ? w('now') : '';
	});
}

/**
 * The words the shell carries (`paintTheStart`), every language's, or null
 * when it carries none or they cannot be read. Self-contained: the shell
 * inlines it, and boot.js imports it.
 *
 * @param {Document} doc
 * @returns {Record<string, Record<string, string>> | null}
 */
export function wordsIn(doc) {
	try {
		const all = JSON.parse(doc.getElementById('web-start-words')?.textContent ?? 'null');
		return all && typeof all === 'object' && !Array.isArray(all) ? all : null;
	} catch {
		return null;
	}
}

/**
 * The words carried for the tab's language, picked by `startLocale`, which
 * never throws: boot.js picks them as its module is evaluated, before
 * `boot()` can catch anything, so a cookie that cannot be decoded must still
 * leave a could-not-start screen to draw. English when the language has none;
 * nothing when the shell carries no words.
 *
 * @param {Record<string, Record<string, string>> | null} all `wordsIn`'s answer
 * @param {string | null | undefined} cookie `document.cookie`
 * @param {readonly string[] | null | undefined} languages `navigator.languages`
 * @returns {Record<string, string> | undefined}
 */
export function startWordsFor(all, cookie, languages) {
	if (!all) return undefined;
	return all[startLocale(cookie, languages, Object.keys(all))] ?? all.en;
}

/**
 * Which of `locales` the tab reads, by `tabLocale`'s rule
 * (src/lib/i18n/locale.ts), copied because the shell's first script can
 * import nothing: the `tsundoku_lang` cookie when it names a locale exactly,
 * then the first of `navigator.languages` that is one of ours, its whole tag
 * then its base, without case (`pt` and `pt-PT` match nothing), then English.
 * tests/web/start.spec.ts runs it beside `tabLocale` over one table. A cookie
 * that cannot be decoded is no choice here, where `tabLocale` would throw.
 *
 * @param {string | null | undefined} cookie `document.cookie`
 * @param {readonly string[] | null | undefined} languages `navigator.languages`
 * @param {readonly string[]} locales
 * @returns {string}
 */
export function startLocale(cookie, languages, locales) {
	const name = 'tsundoku_lang=';
	const hit = (cookie ?? '')
		.split(';')
		.map((c) => c.trim())
		.find((c) => c.startsWith(name));
	if (hit) {
		let raw = '';
		try {
			raw = decodeURIComponent(hit.slice(name.length));
		} catch {
			// Not a value we wrote: AUTO.
		}
		if (raw && locales.includes(raw)) return raw;
	}
	const loose = (/** @type {string} */ tag) =>
		locales.find((l) => l.toLowerCase() === tag.toLowerCase());
	for (const tag of languages ?? []) {
		const t = tag.trim();
		const found = loose(t) ?? loose(t.split('-')[0]);
		if (found) return found;
	}
	return 'en';
}

/**
 * Puts the starting screen into `lang` before the first paint: `<html lang>`,
 * and every word of the markup (`data-w`, and Tsumiko's lines by their
 * `data-for`). A word `words` lacks keeps the English it was built with.
 * Self-contained, for the shell.
 *
 * @param {Document} doc
 * @param {string} lang
 * @param {Record<string, string> | undefined} words
 */
export function relabelStart(doc, lang, words) {
	const root = doc.getElementById('web-start');
	if (!root || !words) return;
	doc.documentElement.lang = lang;
	const put = (/** @type {Element} */ el, /** @type {string} */ key) => {
		if (typeof words[key] === 'string') el.textContent = words[key];
	};
	root
		.querySelectorAll('[data-w]')
		.forEach((el) => put(el, /** @type {HTMLElement} */ (el).dataset.w ?? ''));
	root
		.querySelectorAll('.ws-she-line[data-for]')
		.forEach((el) => put(el, `she_${/** @type {HTMLElement} */ (el).dataset.for}`));
}

/**
 * The shell's first script, run in <head> before anything is drawn: the
 * reader's theme on <html>, so the starting screen is already in it. The
 * theme is the app's own record of it, kept in localStorage by the layout
 * (`tsundoku.theme`, JSON), else the cookie the self-hosted server reads.
 *
 * @param {Document} doc
 * @param {Pick<Window, 'localStorage'>} win
 */
export function themeBeforePaint(doc, win) {
	/** @type {unknown} */
	let theme = null;
	try {
		theme = JSON.parse(win.localStorage.getItem('tsundoku.theme') ?? 'null');
	} catch {
		// Storage refused or unreadable: the cookie, else the default.
	}
	if (theme !== 'light' && theme !== 'dark')
		theme = /(?:^|;\s*)tsundoku_theme=(light|dark)/.exec(doc.cookie)?.[1] ?? null;
	if (theme === 'light' || theme === 'dark') doc.documentElement.dataset.theme = theme;
}

/**
 * Where this start is: carried over from before the first visit's reload,
 * else a new start, a first visit if the library never opened here.
 *
 * @param {Pick<Window, 'localStorage' | 'sessionStorage'>} win
 * @param {number} now
 * @returns {StartView}
 */
export function startView(win, now) {
	/**
	 * Storage refused (a blocked site) or unreadable is nothing kept.
	 * @template T
	 * @param {() => T} read
	 * @returns {T | null}
	 */
	const get = (read) => {
		try {
			return read();
		} catch {
			return null;
		}
	};
	/** @type {{ first?: unknown, done?: unknown, since?: unknown } | null} */
	const kept = get(() => JSON.parse(win.sessionStorage.getItem('tsundoku.web.start') ?? 'null'));
	const first =
		kept && typeof kept.first === 'boolean'
			? kept.first
			: get(() => win.localStorage.getItem('tsundoku.web.opened')) === null;
	const done = kept && typeof kept.done === 'number' ? kept.done : 0;
	const since = kept && typeof kept.since === 'number' ? kept.since : now;
	return { first, done, since, revealed: first && now - since >= 1500 };
}

/** What the could-not-start screens tell apart (handoff `Fail-*`). */
/** @typedef {'insecure' | 'private' | 'storage' | 'old' | 'unknown'} FailKind */

/**
 * @typedef {object} Probe What the browser offers, looked at before starting.
 * @property {boolean} [secure] `isSecureContext`; a browser without the property counts as secure
 * @property {boolean} serviceWorker `navigator.serviceWorker` exists (Firefox's private windows have none)
 * @property {boolean} moduleWorkers `new Worker(url, { type: 'module' })` is understood
 * @property {boolean} locks Web Locks (`navigator.locks`)
 * @property {boolean} storageDirectory OPFS (`navigator.storage.getDirectory`)
 */

/**
 * The parts a browser lacks, as the screen names them. Service workers are
 * among them only outside Firefox, whose missing service worker is a private
 * window (`classify`).
 *
 * @param {Probe} probe
 * @returns {string[]}
 */
export function missingFeatures(probe) {
	/** @type {string[]} */
	const missing = [];
	if (!probe.serviceWorker) missing.push('SERVICE WORKERS');
	if (!probe.moduleWorkers) missing.push('MODULE WORKERS');
	if (!probe.locks) missing.push('WEB LOCKS');
	if (!probe.storageDirectory) missing.push('PRIVATE FILE STORAGE');
	return missing;
}

/** The browser's name as these screens say it. Edge first: it names Chrome too. */
/** @param {string} ua */
function browserOf(ua) {
	if (/\bEdg\//.test(ua)) return 'Edge';
	if (/\bFirefox\//.test(ua)) return 'Firefox';
	if (/\bChrome\//.test(ua)) return 'Chrome';
	if (/\bSafari\//.test(ua)) return 'Safari';
	return null;
}

/**
 * "Firefox 133 · Linux", for the unknown failure's report.
 * @param {string} ua
 */
export function describeBrowser(ua) {
	const name = browserOf(ua);
	const version =
		name === 'Edge'
			? /\bEdg\/(\d+)/.exec(ua)?.[1]
			: name === 'Firefox'
				? /\bFirefox\/(\d+)/.exec(ua)?.[1]
				: name === 'Chrome'
					? /\bChrome\/(\d+)/.exec(ua)?.[1]
					: name === 'Safari'
						? /\bVersion\/(\d+)/.exec(ua)?.[1]
						: undefined;
	const os = /Android/.test(ua)
		? 'Android'
		: /iPhone|iPad|iPod/.test(ua)
			? 'iOS'
			: /Windows/.test(ua)
				? 'Windows'
				: /Mac OS X|Macintosh/.test(ua)
					? 'macOS'
					: /CrOS/.test(ua)
						? 'ChromeOS'
						: /Linux/.test(ua)
							? 'Linux'
							: null;
	return [name ? `${name}${version ? ` ${version}` : ''}` : 'An unknown browser', os]
		.filter(Boolean)
		.join(' · ');
}

/**
 * @typedef {object} Failure What went wrong, as the screens tell it apart.
 * @property {FailKind} kind
 * @property {string[]} missing what a browser too old lacks, named
 * @property {string} at where the start was (`data-web-boot`), for the report
 * @property {string} text the error as the browser gave it, for the report
 */

/**
 * Tells the failures apart (handoff `Fail-*`):
 *
 * - **insecure**: the page is not a secure context (plain http, not
 *   localhost). A browser gives service workers, Web Locks and its storage
 *   only to a secure one, so without this the missing parts read as a private
 *   window in Firefox and a browser too old elsewhere (measured in both).
 *   Checked first for that reason.
 * - **private**: Firefox without service workers. Firefox turns them off in
 *   a private window; nothing else turns them off there.
 * - **old**: a part the web edition needs is missing, from the probe before
 *   starting or as the server worker found it (synchronous file access).
 * - **storage**: the browser refused this site storage: OPFS or the service
 *   worker's registration refused with a SecurityError (site data blocked,
 *   for this site or for all), or the server worker's SQLite pool refused
 *   the same way.
 * - **unknown**: anything else, with its text.
 *
 * @param {{ error: unknown, at: string, probe: Probe, userAgent: string }} what
 * @returns {Failure}
 */
export function classify({ error, at, probe, userAgent }) {
	const e = /** @type {{ name?: unknown, message?: unknown, missing?: unknown } | null} */ (
		error && typeof error === 'object' ? error : null
	);
	const name = typeof e?.name === 'string' ? e.name : '';
	const message = String(e?.message ?? error ?? '');
	// As the browser would print it, its name first: "SecurityError: …". A
	// server worker's error arrives as its stack, which already starts so.
	const text = name && message && !message.startsWith(name) ? `${name}: ${message}` : message;
	const base = { missing: /** @type {string[]} */ ([]), at, text };
	if (probe.secure === false) return { ...base, kind: 'insecure' };
	if (!probe.serviceWorker && browserOf(userAgent) === 'Firefox')
		return { ...base, kind: 'private' };
	const missing = [
		...missingFeatures(probe),
		...(Array.isArray(e?.missing) ? e.missing.map(String) : [])
	];
	if (missing.length > 0) return { ...base, kind: 'old', missing };
	if (
		name === 'SecurityError' ||
		name === 'NotAllowedError' ||
		/\b(SecurityError|NotAllowedError)\b/.test(text)
	)
		return { ...base, kind: 'storage' };
	return { ...base, kind: 'unknown' };
}

/**
 * @typedef {object} FailScreen The words and acts of one could-not-start screen.
 * @property {string} right the section label's right side
 * @property {string} title
 * @property {string} body
 * @property {{ label: string, act: 'copy-address' | 'reload' }} primary
 * @property {{ label: string, href: string }} more
 * @property {string} foot the reason, in mono at the foot
 * @property {string | null} report the unknown failure's text, to read and copy
 */

/** Where each screen's "read more" leads: this document, in the public repository. */
const DOC = 'https://github.com/masshirodev/tsundoku/blob/main/doc/WEB-EDITION.md';

/**
 * One word of the could-not-start screens: `words`' when it has it, else the
 * English, its `{name}`s filled from `fill`.
 *
 * @param {Record<string, string> | undefined} words
 * @param {keyof typeof FAIL_WORDS} key
 * @param {Record<string, string>} [fill]
 */
function failWord(words, key, fill = {}) {
	const text = words && typeof words[key] === 'string' ? words[key] : FAIL_WORDS[key];
	return text.replace(/\{(\w+)\}/g, (all, name) => fill[name] ?? all);
}

/**
 * @param {Failure} f
 * @param {{ host: string, userAgent: string, build: string }} ctx
 * @param {Record<string, string>} [words] the tab's language's (`wordsIn`); English without
 * @returns {FailScreen}
 */
export function failScreen(f, { host, userAgent, build }, words) {
	const say = (/** @type {keyof typeof FAIL_WORDS} */ key) => failWord(words, key, { host });
	if (f.kind === 'insecure')
		return {
			right: say('insecure_right'),
			title: say('insecure_title'),
			body: say('insecure_body'),
			// The address as it is, to open where it can start: an https form of
			// it would be a guess at an address nobody may serve.
			primary: { label: say('copy_address'), act: 'copy-address' },
			more: { label: say('insecure_more'), href: `${DOC}#a-plain-http-address` },
			foot: say('insecure_foot'),
			report: null
		};
	if (f.kind === 'private')
		return {
			right: say('private_right'),
			title: say('private_title'),
			body: say('private_body'),
			primary: { label: say('copy_address'), act: 'copy-address' },
			more: { label: say('private_more'), href: `${DOC}#a-private-window` },
			foot: say('private_foot'),
			report: null
		};
	if (f.kind === 'storage')
		return {
			right: say('storage_right'),
			title: say('storage_title'),
			body: say('storage_body'),
			primary: { label: say('try_again'), act: 'reload' },
			more: { label: say('storage_more'), href: `${DOC}#storage-turned-off` },
			foot: say('storage_foot'),
			report: null
		};
	if (f.kind === 'old')
		return {
			right: say('old_right'),
			title: say('old_title'),
			body: say('old_body'),
			primary: { label: say('copy_address'), act: 'copy-address' },
			more: { label: say('old_more'), href: `${DOC}#a-browser-too-old` },
			// The parts are named as the web platform names them, in every language.
			foot: failWord(words, 'old_foot', { features: f.missing.join(' · ') }),
			report: null
		};
	return {
		right: say('unknown_right'),
		title: say('unknown_title'),
		body: say('unknown_body'),
		primary: { label: say('try_again'), act: 'reload' },
		more: { label: say('unknown_more'), href: `${DOC}#something-else` },
		foot: say('unknown_foot'),
		// English in every language: it is the text to send with a report, read
		// by whoever answers it, beside the browser's own English error.
		report: `At: ${f.at}\n${f.text || 'Error: no message'}\n${describeBrowser(userAgent)} · tsundoku ${build}`
	};
}

/**
 * Draws a could-not-start screen in place of the starting line, under the
 * same bar (handoff `Fail-*`). Built with text nodes: the report holds the
 * browser's own error text.
 *
 * @param {Document} doc
 * @param {FailKind} kind
 * @param {FailScreen} screen
 * @param {{ primary: () => void, copy: (text: string) => Promise<void> }} acts
 * @param {Record<string, string>} [words] the tab's language's (`wordsIn`); English without
 */
export function drawFailure(doc, kind, screen, acts, words) {
	const root = doc.getElementById('web-start');
	const at = /** @type {HTMLElement | null | undefined} */ (root?.querySelector('.ws-fail'));
	if (!root || !at) return;
	root.dataset.failed = kind;
	const right = root.querySelector('.ws-label-right');
	const left = root.querySelector('.ws-label-left');
	if (left) left.textContent = failWord(words, 'fail_label');
	if (right) right.textContent = screen.right;
	/**
	 * @param {string} tag
	 * @param {string} [cls]
	 * @param {string} [text]
	 */
	const el = (tag, cls, text) => {
		const e = doc.createElement(tag);
		if (cls) e.className = cls;
		if (text != null) e.textContent = text;
		return e;
	};
	/** A button that says it did what it was pressed for, then goes back to its word. */
	const copier = (/** @type {HTMLElement} */ b, /** @type {string} */ text) => {
		const word = b.textContent;
		b.addEventListener('click', () =>
			acts.copy(text).then(
				() => {
					b.textContent = failWord(words, 'copied');
					setTimeout(() => (b.textContent = word), 2000);
				},
				() => {}
			)
		);
	};
	const prose = el('div', 'ws-prose-in');
	prose.append(el('h1', undefined, screen.title), el('p', undefined, screen.body));
	const parts = [prose];
	if (screen.report) {
		const report = el('div', 'ws-report');
		const head = el('div', 'ws-report-head');
		const copy = el('button', 'ws-copy', failWord(words, 'copy'));
		copy.setAttribute('type', 'button');
		copier(copy, screen.report);
		head.append(el('div', 'ws-report-label', failWord(words, 'report_label')), copy);
		report.append(head, el('pre', undefined, screen.report));
		parts.push(report);
	}
	const actions = el('div', 'ws-actions');
	const primary = el('button', 'ws-btn primary', screen.primary.label);
	primary.setAttribute('type', 'button');
	if (screen.primary.act === 'reload') primary.addEventListener('click', acts.primary);
	else copier(primary, doc.location?.origin ?? '');
	const more = /** @type {HTMLAnchorElement} */ (el('a', 'ws-btn', screen.more.label));
	more.href = screen.more.href;
	more.target = '_blank';
	more.rel = 'noopener';
	actions.append(primary, more);
	parts.push(actions, el('div', 'ws-foot', screen.foot));
	at.replaceChildren(...parts);
	at.hidden = false;
}

/* Tsumiko (積子), the starting screens' own (doc/WEB-EDITION.md, "Tsumiko";
 * handoff `starting-mascot`, pasted from its build/). Plain strings, like the
 * rest of the markup, so nothing here imports a file and the bundle that takes
 * only the rules drops her (with START_MARKUP and START_STYLE, which are built
 * in calls marked pure for that). Declared above START_MARKUP, which reads
 * them as the module loads. */

/** Her drawing: one `<g>` per expression, the rest shared, hidden from
 * assistive technology. Which `<g>` shows is TSUMIKO_STYLE's. */
export const TSUMIKO_SVG = `<svg class="tk" viewBox="0 0 200 220" aria-hidden="true"><path class="a" d="M48 76C46 34 72 14 100 14C128 14 154 34 152 76L154 128C146 132 136 130 130 124L70 124C64 130 54 132 46 128Z"/><path class="b" d="M90 112V142H110V112Z"/><path class="d" d="M40 220V176C40 150 66 136 100 136C134 136 160 150 160 176V220Z"/><path class="b" d="M86 137L100 156L114 137Z"/><path class="j" d="M86 137L95 176M114 137L105 176"/><path class="b" d="M60 70C60 100 76 122 100 128C124 122 140 100 140 70C140 50 122 40 100 40C78 40 60 50 60 70Z"/><path class="a" d="M58 56C54 92 58 116 52 134L64 128C68 108 68 88 68 58Z"/><path class="a" d="M142 56C146 92 144 122 150 146L138 142C134 116 132 90 132 58Z"/><path class="a" d="M56 74C52 40 74 24 100 24C126 24 148 40 144 74L136 56L130 68L122 50L114 68L104 48L96 68L86 50L80 68L70 54L64 70Z"/><path class="k" d="M100 26C96 34 94 40 95 46M101 26C110 32 114 38 114 46M78 36C74 44 72 50 72 56"/><path class="q" d="M132 119L147 117L147.6 121L132.6 123Z"/><path class="q" d="M138 122L144 121.5L149 170L145.5 164L142 171Z"/><path class="i" d="M99 101L98 104"/><g class="tk-wait"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="m" d="M69 104L73 99M74 104L78 99M79 104L83 99M117 104L121 99M122 104L126 99M127 104L131 99"/><path class="h" d="M72 75L90 79M128 75L110 79"/><ellipse class="o" cx="77" cy="90" rx="4.5" ry="5.5"/><ellipse class="o" cx="113" cy="90" rx="4.5" ry="5.5"/><circle class="p" cx="75.5" cy="88" r="1.6"/><circle class="p" cx="111.5" cy="88" r="1.6"/><path class="h" d="M71 86Q82 81 93 86M107 86Q118 81 129 86"/><path class="i" d="M76 96Q82 97 88 96M112 96Q118 97 124 96"/><path class="h" d="M94 113Q97 110 100 113Q103 116 106 113"/></g><g class="tk-peek"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="m" d="M69 104L73 99M74 104L78 99M79 104L83 99M117 104L121 99M122 104L126 99M127 104L131 99"/><path class="h" d="M72 73Q81 69 90 72M110 72Q119 69 128 73"/><ellipse class="o" cx="82" cy="89" rx="5" ry="6.5"/><ellipse class="o" cx="118" cy="89" rx="5" ry="6.5"/><circle class="p" cx="80.5" cy="87" r="1.6"/><circle class="p" cx="116.5" cy="87" r="1.6"/><path class="h" d="M71 84Q82 78 93 84M107 84Q118 78 129 84"/><path class="i" d="M76 97Q82 98 88 97M112 97Q118 98 124 97"/><ellipse class="h" cx="100" cy="113" rx="2.5" ry="3"/></g><g class="tk-pleased"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="m" d="M69 104L73 99M74 104L78 99M79 104L83 99M117 104L121 99M122 104L126 99M127 104L131 99"/><path class="h" d="M72 74Q81 71 90 74M110 74Q119 71 128 74"/><path class="h" d="M73 91Q82 82 91 91M109 91Q118 82 127 91"/><path class="h" d="M93 110Q101 117 108 108"/></g><g class="tk-cross"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="h" d="M70 73L92 82M130 73L108 82"/><ellipse class="o" cx="83" cy="91" rx="4.5" ry="4"/><ellipse class="o" cx="117" cy="91" rx="4.5" ry="4"/><path class="h" d="M71 86L93 89M107 89L129 86"/><path class="i" d="M76 96H89M111 96H124"/><path class="h" d="M93 115Q100 109 107 115"/><path class="n" d="M164 18Q170 24 176 18M164 34Q170 28 176 34M162 20Q168 26 162 32M178 20Q172 26 178 32"/></g><g class="tk-fluster"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="m" d="M66 104L70 99M71 104L75 99M76 104L80 99M81 104L85 99M115 104L119 99M120 104L124 99M125 104L129 99M130 104L134 99"/><path class="c" d="M52 62C57 71 57 78 52 78C47 78 47 71 52 62Z"/><path class="h" d="M72 75L90 70M128 75L110 70"/><circle class="o" cx="82" cy="90" r="3"/><circle class="o" cx="118" cy="90" r="3"/><path class="h" d="M71 85Q82 77 93 85M107 85Q118 77 129 85"/><path class="i" d="M76 97Q82 99 88 97M112 97Q118 99 124 97"/><path class="h" d="M91 114Q94 110 97 114Q100 118 103 114Q106 110 109 114"/></g><g class="tk-weary"><path class="h" d="M71 82H93V96H71ZM107 82H129V96H107ZM93 88H107"/><path class="h" d="M72 75H90M110 75H128"/><path class="o" d="M77 89Q82 95 87 89ZM113 89Q118 95 123 89Z"/><path class="h" d="M74 89H90M110 89H126"/><path class="h" d="M95 113H105"/><path class="m" d="M80 116Q74 113 71 117Q68 121 73 122Q70 126 76 126"/></g><g class="tk-sorry"><path class="l" d="M72 26H94V40H72ZM106 26H128V40H106ZM94 32H106M72 30L64 34M128 30L136 34"/><path class="m" d="M69 104L73 99M74 104L78 99M79 104L83 99M117 104L121 99M122 104L126 99M127 104L131 99"/><path class="c" d="M52 62C57 71 57 78 52 78C47 78 47 71 52 62Z"/><path class="h" d="M72 77L90 71M128 77L110 71"/><ellipse class="o" cx="82" cy="93" rx="4.5" ry="4"/><ellipse class="o" cx="118" cy="93" rx="4.5" ry="4"/><circle class="p" cx="80.5" cy="91" r="1.6"/><circle class="p" cx="116.5" cy="91" r="1.6"/><path class="h" d="M71 88Q82 84 93 88M107 88Q118 84 129 88"/><path class="h" d="M94 114Q96 111 98 114Q100 117 102 114Q104 111 106 114"/></g><path class="d" d="M44 186V176C44 160 70 154 100 158C130 154 156 160 156 176V186Z"/><path class="j" d="M100 158C105 166 105 178 100 186M58 162V186M142 162V186"/><path class="f" d="M30 186H170V196H30Z"/><path class="e" d="M22 196H172V208H22Z"/><path class="d" d="M34 208H170V220H34Z"/><path class="g" d="M120 189H142V193H120ZM38 200H68V204H38ZM144 212H160V216H144Z"/><path class="j" d="M150 196V208M60 208V220"/></svg>`;

/** Her block, after `.ws-fail` inside `.ws-main`: the drawing, her name and
 * one line per expression, all hidden until the screen is revealed or fails. */
export const TSUMIKO_BLOCK = `<div class="ws-she"><div class="ws-she-fig">${TSUMIKO_SVG}</div><div class="ws-she-text"><div class="ws-she-name">TSUMIKO<span lang="ja">積子</span></div><p class="ws-she-line" data-for="wait">I wasn’t waiting for you. I just happened to be here.</p><p class="ws-she-line" data-for="peek">Don’t stare at me. Watch the steps.</p><p class="ws-she-line" data-for="pleased">There. Not that I did it for you.</p><p class="ws-she-line" data-for="private">A private window? Everything I keep would be thrown out.</p><p class="ws-she-line" data-for="storage">No storage, no shelves. Take it up with your browser.</p><p class="ws-she-line" data-for="old">This browser is older than half my stack.</p><p class="ws-she-line" data-for="unknown">That wasn’t supposed to happen. Try again. Please.</p></div></div>`;

/** Her CSS: her palette as aliases onto the app's tokens, and the expression
 * and line each `data-step` and `data-failed` picks. No script picks them.
 * The `max-height` rule stays last in START_STYLE: under 520px tall she is
 * not drawn, whatever else says `display`. */
export const TSUMIKO_STYLE = `.tk{display:block;width:100%;height:auto;stroke-linecap:round;stroke-linejoin:round;--tk-hair:var(--line-2);--tk-hair-line:var(--text-2);--tk-skin:var(--text-1);--tk-face:var(--surface-page);--tk-shine:var(--text-1);--tk-cloth:var(--surface-panel);--tk-edge:var(--text-2);--tk-mark:var(--text-2);--tk-ribbon:var(--text-2)}
[data-theme=light] .tk{--tk-hair:var(--text-1);--tk-hair-line:var(--text-1);--tk-skin:var(--surface-page);--tk-face:var(--text-1);--tk-shine:var(--surface-page);--tk-cloth:var(--line-2);--tk-edge:var(--text-1);--tk-mark:var(--text-2)}
.tk .a{fill:var(--tk-hair);stroke:var(--tk-hair-line);stroke-width:2}
.tk .b{fill:var(--tk-skin);stroke:var(--tk-face);stroke-width:2}
.tk .c{fill:var(--tk-skin);stroke:var(--tk-mark);stroke-width:1.5}
.tk .d{fill:var(--tk-cloth);stroke:var(--tk-edge);stroke-width:2}
.tk .e{fill:var(--surface-panel);stroke:var(--tk-edge);stroke-width:2}
.tk .f{fill:var(--line-1);stroke:var(--tk-edge);stroke-width:2}
.tk .g{fill:var(--text-2)}
.tk .h{fill:none;stroke:var(--tk-face);stroke-width:2.5}
.tk .i{fill:none;stroke:var(--tk-face);stroke-width:1.5}
.tk .j{fill:none;stroke:var(--tk-edge);stroke-width:1.5}
.tk .k{fill:none;stroke:var(--tk-shine);stroke-width:1.5}
.tk .l{fill:none;stroke:var(--tk-shine);stroke-width:2.5}
.tk .m{fill:none;stroke:var(--tk-mark);stroke-width:1.5}
.tk .n{fill:none;stroke:var(--tk-mark);stroke-width:2}
.tk .o{fill:var(--tk-face)}
.tk .p{fill:var(--tk-shine)}
.tk .q{fill:var(--tk-ribbon);stroke:var(--tk-hair-line);stroke-width:1.5}
.tk>g{display:none}
.ws:not([data-failed]) .tk-wait{display:inline}
.ws:is([data-step="2"],[data-step="3"],[data-step="4"]):not([data-failed]) .tk-wait{display:none}
.ws:is([data-step="2"],[data-step="3"]):not([data-failed]) .tk-peek{display:inline}
.ws[data-step="4"]:not([data-failed]) .tk-pleased{display:inline}
.ws[data-step="4"]:not([data-failed]) .tk{--tk-ribbon:var(--accent)}
.ws[data-failed=private] .tk-fluster,.ws[data-failed=storage] .tk-cross,.ws[data-failed=old] .tk-weary,.ws[data-failed=unknown] .tk-sorry{display:inline}
.ws-she{display:none;align-items:stretch;max-width:560px;margin:28px var(--pad) var(--pad);border:1px solid var(--line-1)}
.ws[data-revealed] .ws-she,.ws[data-failed] .ws-she{display:flex}
.ws-she-fig{width:136px;flex-shrink:0;display:flex;align-items:flex-end;padding:14px 12px 0;border-right:1px solid var(--line-1)}
.ws-she-text{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:8px;padding:16px 18px}
.ws-she-name{display:flex;align-items:baseline;gap:10px;font:var(--type-label);letter-spacing:var(--tracking-label);color:var(--text-2)}
.ws-she-name span{font:400 13px var(--font-mono);letter-spacing:0}
.ws .ws-she-line{margin:0;font:400 17px/1.45 var(--font-sans);color:var(--text-1)}
.ws-she-line{display:none}
.ws:not([data-failed]) .ws-she-line[data-for=wait]{display:block}
.ws:is([data-step="2"],[data-step="3"],[data-step="4"]):not([data-failed]) .ws-she-line[data-for=wait]{display:none}
.ws:is([data-step="2"],[data-step="3"]):not([data-failed]) .ws-she-line[data-for=peek],.ws[data-step="4"]:not([data-failed]) .ws-she-line[data-for=pleased],.ws[data-failed=private] .ws-she-line[data-for=private],.ws[data-failed=storage] .ws-she-line[data-for=storage],.ws[data-failed=old] .ws-she-line[data-for=old],.ws[data-failed=unknown] .ws-she-line[data-for=unknown]{display:block}
@media (max-width:599px){
.ws-she-fig{width:104px;padding:12px 10px 0}
.ws-she-text{padding:14px}
.ws .ws-she-line{font-size:16px}
}
@media (max-height:519px){
.ws-she{display:none!important}
}`;

const wordmark = (/** @type {string} */ cls) =>
	`<span class="ws-wordmark ${cls}"><span class="ws-latin">TSUNDOKU</span><span class="ws-jp" lang="ja">積ん読</span></span>`;

/** The screen as the shell first paints it: a later visit's picture, which
 * `drawStart` turns into a first visit's before anything is drawn.
 *
 * Built in a call marked pure, as START_STYLE is, so the bundle of boot.js,
 * which imports only the rules, drops it whole: a bare template whose
 * interpolations call something (`STEPS.map`) or name another constant is
 * kept for them, and Tsumiko would ship twice, once in index.html and once
 * in boot.js. */
export const START_MARKUP = /* @__PURE__ */ (() => `<div id="web-start" class="ws" data-step="0">
<aside class="ws-side">${wordmark('ws-side-mark')}</aside>
<div class="ws-main">
<header class="ws-bar"><div class="ws-left">${wordmark('ws-bar-mark')}</div><div class="ws-middle"></div><div class="ws-rule" aria-hidden="true"><div class="ws-fill"></div></div></header>
<div class="ws-label"><div class="ws-label-left">${START_WORDS.label_starting}</div><div class="ws-label-right">${START_WORDS.step_library}</div></div>
<div class="ws-body">
<div class="ws-prose"><div class="ws-prose-in"><h1 data-w="title">${START_WORDS.title}</h1><p data-w="body">${START_WORDS.body}</p></div></div>
<div class="ws-steps-at"><ol class="ws-steps">${STEPS.map(
	(s, i) =>
		`<li class="ws-step" data-state="${i === 0 ? 'now' : 'todo'}"><div class="ws-num"><div class="ws-box">${String(i + 1).padStart(2, '0')}</div></div><div class="ws-text"><div class="ws-step-label" data-w="step_${s.id}">${s.label}</div>${s.note ? `<div class="ws-step-note" data-w="step_${s.id}_note">${s.note}</div>` : ''}</div><div class="ws-status">${i === 0 ? START_WORDS.now : ''}</div></li>`
).join('')}</ol></div>
</div>
<div class="ws-fail" hidden></div>
${TSUMIKO_BLOCK}
</div>
</div>`)();

/**
 * The screen's CSS. The app's tokens (the shell links the app's stylesheets,
 * so they are there before the first paint), and the frame the app's own
 * library has, so the app opens over it without anything moving: the top
 * bar's cells and height (`TopBar`), the wordmark (`Wordmark`, 17px in the
 * desktop's sidebar), the section label (`SectionLabel`), the header's rule
 * (`NavLine`). The interior is the handoff's, transcribed
 * (doc/WEB-EDITION.md, "Where it departs from the handoff"). Under 520px
 * tall (a phone on its side) the same frame is drawn tighter, so all four
 * steps sit above the fold. Tsumiko's comes last, so her short-window rule is
 * the last word on her `display`.
 */
export const START_STYLE = /* @__PURE__ */ (() => `
.ws{position:fixed;inset:0;z-index:100;display:flex;overflow-y:auto;background:var(--surface-page);color:var(--text-1);font-family:var(--font-sans)}
.ws-side{display:none}
.ws-main{flex:1;min-width:0;display:flex;flex-direction:column}
.ws-wordmark{display:inline-flex;align-items:center;gap:12px;white-space:nowrap}
.ws-latin{font:var(--type-wordmark);letter-spacing:.02em;font-size:18px}
.ws-jp{font:400 13px var(--font-mono);color:var(--text-2)}
.ws-bar{position:relative;flex-shrink:0;display:flex;align-items:stretch;height:var(--header-h);border-bottom:var(--hairline)}
.ws-left{display:flex;align-items:center;padding:0 var(--pad);border-right:var(--hairline)}
.ws-middle{flex:1;min-width:0}
.ws-rule{position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--text-1)}
.ws-fill{width:0;height:2px;background:var(--accent)}
.ws[data-failed] .ws-rule{display:none}
.ws-label{flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:24px var(--pad) 12px;font:var(--type-label);letter-spacing:var(--tracking-label);color:var(--text-2)}
.ws-label-right{white-space:nowrap}
.ws-body{display:none;flex-direction:column;gap:28px;padding:12px var(--pad) 0}
.ws[data-revealed]:not([data-failed]) .ws-body{display:flex}
.ws-prose-in{display:flex;flex-direction:column;gap:12px;max-width:560px}
.ws h1{margin:0;font:500 22px/1.25 var(--font-sans)}
.ws p{margin:0;font:400 17px/1.5 var(--font-sans);color:var(--text-prose)}
.ws-steps{margin:0;padding:0;list-style:none;border:1px solid var(--line-1)}
.ws-step{display:flex;align-items:stretch;min-height:60px}
.ws-step+.ws-step{border-top:1px solid var(--line-1)}
.ws-num{width:64px;flex-shrink:0;display:flex;align-items:center;justify-content:center}
.ws-box{width:32px;height:32px;display:flex;align-items:center;justify-content:center;font:500 13px var(--font-mono);border:1px solid var(--line-2);color:var(--text-2)}
.ws-text{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:4px;padding:10px 0}
.ws-step-label{font:500 14px/1.2 var(--font-mono);letter-spacing:.04em;color:var(--text-2)}
.ws-step-note{font:400 13px/1.3 var(--font-mono);color:var(--text-2)}
.ws-status{display:flex;align-items:center;padding:0 18px;font:500 12px var(--font-mono);letter-spacing:.06em;color:var(--text-2)}
.ws-step[data-state=done] .ws-box{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.ws-step[data-state=now] .ws-box{border-color:var(--text-1);color:var(--text-1)}
.ws-step:is([data-state=done],[data-state=now]) .ws-step-label,.ws-step[data-state=now] .ws-status{color:var(--text-1)}
.ws-fail{display:flex;flex-direction:column;gap:28px;padding:12px var(--pad) 0}
.ws-fail[hidden]{display:none}
.ws-fail h1{font-size:28px}
.ws-actions{display:flex;gap:12px}
.ws-btn{height:56px;padding:0 28px;display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:0;font:500 16px var(--font-mono);text-transform:uppercase;text-decoration:none;cursor:pointer;background:transparent;color:var(--text-1);border:1px solid var(--line-2)}
.ws-btn.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
.ws-report{border:1px solid var(--line-1)}
.ws-report-head{display:flex;align-items:stretch;border-bottom:1px solid var(--line-1)}
.ws-report-label{flex:1;min-width:0;display:flex;align-items:center;min-height:48px;padding:0 16px;font:500 12px var(--font-mono);letter-spacing:.06em;color:var(--text-2)}
.ws-copy{padding:0 24px;border:0;border-left:1px solid var(--line-1);border-radius:0;background:transparent;color:var(--text-1);font:500 14px/1.2 var(--font-mono);letter-spacing:.04em;cursor:pointer}
.ws-report pre{margin:0;padding:14px 16px;font:400 13px/1.5 var(--font-mono);color:var(--text-2);white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text}
.ws-foot{font:400 13px/1.3 var(--font-mono);color:var(--text-2)}
@media (max-width:599px){
.ws-jp{display:none}
.ws-fail h1{font-size:24px}
.ws-actions{flex-direction:column}
}
@media (min-width:1024px){
.ws-body{flex-direction:row;align-items:flex-start;gap:48px}
.ws-prose{flex:1 1 0;min-width:0}
.ws-steps-at{flex:0 0 460px}
}
@media (min-width:1024px) and (pointer:fine){
.ws-side{display:flex;flex-direction:column;width:var(--sidebar-w);flex-shrink:0;border-right:var(--hairline)}
.ws-side-mark{height:64px;padding:0 24px;border-bottom:var(--hairline)}
.ws-side-mark .ws-latin{font-size:17px}
.ws-left{display:none}
.ws-body{gap:56px}
.ws-prose{flex:0 1 560px}
.ws-steps-at{flex:0 0 440px}
}
@media (max-height:519px){
.ws-label{padding:10px var(--pad) 6px}
.ws-body{gap:12px;padding-top:4px}
.ws-prose-in{gap:6px}
.ws-step{min-height:40px}
.ws-text{padding:2px 0}
}
/* Tsumiko has no face or line for a plain-http address yet (they are the
 * design's to draw), and drawn without them she would be an empty frame. So
 * she is not drawn there. Before TSUMIKO_STYLE, which must end this sheet,
 * so the doubled class outweighs its .ws[data-failed] .ws-she{display:flex}. */
.ws.ws[data-failed=insecure] .ws-she{display:none}
${TSUMIKO_STYLE}
`)();

/**
 * The screens' words out of the message files (adapter, at build time): for
 * each language, its `web_start_*` messages with the prefix dropped. A word
 * here is drawn with a plain replace, so a message that is not a plain string
 * (a plural) is refused rather than drawn as code.
 *
 * @param {Record<string, Record<string, unknown>>} messages each language's file, parsed
 * @returns {Record<string, Record<string, string>>}
 */
export function startWordsOf(messages) {
	/** @type {Record<string, Record<string, string>>} */
	const out = {};
	for (const [lang, file] of Object.entries(messages)) {
		/** @type {Record<string, string>} */
		const words = {};
		for (const [key, value] of Object.entries(file)) {
			if (!key.startsWith(WORDS_PREFIX)) continue;
			if (typeof value !== 'string')
				throw new Error(`tsundoku-web: ${lang}'s ${key} must be a plain string`);
			words[key.slice(WORDS_PREFIX.length)] = value;
		}
		out[lang] = words;
	}
	return out;
}

/**
 * Puts the starting screen into the shell (adapter, at build time): its CSS,
 * the theme and the words in <head>, the screen first in <body> with the
 * script that puts it into the tab's language and draws where this start is,
 * both run before the first paint. Without `words` the screen stays in the
 * English it is built in.
 *
 * @param {string} html the shell, after `holdTheStart`
 * @param {{ build: string, words?: Record<string, Record<string, string>> }} options
 *   `build`: the build's version, for the unknown failure's report; `words`:
 *   every language's (`startWordsOf`)
 */
export function paintTheStart(html, { build, words }) {
	if (!html.includes('</head>') || !/<body[^>]*>/.test(html))
		throw new Error('tsundoku-web: the shell has no <head> or <body> to paint the start in');
	// Inert until read: `<` escaped, so no word can close the element.
	const carried = words
		? `<script type="application/json" id="web-start-words">${JSON.stringify(words).replace(/</g, '\\u003c')}</script>`
		: '';
	const head = `<style id="web-start-style">${START_STYLE.trim()}</style><script>(${themeBeforePaint})(document, window);</script>${carried}`;
	const body = `${START_MARKUP}<script>document.getElementById('web-start').dataset.build = ${JSON.stringify(build)};{const all = (${wordsIn})(document);const lang = all ? (${startLocale})(document.cookie, navigator.languages, Object.keys(all)) : null;const words = lang ? all[lang] : undefined;if (lang) (${relabelStart})(document, lang, words);(${drawStart})(document, (${startView})(window, Date.now()), words);}</script>`;
	return html
		.replace('</head>', `${head}</head>`)
		.replace(/<body[^>]*>/, (open) => `${open}${body}`);
}
