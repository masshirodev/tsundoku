import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { overwriteGetLocale } from '$lib/paraglide/runtime';
import type { Edition } from '$lib/library/start';
import { offlineNeeds } from '$lib/library/downloads';
import { pageSheetLine, quoteSheetLine } from '$lib/library/highlights';
import { enginePartLine, engineDownLine, stalledLine } from '$lib/waiting';
import { lostAnswer } from '$lib/web/takeover';
import * as words from '$lib/web/words';
import { runsFfmpeg, runsOcr } from '$lib/server/edition';

/**
 * The sentences that name the server's machine (src/lib/web/words.ts), each in
 * the three editions; then a sweep of everything the app can draw, so a new
 * sentence that says "workstation" gets its answer for a tab and a phone, or a
 * reason here why neither can show it.
 */

/** [what, the function, self-hosted, a tab, THIS PHONE]. */
const SAYS: [string, (on: Edition) => string, string, string, string][] = [
	[
		'a read nobody answered',
		words.noAnswer,
		'THE WORKSTATION DID NOT ANSWER',
		'TSUNDOKU DID NOT ANSWER',
		'TSUNDOKU DID NOT ANSWER'
	],
	[
		'a page that did not load',
		words.pageNoAnswer,
		'WORKSTATION DID NOT ANSWER',
		'TSUNDOKU DID NOT ANSWER',
		'TSUNDOKU DID NOT ANSWER'
	],
	[
		'a value not saved',
		words.saveNoAnswer,
		'WORKSTATION DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST',
		'TSUNDOKU DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST',
		'TSUNDOKU DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST'
	],
	[
		'a value waiting on the device to be sent',
		(on: Edition) => words.saveNoAnswer(on, true),
		'WAITS ON THIS DEVICE · SENT WHEN THE WORKSTATION ANSWERS',
		// A tab's server is never out of reach, so nothing waits there: the words stay.
		'TSUNDOKU DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST',
		'TSUNDOKU DID NOT ANSWER · TRIES AGAIN WITH THE NEXT REQUEST'
	],
	[
		'a row kept for the whole library',
		words.allScope,
		'ALL DEVICES',
		'FOR THE LIBRARY',
		'FOR THE LIBRARY'
	],
	[
		'a search nobody answered',
		words.unanswered,
		'the workstation did not answer',
		'tsundoku did not answer',
		'tsundoku did not answer'
	],
	[
		'a search answered with an error',
		(on) => words.answered(on, 500),
		'the workstation answered 500',
		'tsundoku answered 500',
		'tsundoku answered 500'
	],
	[
		'a comparison nobody answered',
		(on) => words.asSentence(words.unanswered(on)),
		'The workstation did not answer',
		'tsundoku did not answer',
		'tsundoku did not answer'
	],
	[
		'a change',
		words.noChange,
		'THE WORKSTATION DID NOT ANSWER · NOTHING CHANGED',
		'TSUNDOKU DID NOT ANSWER · THE CHANGE IS NOT CONFIRMED',
		'TSUNDOKU DID NOT ANSWER · THE CHANGE IS NOT CONFIRMED'
	],
	[
		'a group',
		(on) => words.notDone(on, 'group'),
		'DID NOT GROUP · THE WORKSTATION DID NOT ANSWER',
		'GROUPING NOT CONFIRMED · TSUNDOKU DID NOT ANSWER',
		'GROUPING NOT CONFIRMED · TSUNDOKU DID NOT ANSWER'
	],
	[
		'a delete',
		(on) => words.notDone(on, 'delete'),
		'NOT DELETED · THE WORKSTATION DID NOT ANSWER',
		'DELETE NOT CONFIRMED · TSUNDOKU DID NOT ANSWER',
		'DELETE NOT CONFIRMED · TSUNDOKU DID NOT ANSWER'
	],
	[
		'a colour',
		(on) => words.notDone(on, 'colour'),
		'COLOUR NOT CHANGED · THE WORKSTATION DID NOT ANSWER',
		'COLOUR NOT CONFIRMED · TSUNDOKU DID NOT ANSWER',
		'COLOUR NOT CONFIRMED · TSUNDOKU DID NOT ANSWER'
	],
	[
		'a passage brought back',
		(on) => words.notDone(on, 'back'),
		'NOT BROUGHT BACK · THE WORKSTATION DID NOT ANSWER',
		'UNDO NOT CONFIRMED · TSUNDOKU DID NOT ANSWER',
		'UNDO NOT CONFIRMED · TSUNDOKU DID NOT ANSWER'
	],
	[
		'a page put back',
		(on) => words.unsure(on, 'undo'),
		'NOT PUT BACK',
		'UNDO NOT CONFIRMED',
		'UNDO NOT CONFIRMED'
	],
	[
		'a highlight',
		(on) => words.notDone(on, 'keep'),
		'NOT KEPT · THE WORKSTATION DID NOT ANSWER',
		'HIGHLIGHT NOT CONFIRMED · TSUNDOKU DID NOT ANSWER',
		'HIGHLIGHT NOT CONFIRMED · TSUNDOKU DID NOT ANSWER'
	],
	[
		'a refusal',
		words.refusedIt,
		'THE WORKSTATION REFUSED IT',
		'TSUNDOKU REFUSED IT',
		'TSUNDOKU REFUSED IT'
	],
	[
		'a decision not carried out',
		words.couldNot,
		'THE WORKSTATION COULDN’T CARRY THAT OUT',
		'TSUNDOKU COULDN’T CARRY THAT OUT',
		'TSUNDOKU COULDN’T CARRY THAT OUT'
	],
	[
		'a quote that waits',
		words.waitsToGo,
		'○ WAITING TO BE SENT · ON THIS DEVICE UNTIL THE WORKSTATION ANSWERS',
		'○ WAITING TO BE SENT · ON THIS DEVICE UNTIL TSUNDOKU ANSWERS',
		'○ WAITING TO BE SENT · ON THIS DEVICE UNTIL TSUNDOKU ANSWERS'
	],
	[
		'sign-ins',
		words.signInsNeed,
		'○ OFFLINE · SIGN-INS NEED THE WORKSTATION',
		'○ OFFLINE · SIGN-INS NEED THE INTERNET',
		'○ OFFLINE · SIGN-INS NEED THE INTERNET'
	],
	[
		'a page’s menu',
		(on) => words.pageNeeds(on, true),
		'HIGHLIGHTS AND COVERS NEED THE WORKSTATION',
		'HIGHLIGHTS AND COVERS OF A PAGE READ ONLINE NEED THE INTERNET',
		'HIGHLIGHTS AND COVERS OF A PAGE READ ONLINE NEED THE INTERNET'
	],
	[
		'a page’s menu with no highlight',
		(on) => words.pageNeeds(on, false),
		'COVERS NEED THE WORKSTATION',
		'A COVER FROM A PAGE READ ONLINE NEEDS THE INTERNET',
		'A COVER FROM A PAGE READ ONLINE NEEDS THE INTERNET'
	],
	[
		'a catalogue out of reach',
		words.catalogueOut,
		'THE WORKSTATION HAS NO INTERNET · SEARCH AGAIN AND PASTE A LINK WAIT FOR IT',
		'SEARCH AGAIN AND PASTE A LINK WAIT FOR IT',
		'SEARCH AGAIN AND PASTE A LINK WAIT FOR IT'
	],
	[
		'the next chapter, offline',
		(on) => words.opensOnce(on, 'Chapter 4'),
		'Chapter 4 opens once the workstation is reachable.',
		'Chapter 4 opens once the internet is back.',
		'Chapter 4 opens once the internet is back.'
	],
	[
		'this chapter, offline',
		words.thisOpensOnce,
		'It opens once the workstation is reachable.',
		'It opens once the internet is back.',
		'It opens once the internet is back.'
	],
	[
		'the next episode, offline',
		(on) => words.playsOnce(on, 'Episode 2'),
		'Episode 2 plays once the workstation is reachable.',
		'Episode 2 plays once the internet is back.',
		'Episode 2 plays once the internet is back.'
	],
	[
		'this episode, offline',
		words.thisPlaysOnce,
		'It plays once the workstation is reachable. Downloaded episodes the device keeps play offline.',
		'It plays once the internet is back.',
		'It plays once the internet is back.'
	],
	[
		'a next chapter nothing opens',
		(on) => words.notHere(on, 'Chapter 4'),
		"Chapter 4 isn't on the workstation: it was read online, or hasn't been copied over yet. A scan picks it up once it is.",
		"Chapter 4 isn't here: it has no file on this device, and no source here reads it online.",
		"Chapter 4 isn't here: it has no file on this device, and no source here reads it online."
	],
	[
		'a book whose file went',
		words.fileGone,
		'The workstation has no file at this place any more. A rescan will mark it not downloaded.',
		'There is no file at this place any more. A rescan will mark it not downloaded.',
		'There is no file at this place any more. A rescan will mark it not downloaded.'
	],
	[
		'a book nobody answered for',
		words.bookNoAnswer,
		'The workstation did not answer, and this book isn’t kept on the tablet yet.',
		'tsundoku did not answer. Try again in a moment.',
		'tsundoku did not answer. Try again in a moment.'
	],
	[
		'the highlights’ disk line',
		words.place,
		'ON THE WORKSTATION',
		'IN THIS BROWSER',
		'ON THIS DEVICE'
	],
	[
		'where a setting is',
		words.keptPlace,
		'KEPT ON THE WORKSTATION',
		'KEPT IN THIS BROWSER',
		'KEPT ON THIS DEVICE'
	],
	[
		'a default a device may override',
		words.defaultScope,
		'DEFAULT · EVERY DEVICE',
		'DEFAULT · FOR THE LIBRARY',
		'DEFAULT · FOR THE LIBRARY'
	],
	[
		'who sets the WebView where no launcher does',
		words.webviewWhere,
		'SET WHERE THE ENGINE IS STARTED (ENGINE_WEBVIEW)',
		'JAVA IN A TAB HAS NO WEBVIEW, SO THE EXTENSIONS THAT NEED ONE DON’T RUN HERE YET',
		'THE PHONE’S OWN WEBVIEW · NOTHING TO DOWNLOAD'
	],
	[
		'where a page’s copy is',
		words.copyPlace,
		'A COPY ON THE WORKSTATION',
		'A COPY IN THIS BROWSER',
		'A COPY ON THIS DEVICE'
	],
	[
		'whose logs a report holds',
		words.logsPlace,
		"THIS COMPUTER'S LOGS",
		'IN THIS BROWSER',
		'ON THIS DEVICE'
	],
	[
		'SETTINGS’ legend',
		words.oneValue,
		'KEPT ON THE WORKSTATION · ONE VALUE EVERYWHERE',
		'KEPT IN THIS BROWSER · ONE VALUE FOR THE LIBRARY',
		'KEPT ON THIS DEVICE · ONE VALUE FOR THE LIBRARY'
	],
	[
		'LOOK’s foot',
		words.lookKept,
		"THE LIBRARY'S LOOK · EVERY DEVICE, THE TV TOO · KEPT ON THE WORKSTATION · ALSO IN SETTINGS › WATCHING",
		"THE LIBRARY'S LOOK · KEPT IN THIS BROWSER · ALSO IN SETTINGS › WATCHING",
		"THE LIBRARY'S LOOK · KEPT ON THIS DEVICE · ALSO IN SETTINGS › WATCHING"
	],
	[
		'one series’ files',
		(on) => words.filesOf(on, true),
		'ITS FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION.',
		'ITS FILES ARE ERASED FROM THIS DEVICE.',
		'ITS FILES ARE ERASED FROM THIS DEVICE.'
	],
	[
		'a selection’s files',
		(on) => words.filesOf(on, false),
		'THEIR FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION.',
		'FILES DOWNLOADED HERE ARE ERASED. YOUR OWN FILES STAY.',
		'FILES DOWNLOADED HERE ARE ERASED. YOUR OWN FILES STAY.'
	],
	[
		'the other copy of a pair, under KEEP',
		words.toTrash,
		'TO TRASH',
		'LEAVES THE LIBRARY',
		'LEAVES THE LIBRARY'
	],
	[
		'a pair kept',
		(on) => words.keptOne(on, 'A', 'B'),
		'KEPT A · B TO THE TRASH',
		'KEPT A · B LEAVES THE LIBRARY · YOUR OWN FILES STAY',
		'KEPT A · B LEAVES THE LIBRARY · YOUR OWN FILES STAY'
	],
	[
		'the files of many settled together',
		words.filesOfMany,
		'THEIR FILES MOVE TO THE TRASH FOLDER ON THE WORKSTATION. THE SPACE IS BACK WHEN YOU EMPTY IT.',
		'FILES DOWNLOADED HERE ARE ERASED. YOUR OWN FILES STAY.',
		'THEIR FILES ARE ERASED FROM THIS DEVICE. THE SPACE IS BACK AT ONCE.'
	],
	[
		'a KEEP refused',
		words.keepRefused,
		'A BOOK CAN’T GO TO THE TRASH · THE PAIR ISN’T WHAT IT WAS',
		'A BOOK CAN’T LEAVE THE LIBRARY · THE PAIR ISN’T WHAT IT WAS',
		'A BOOK CAN’T LEAVE THE LIBRARY · THE PAIR ISN’T WHAT IT WAS'
	],
	['a scan', words.scanning, 'SCANNING ON WORKSTATION', 'READING YOUR FILES', 'READING YOUR FILES'],
	[
		'RESCAN’s question',
		words.rescanReads,
		'READS THE LIBRARY FOLDER ON THE WORKSTATION AGAIN.',
		'READS YOUR OWN FILES AGAIN.',
		'READS YOUR OWN FILES AGAIN.'
	],
	[
		'a site’s check',
		words.checking,
		'THE SOURCE IS CHECKING THE WORKSTATION',
		'THE SOURCE IS CHECKING THIS BROWSER',
		'THE SOURCE IS CHECKING THIS DEVICE'
	],
	[
		'how long a check holds',
		words.checkHolds,
		'until the workstation restarts',
		'for as long as this browser keeps its answer',
		'until the app closes'
	],
	[
		'the engine, under SOURCES NOT ANSWERING',
		enginePartLine,
		'THE WORKSTATION ANSWERED · THE PART THAT TALKS TO SOURCES DID NOT',
		'NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB',
		'NOT ANSWERING · THE EXTENSION ENGINE ON THIS DEVICE'
	],
	[
		'the engine, in a band',
		(on) => engineDownLine(on !== 'self', on),
		'○ NOT ANSWERING · THE EXTENSION ENGINE ON THE WORKSTATION',
		'○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB',
		'○ NOT ANSWERING · THE EXTENSION ENGINE ON THIS DEVICE'
	],
	[
		'a long wait',
		(on) => stalledLine(on !== 'self'),
		'○ WORKSTATION NOT ANSWERING',
		'○ STILL WORKING ON IT',
		'○ STILL WORKING ON IT'
	],
	[
		'downloading, offline',
		(on) => offlineNeeds(on !== 'self'),
		'DOWNLOADING NEEDS THE WORKSTATION',
		'DOWNLOADING NEEDS THE INTERNET',
		'DOWNLOADING NEEDS THE INTERNET'
	]
];

