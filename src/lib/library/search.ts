import { topics } from '../help/topics.ts';
import { upper } from '../i18n/format.ts';
import { m } from '../paraglide/messages.js';

/**
 * What the search field can say. Most input is a query; a few exact strings
 * are commands, and they are exact on purpose -- reveal must never be one
 * accidental keystroke away, so `reveal` without the slash is just a query.
 */
export type SearchInput =
	| { type: 'empty' }
	| { type: 'query'; text: string }
	| { type: 'command'; command: Command }
	/** A page, offered as a result rather than run blind: `/settings`, `/settings watching`. */
	| { type: 'page'; label: string; href: string };

export type Command =
	'reveal' | 'hide' | 'light' | 'dark' | 'incognito' | 'scan' | 'lock' | 'unlock' | 'words';

const COMMANDS: Record<string, Command> = {
	'/reveal': 'reveal',
	'/hide': 'hide',
	'/light': 'light',
	'/dark': 'dark',
	'/incognito': 'incognito',
	'/scan': 'scan',
	// The fingerprint gate: enrol this device, or take the gate away.
	'/lock': 'lock',
	'/unlock': 'unlock',
	// The words looked up in Japanese, waiting for review (doc/JAPANESE.md).
	'/words': 'words'
};

export function parseSearch(raw: string): SearchInput {
	const text = raw.trim();
	if (text === '') return { type: 'empty' };
	const command = COMMANDS[text.toLowerCase()];
	if (command) return { type: 'command', command };
	// SETTINGS, and a section by its name (doc/SETTINGS.md, "Getting there").
	// Each page's command is also its Portuguese word, in every language: a
	// command is exact, so a reader who switches language keeps the one they know.
	const settings = /^\/(?:settings|configuracoes|configurações)(?:\s+(\S.*))?$/i.exec(text);
	if (settings) {
		const word = (settings[1] ?? '').trim().toLowerCase();
		return {
			type: 'page',
			label: word ? `${m.name_settings()} · ${upper(word)}` : m.name_settings(),
			href: word ? `/settings?section=${encodeURIComponent(word)}` : '/settings'
		};
	}
	// HELP, and a topic by a word of it (doc/HELP.md): `/help`, `/help phone`.
	const help = /^\/(?:help|ajuda)(?:\s+(\S.*))?$/i.exec(text);
	if (help) {
		const word = (help[1] ?? '').trim().toLowerCase();
		const topic = word ? helpTopicFor(word) : null;
		return {
			type: 'page',
			label: topic ? `${m.name_help()} · ${upper(topic.title)}` : m.name_help(),
			href: topic ? (topic.slug === 'start' ? '/start' : `/help/${topic.slug}`) : '/help'
		};
	}
	// HIGHLIGHTS (doc/HIGHLIGHTS.md): `/highlights`, and `/highlights lamp`
	// lands there with the word in its search.
	const highlights = /^\/(?:highlights|destaques)(?:\s+(\S.*))?$/i.exec(text);
	if (highlights) {
		const words = (highlights[1] ?? '').trim();
		return {
			type: 'page',
			label: words ? `${m.name_highlights()} · ${upper(words)}` : m.name_highlights(),
			href: words ? `/highlights?q=${encodeURIComponent(words)}` : '/highlights'
		};
	}
	return { type: 'query', text };
}

/**
 * What a top search bar's text means. Every bar draws a leading
 * `/` as its prompt, so only `filter` is the bar's own list: a command runs on
 * the screen the bar is on, a page opens, and a `/`-led string naming neither
 * is `unknown` and is said plainly rather than filtered for. A query that
 * never starts with `/` is always `filter`.
 */
export type BarInput =
	| { type: 'filter' }
	| { type: 'command'; command: Command }
	| { type: 'page'; label: string; href: string }
	| { type: 'unknown'; text: string };

export function parseBar(raw: string): BarInput {
	const parsed = parseSearch(raw);
	if (parsed.type === 'empty') return { type: 'filter' };
	if (parsed.type === 'query') {
		const text = raw.trim();
		return text.startsWith('/') ? { type: 'unknown', text } : { type: 'filter' };
	}
	return parsed;
}