const NAMES = /(?<![\w$.])workstation(?!\w)/i;

afterEach(() => overwriteGetLocale(() => 'en'));

describe('a sentence about the server', () => {
	it.each(SAYS)('%s', (_what, say, self, web, local) => {
		expect(say('self')).toBe(self);
		expect(say('web')).toBe(web);
		expect(say('local')).toBe(local);
	});

	it('names no workstation in a tab or on the phone, in either language', () => {
		for (const l of ['en', 'pt-BR'] as const) {
			overwriteGetLocale(() => l);
			for (const [what, say] of SAYS)
				for (const on of ['web', 'local'] as const)
					expect(say(on), `${l} ${what}`).not.toMatch(NAMES);
		}
	});

	/** Rows whose self-hosted words are a message, translated: they name no workstation. */
	const TRANSLATED = new Set(['RESCAN’s question', 'a row kept for the whole library']);

	it('is the self-hosted app’s own in Portuguese too, where the screen is in English', () => {
		overwriteGetLocale(() => 'pt-BR');
		for (const [what, say, self] of SAYS)
			if (!TRANSLATED.has(what)) expect(say('self'), what).toBe(self);
	});

	it('has every function of the module in the table above', () => {
		const source = read('src/lib/web/words.ts');
		const named = [...source.matchAll(/^export (?:const|function) (\w+)/gm)].map((f) => f[1]);
		const table = read('tests/web/words.spec.ts').split('const NAMES')[0];
		const elsewhere = ['SERVER_OUT', 'noDictionary', 'nobodyAnswered'];
		expect(named.filter((n) => !elsewhere.includes(n) && !table.includes(`words.${n}`))).toEqual(
			[]
		);
	});

	it('says where a highlight is kept', () => {
		const at = Date.UTC(2026, 10, 4, 12);
		const kept = { madeAt: at, bytes: 2_000_000 };
		expect(pageSheetLine(kept, at)).toContain('· A COPY ON THE WORKSTATION ·');
		expect(pageSheetLine(kept, at, 'web')).toContain('· A COPY IN THIS BROWSER ·');
		expect(quoteSheetLine(at, at)).toMatch(/ · KEPT ON THE WORKSTATION$/);
		expect(quoteSheetLine(at, at, 'local')).toMatch(/ · KEPT ON THIS DEVICE$/);
	});

	it('says there is no dictionary where there is none, and nothing new on the self-hosted app', () => {
		expect(words.noDictionary('self', 'JMdict')).toBeNull();
		for (const on of ['web', 'local'] as const) {
			const said = words.noDictionary(on, 'JMdict');
			expect(said?.title).toBe('○ NO DICTIONARY IN THIS EDITION');
			expect(said?.body).toContain('JMdict');
		}
	});

	it('tells a request lost with its tab from the app’s own 503', () => {
		const lost = lostAnswer(new Request('http://x/api/links', { method: 'POST', body: '{}' }));
		const own = new Response('{"message":"unreachable"}', {
			status: 503,
			headers: { 'content-type': 'application/json' }
		});
		expect(lost.status).toBe(503);
		for (const on of ['web', 'local'] as const) {
			expect(words.nobodyAnswered(on, lost)).toBe(true);
			expect(words.nobodyAnswered(on, own)).toBe(false);
			expect(words.nobodyAnswered(on, new Response('', { status: 500 }))).toBe(false);
			expect(words.nobodyAnswered(on, null)).toBe(true);
		}
		// No relay stands before a computer's app: any answer there is an answer.
		expect(words.nobodyAnswered('self', lost)).toBe(false);
		expect(words.nobodyAnswered('self', null)).toBe(true);
	});

	it('that only a computer’s app is out of reach of, word for word', () => {
		expect(words.SERVER_OUT).toEqual({
			all: '○ ALL DEVICES · WAITS HERE FOR THE WORKSTATION',
			default: '○ DEFAULT · WAITS HERE FOR THE WORKSTATION',
			rows: "'S ROWS STILL CHANGE: WHAT THE WORKSTATION KEEPS WAITS ON THIS DEVICE UNTIL IT'S BACK",
			allNeeds: '○ ALL DEVICES · NEEDS THE WORKSTATION',
			defaultNeeds: '○ DEFAULT · NEEDS THE WORKSTATION',
			rowsNeed: "'S ROWS STILL CHANGE, AND REACH THE WORKSTATION WHEN IT'S BACK",
			linking: '○ OFFLINE · LINKING NEEDS THE WORKSTATION',
			lists: '○ OFFLINE · CHANGES NEED THE WORKSTATION',
			listsWait: '○ OFFLINE · STATUS WAITS ON THIS DEVICE · THE REST NEEDS THE WORKSTATION',
			review: 'THE REVIEW NEEDS THE WORKSTATION',
			rest: 'THE REST NEEDS THE WORKSTATION',
			highlight: 'HIGHLIGHT NEEDS THE WORKSTATION',
			look: '○ NEEDS THE WORKSTATION · THE LAST LOOK THIS PAGE HAD',
			meanings: expect.any(Function)
		});
		expect(words.SERVER_OUT.meanings('JMdict')).toBe(
			'The words and readings come from this device. The meanings are in JMdict on the workstation, and show once it is reachable.'
		);
	});
});

// ---- the sweep ----------------------------------------------------------------

const read = (file: string) => readFileSync(file, 'utf8');

/** Where else the word is drawn from, and why a tab and the phone never show it. */
const ELSEWHERE: { file: string; count: number; why: string }[] = [
	{
		file: 'src/lib/waiting.ts',
		count: 3,
		why: 'stalledLine, engineDownLine and enginePartLine take the edition (above)'
	},
	{ file: 'src/lib/library/downloads.ts', count: 1, why: 'offlineNeeds takes the edition (above)' },
	{
		file: 'src/lib/library/player.ts',
		count: 1,
		why: "clipReason says it only where the workstation's ffmpeg cuts (cuts: 'ffmpeg')"
	},
	{
		file: 'src/routes/read/[entry]/clip-marks.svelte.ts',
		count: 1,
		why: 'the self-hosted answer of `away`; a tab and the phone are told noAnswer(on)'
	},
	{
		file: 'src/routes/highlights/SaveClipSheet.svelte',
		count: 5,
		why: 'the highlights page opens it only where ffmpeg can make an MP4 (data.mp4)'
	},
	{
		file: 'src/lib/ocr/place.ts',
		count: 3,
		why: 'the series’ load answers ocr: null where nothing reads pages (runsOcr)'
	}
];
/** The messages that say it: the sign-in page of a computer's app, and RESCAN's self-hosted line. */
const MESSAGES = ['login_unconfigured_body', 'nav_rescan_reads'];