/** A topic by a word of its title or its parts: "phone", "download", "update". */
function helpTopicFor(word: string) {
	const all = topics();
	return (
		all.find((t) => t.slug.startsWith(word)) ??
		all.find((t) => `${t.title} ${t.meta}`.toLowerCase().includes(word)) ??
		null
	);
}

/**
 * Split a title around the first case-insensitive match, so the match can be
 * highlighted without the title's own casing being changed. The match is found
 * by `searchFold`, as the search found the title.
 *
 * Lowered, a dotted capital İ (U+0130) becomes two code units, i and a
 * combining dot, and it is the one code point whose length changes. So past
 * an İ an offset in the lowered title is not the title's: it is walked back a
 * code point at a time, and a match that starts or ends inside İ's pair takes
 * the whole İ.
 */
export function splitMatch(
	title: string,
	query: string
): { pre: string; mid: string; post: string } {
	const q = searchFold(query.trim());
	const low = searchFold(title);
	const at = q === '' ? -1 : low.indexOf(q);
	if (at < 0) return { pre: title, mid: '', post: '' };
	let start = at;
	let end = at + q.length;
	if (low.length !== title.length) {
		const stop = end;
		start = 0;
		end = title.length;
		for (let t = 0, l = 0; t < title.length;) {
			const c = String.fromCodePoint(title.codePointAt(t)!);
			const next = l + searchFold(c).length;
			if (next <= at) start = t + c.length;
			if (next >= stop) {
				end = t + c.length;
				break;
			}
			l = next;
			t += c.length;
		}
	}
	return { pre: title.slice(0, start), mid: title.slice(start, end), post: title.slice(end) };
}

/**
 * Escape a user query for a SQLite LIKE with `ESCAPE '\'`: the name holds it
 * anywhere (`%…%`, a search's), or starts with it (`…%`, the tag field's
 * suggestions). One escape for both forms.
 */
export function likePattern(query: string, at: 'anywhere' | 'start' = 'anywhere'): string {
	const text = query.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
	return at === 'start' ? `${text}%` : `%${text}%`;
}

/**
 * One fold for both sides of a library search, the query and every name it is
 * compared with: case, by Unicode's own mapping, with a final ς folded as σ,
 * and nothing else (an accent stays, as does punctuation). Lowered, a capital
 * Σ that ends the text is a final ς, and the same Σ inside a word, a letter
 * after it, is σ; folded as one, a prefix typed in capitals (ΠΑΣ) still finds
 * its word (ΠΑΣΑ). The lengths stay as they were. A shelf, a series and a
 * Work are found by the same rule, and so is a series in a Work's + ADD A
 * SERIES picker (`addableSeries`) and a tag the tag field suggests
 * (`suggestTags`), so `CAFÉ` finds "café" wherever it is.
 *
 * No locale is asked, so the fold is the same on every host and in every tab:
 * under a Turkish or Azeri default `toLocaleLowerCase()` lowers I to a dotless
 * ı wherever the string holds a character past U+00FF (a ’ is enough), and
 * KITE’S would miss "kite". The cost: İ lowers to i and a combining dot, so a
 * query typed with İ finds only İ.
 */
export const searchFold = (s: string) => s.toLowerCase().replace(/ς/g, 'σ');

/**
 * The `LIKE` that finds at least every name `searchFold` does, for the SQL
 * pass a search narrows first (`at` as `likePattern`'s). SQLite's `LIKE` folds
 * ASCII letters only, and no SQL function may fold the rest (the tab's
 * database has no user functions: `web/sqlite.js`), so each letter outside
 * ASCII that has another case (by the same mapping, no locale) is any one
 * character here, and the fold keeps the names that match.
 */
export function widePattern(query: string, at: 'anywhere' | 'start' = 'anywhere'): string {
	return likePattern(query, at).replace(/[^\p{ASCII}]/gu, (c) =>
		c.toLowerCase() !== c || c.toUpperCase() !== c ? '_' : c
	);
}