/** A source file without what is written for its next reader. */
const drawn = (source: string) =>
	source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

const sources = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		if (e.isDirectory()) return e.name === 'paraglide' ? [] : sources(path);
		return /\.(svelte|ts|js|html)$/.test(e.name) ? [relative('.', path)] : [];
	});

const times = (text: string) => text.match(new RegExp(NAMES, 'gi'))?.length ?? 0;

describe('everything the app draws', () => {
	it('says "workstation" only in words.ts, or where a tab and the phone never are', () => {
		const found = sources('src')
			.filter((f) => f !== 'src/lib/web/words.ts')
			.map((file) => ({ file, count: times(drawn(read(file))) }))
			.filter((f) => f.count > 0);
		const listed = ELSEWHERE.map(({ file, count }) => ({ file, count }));
		const by = (a: { file: string }, b: { file: string }) => a.file.localeCompare(b.file);
		// A new one: give it a function in src/lib/web/words.ts. One gone: take it off the list.
		expect(found.sort(by)).toEqual(listed.sort(by));
	});

	it('and in words.ts only in a self-hosted answer this file holds', () => {
		const held = [
			...SAYS.map(([, , self]) => self),
			...Object.values(words.SERVER_OUT).map((s) => (typeof s === 'function' ? s('JMdict') : s))
		].join('\n');
		const literals =
			drawn(read('src/lib/web/words.ts')).match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) ?? [];
		const named = literals.filter((s) => NAMES.test(s));
		expect(named.length).toBeGreaterThan(30);
		for (const s of named)
			for (const piece of s.slice(1, -1).split(/\$\{[^}]*\}/)) expect(held, s).toContain(piece);
	});

	it('and in the messages only where the sign-in or the self-hosted RESCAN says it', () => {
		for (const l of ['en', 'pt-BR']) {
			const all = JSON.parse(read(`messages/${l}.json`)) as Record<string, unknown>;
			const said = Object.keys(all).filter((k) => NAMES.test(JSON.stringify(all[k])));
			if (l === 'en') expect(said).toEqual(MESSAGES);
			else expect(MESSAGES).toEqual(expect.arrayContaining(said));
		}
	});

	it('finds the word in any case, and not in a comment or a name', () => {
		expect(times(drawn("const a = 'On the Workstation';"))).toBe(1);
		expect(times(drawn('<p>the workstation</p> <!-- the workstation -->'))).toBe(1);
		expect(
			times(drawn("// the workstation\n/* the workstation */ needsWorkstation(row, 'x')"))
		).toBe(0);
	});

	it('rests on these answers of the edition', () => {
		for (const on of ['web', 'local'] as const) {
			expect(runsFfmpeg(on)).toBe(false);
			expect(runsOcr(on)).toBe(false);
		}
		expect(runsOcr('self')).toBe(true);
	});
});
