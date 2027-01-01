import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	extractLocaleFromHeader,
	getLocale,
	locales,
	overwriteGetLocale
} from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';

// The hook's module reads the server's environment at import (auth, pairing);
// its preloads case needs none of it.
vi.mock('$env/dynamic/private', () => ({ env: process.env }));
import { saves } from '../src/lib/saves.svelte';
import { useOutboxStore, type OutboxItem } from '../src/lib/cache/outbox';
import { queueSave } from '../src/lib/cache/pending-saves';
import { CLIP_REFUSED, CLIP_WHY } from '../src/routes/read/[entry]/clip-marks.svelte';
import { listsRow, seasonTabWord, type ListsInput } from '../src/routes/series/[id]/lists';
import type { SeasonTrack } from '$lib/server/tracking';
import { detailsLine, listsMarks, sentWord } from '../src/routes/series/[id]/details';
import { listedWords, seasonOut } from '../src/routes/series/[id]/show-words';
import type { ShowSeasonLine } from '../src/routes/series/[id]/show-seasons.server';
import {
	continueAction,
	continueCta,
	entryTitle,
	fileMeta,
	seriesMeta,
	volumeMeta,
	type SeriesEntry
} from '$lib/library/series';
import { kindName } from '$lib/i18n/kinds';
import type { Kind } from '$lib/library/types';
import { entriesLine } from '$lib/reader/library-row';
import { ocrLines, type OcrPlace } from '$lib/ocr/place';
import {
	animeConfirm,
	animeContinue,
	episodeCount,
	episodeStatus,
	seasonLabel,
	seasonTag,
	seriesCountLine,
	showDownloadLines,
	showHeadLine,
	watchingAt
} from '$lib/library/anime';
import { filmAction } from '$lib/library/film';
import { ago as trackingAgo, STATUSES, statusWord, type TrackFacts } from '$lib/library/tracking';
import {
	anilistScoreWords,
	coverLines,
	viaLabel,
	type CoverFacts,
	type SeasonRow
} from '$lib/library/catalogue';
import type { LinkState } from '$lib/server/catalogue';
import {
	browserLanguages,
	chosenLocale,
	ENDONYMS,
	LANG_COOKIE,
	LANGUAGES_HEADER,
	languagesFromHeader,
	localeFromCookieHeader,
	localeFromLang,
	localeFromLanguages,
	tabLocale
} from '$lib/i18n/locale';
import {
	bytes,
	countShort,
	dateWords,
	dayWord,
	decimal,
	monthWord,
	num,
	upper
} from '$lib/i18n/format';
import { count as downloadsCount } from '$lib/library/downloads';
import { n as previewN } from '$lib/import/backup-preview';
import { ranobeLines, remoteLine, unitsLabel, type RanobeFacts } from '$lib/library/ranobe';
import type { RanobeSeries } from '$lib/server/ranobe-review';
import { filterRows, filterWords, NO_FILTERS, type Filters } from '$lib/library/filters';
import { collectionView, dayWords, showView, type HeldFilm } from '$lib/library/surroundings';
import { tmdbScoreWords, type TmdbCollection } from '$lib/library/tmdb';
import {
	pageSheetHead,
	pageSheetLine,
	quoteSheetHead,
	quoteSheetLine,
	sizeWord,
	spreadChoices,
	type KeptPage
} from '$lib/library/highlights';
import { engineDownLine, enginePartLine } from '$lib/waiting';
import { backLabel } from '$lib/back';
import { refusedDetail } from '$lib/cache/pending-highlights';
import { Zip, UnzipError } from '$lib/epub/unzip';
import { EpubError, parseContainer } from '$lib/epub/epub';
import {
	directionWord,
	kindVerb,
	nextPartWords,
	partWords,
	workFoot,
	workPartMeta,
	type WorkPart
} from '$lib/library/works';
import {
	bandFor,
	menuRows,
	pictureWords,
	type BookCover,
	type SeriesCover
} from '$lib/library/cover-menu';
import {
	formFacts,
	seasonsAround,
	type RelGraph,
	type RelNode,
	type Walked
} from '$lib/library/seasons-around';
import { countLine, importDoneLine, startView, trailDone } from '../src/lib/library/start';
import {
	deviceLabel,
	deviceName,
	deviceWord,
	movesLine,
	resetMoves,
	scopeLabel,
	sectionFor,
	sections,
	valueLabel,
	type RowDef
} from '$lib/settings/catalog';
import { LANGS, langName, langWord, qualitiesLine } from '$lib/library/streams';
import { langName as ranobeLangName, langWord as ranobeLangWord } from '$lib/library/ranobe';
import { lookSummary, TODAYS_LOOK } from '$lib/library/player';
import { audioLine, overrideLine, subsLine } from '$lib/settings/lines';
import {
	NEEDS,
	firstUseLine,
	needsWord,
	stateLine,
	webviewFailure,
	webviewMark,
	type WebViewStatus
} from '$lib/webview';
import { modeLine } from '../src/routes/settings/mode-line';
import { carryOver, pick, RULES, type Copy } from '$lib/library/dupes';
import { parseBar, parseSearch } from '$lib/library/search';
import { dayLabel, dayName, historyMeta, sinceDay, type HistoryDay } from '$lib/library/history';
import { historyTotal } from '../src/routes/history/total';
import type { Tick, TickSource } from '$lib/library/browse-select';
import {
	FAIL_WORDS,
	lanesLine,
	resultLines,
	runningTitle,
	undoBefore,
	undoneLines,
	type PressAnswer,
	type PressItem
} from '$lib/library/browse-press';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS } from '$lib/library/kinds';
import { KIND_TAB, kindTab } from '../src/routes/downloads/search/source-kinds';
import {
	EPISODES,
	addedDetail,
	chapterStates,
	confirmLines,
	count,
	downloadCounts,
	downloadRow,
	downloadStatus,
	fileQueueMeta,
	previewConfirm,
	previewDownload,
	queueView,
	tries,
	underWay,
	type DownloadState,
	type QueueItem
} from '$lib/library/downloads';
import { workBand } from '../src/routes/search/bar-answers';
import {
	continueSub,
	count as labelCount,
	percent,
	sheetMeta,
	sortName,
	SORTS
} from '$lib/library/labels';
import type { ContinueItem, SeriesCard } from '$lib/library/types';

/**
 * EXTENSIONS' refusals below: vi.mock is hoisted over the whole file whatever
 * block it sits in, so it sits here, where it is seen to.
 */
vi.mock('$lib/server/engine/extensions', async (original) => {
	const mod = await original<typeof import('../src/lib/server/engine/extensions')>();
	return {
		...mod,
		install: async () => {
			throw new Error('its repository did not answer');
		}
	};
});

/** The languages (doc/I18N.md): two files that agree, and who decides. */

type Messages = Record<string, unknown>;
const read = (l: string) =>
	JSON.parse(readFileSync(new URL(`../messages/${l}.json`, import.meta.url), 'utf8')) as Messages;
const files = Object.fromEntries(locales.map((l) => [l, read(l)])) as Record<string, Messages>;
const keys = (d: Messages) => Object.keys(d).filter((k) => k !== '$schema');

/** Every {input} a message names, in its text and its variants. */
function inputs(v: unknown): string[] {
	const found = new Set<string>();
	const walk = (x: unknown) => {
		if (typeof x === 'string') for (const [, n] of x.matchAll(/\{(\w+)\}/g)) found.add(n);
		else if (Array.isArray(x)) x.forEach(walk);
		else if (x && typeof x === 'object') {
			const o = x as { declarations?: string[]; match?: Record<string, unknown> };
			for (const d of o.declarations ?? []) {
				const input = /^input (\w+)$/.exec(d);
				if (input) found.add(input[1]);
			}
			if (o.match) Object.values(o.match).forEach(walk);
		}
	};
	walk(v);
	return [...found].sort();
}

function texts(v: unknown): string[] {
	if (typeof v === 'string') return [v];
	if (Array.isArray(v)) return v.flatMap(texts);
	const o = v as { match?: Record<string, unknown> };
	return o?.match ? Object.values(o.match).flatMap(texts) : [];
}

afterEach(() => overwriteGetLocale(() => 'en'));

describe('the two files', () => {
	it('have the same keys', () => {
		expect(keys(files['pt-BR']).sort()).toEqual(keys(files.en).sort());
	});
	it('give every message words in both', () => {
		for (const l of locales)
			for (const k of keys(files[l]))
				for (const t of texts(files[l][k])) expect(t.trim(), `${l} ${k}`).not.toBe('');
	});
	it('name the same inputs in both', () => {
		for (const k of keys(files.en))
			expect(inputs(files['pt-BR'][k]), k).toEqual(inputs(files.en[k]));
	});
	it('keep keys a function can carry, flat snake_case with an area', () => {
		for (const k of keys(files.en)) expect(k).toMatch(/^[a-z]+(_[a-z0-9]+)+$/);
	});
});

describe('who decides the language', () => {
	it('the cookie is ours alone, and only a language we have', () => {
		expect(localeFromCookieHeader(`a=1; ${LANG_COOKIE}=pt-BR; b=2`)).toBe('pt-BR');
		expect(localeFromCookieHeader(`${LANG_COOKIE}=en`)).toBe('en');
		expect(localeFromCookieHeader(`${LANG_COOKIE}=fr`)).toBeUndefined();
		expect(localeFromCookieHeader('PARAGLIDE_LOCALE=pt-BR')).toBeUndefined();
		expect(localeFromCookieHeader(null)).toBeUndefined();
		expect(chosenLocale('auto')).toBeUndefined();
	});
	it('the client reads <html lang>, English when it says nothing we know', () => {
		expect(localeFromLang('pt-BR')).toBe('pt-BR');
		expect(localeFromLang('')).toBe('en');
		expect(localeFromLang(undefined)).toBe('en');
	});
	it('the web edition: the cookie wins over every language the browser has', () => {
		expect(tabLocale(`${LANG_COOKIE}=en`, ['pt-BR'])).toBe('en');
		expect(tabLocale(`x=1; ${LANG_COOKIE}=pt-BR`, ['en-US', 'en'])).toBe('pt-BR');
	});
	it('the web edition: an unknown cookie is AUTO, and the browser decides', () => {
		expect(tabLocale(`${LANG_COOKIE}=fr`, ['pt-BR'])).toBe('pt-BR');
		expect(tabLocale(`${LANG_COOKIE}=auto`, ['pt-BR'])).toBe('pt-BR');
		expect(tabLocale('', ['pt-BR'])).toBe('pt-BR');
		expect(tabLocale(null, ['pt-BR'])).toBe('pt-BR');
	});
	it('the web edition: the first language of ours, by tag and then by base', () => {
		expect(localeFromLanguages(['pt-BR', 'en'])).toBe('pt-BR');
		expect(localeFromLanguages(['fr-FR', 'pt-br', 'en'])).toBe('pt-BR');
		expect(localeFromLanguages(['en-GB', 'pt-BR'])).toBe('en');
		// Ours is Brazilian Portuguese alone, whose base is no locale of ours:
		// `pt` and `pt-PT` match nothing, as Accept-Language on the server.
		expect(localeFromLanguages(['pt'])).toBeUndefined();
		expect(localeFromLanguages(['pt-PT', 'pt-BR'])).toBe('pt-BR');
		expect(localeFromLanguages(['pt-PT', 'en'])).toBe('en');
		expect(tabLocale(null, ['pt-PT'])).toBe('en');
	});
	it('the web edition: nothing known, or nothing at all, is English', () => {
		expect(tabLocale(null, ['fr-FR', 'de'])).toBe('en');
		expect(tabLocale(null, [])).toBe('en');
		expect(tabLocale(null, undefined)).toBe('en');
		expect(tabLocale(undefined, null)).toBe('en');
	});
	it('the tab’s languages travel to its server as one header, in order', () => {
		expect(languagesFromHeader('pt-BR,en-US, en')).toEqual(['pt-BR', 'en-US', 'en']);
		expect(languagesFromHeader('')).toBeUndefined();
		expect(languagesFromHeader(null)).toBeUndefined();
		expect(tabLocale(null, languagesFromHeader(['fr', 'pt-BR'].join(',')))).toBe('pt-BR');
	});
	it('a date is day first, its month short, with no dot and SEP for September', () => {
		// Local times: the day is the device's, whatever zone the suite runs in.
		const sep = new Date(2026, 8, 3, 20, 0);
		expect(monthWord(sep)).toBe('SEP');
		expect(dateWords(sep)).toBe('3 SEP');
		expect(dateWords(sep, { year: true })).toBe('3 SEP 2026');
		expect(dateWords(sep, { day: false, year: true })).toBe('SEP 2026');
		expect(dateWords(new Date(2026, 11, 25))).toBe('25 DEC');
		overwriteGetLocale(() => 'pt-BR');
		expect(dateWords(sep)).toBe('3 SET');
		expect(dateWords(sep, { year: true })).toBe('3 SET 2026');
		expect(dateWords(new Date(2026, 1, 9))).toBe('9 FEV');
	});
	it('BROWSE’s first languages: the request’s Accept-Language, and in a tab the tab’s list', () => {
		const asked = (headers: Record<string, string>) =>
			new Request('http://tsundoku.test/browse', { headers });
		const both = asked({ 'accept-language': 'en-US,en;q=0.9', [LANGUAGES_HEADER]: 'pt-BR,en-US' });
		expect(browserLanguages(both, false)).toBe('en-US,en;q=0.9');
		expect(browserLanguages(both, true)).toBe('pt-BR,en-US');
		expect(browserLanguages(asked({}), false)).toBeNull();
		// A request that came through no tab: the worker's own languages, as the app language.
		const worker = globalThis.navigator?.languages ?? [];
		expect(browserLanguages(asked({ 'accept-language': 'fr' }), true)).toBe(
			worker.length ? worker.join(',') : null
		);
	});
	it('matches as the self-hosted server reads Accept-Language, list for list', () => {
		// Every ordered pair of these tags, as navigator.languages lists them,
		// against Paraglide's own reading of the same list as a header.
		const bases = ['en', 'EN', 'pt', 'Pt', 'fr', 'es', 'de', 'zh', 'ja'];
		const regions = ['', '-BR', '-br', '-PT', '-GB', '-US', '-Hant', '-419'];
		const tags = bases.flatMap((b) => regions.map((r) => b + r));
		let pairs = 0;
		for (const a of tags)
			for (const b of tags) {
				const header = `${a},${b}`;
				const request = new Request('http://x/', { headers: { 'accept-language': header } });
				expect(localeFromLanguages([a, b]), header).toBe(extractLocaleFromHeader(request));
				pairs++;
			}
		expect(pairs).toBe(72 * 72);
	});
	it('without a request, English: the specs read the base', () => {
		expect(getLocale()).toBe('en');
		expect(m.name_settings()).toBe('SETTINGS');
	});
	it('the picker names each language in itself', () => {
		expect(Object.keys(ENDONYMS).sort()).toEqual([...locales].sort());
		expect(ENDONYMS['pt-BR']).toBe('PORTUGUÊS (BRASIL)');
	});
});

describe('in Portuguese', () => {
	it('numbers and capitals follow the language', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(num(1234)).toBe('1.234');
		expect(upper('série')).toBe('SÉRIE');
		overwriteGetLocale(() => 'en');
		expect(num(1234)).toBe('1,234');
	});
	it('03 done by an import names it in Portuguese, one series and many', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(importDoneLine({ id: 1, app: 'mihon', series: 1 })).toBe(
			'Feito · backup do Mihon · 1 série'
		);
		expect(importDoneLine({ id: 1, app: 'mihon', series: 1234 })).toBe(
			'Feito · backup do Mihon · 1.234 séries'
		);
		expect(m.start_done_link_import()).toBe('REGISTRO DE IMPORTAÇÃO →');
	});
	it('the one forms of THE OTHER n STAY A WORK, n SERIES and the queue’s label are English', () => {
		// HideSheet's count, GroupSheet's INTO list and the library's QUEUE cell.
		expect(m.library_hide_other_stay({ count: 1, n: '1' })).toBe('THE OTHER 1 STAYS A WORK');
		expect(m.library_hide_other_stay({ count: 2, n: '2' })).toBe('THE OTHER 2 STAY A WORK');
		expect(m.library_group_n_series({ count: 1, n: '1' })).toBe('1 SERIES');
		expect(m.library_group_n_series({ count: 2, n: '2' })).toBe('2 SERIES');
		expect(m.library_queue_label({ count: 1, n: '1' })).toBe('Download queue, 1 chapter');
		expect(m.library_queue_label({ count: 2, n: '2' })).toBe('Download queue, 2 chapters');
		// Portuguese had them right, and keeps them.
		overwriteGetLocale(() => 'pt-BR');
		expect(m.library_hide_other_stay({ count: 1, n: '1' })).toBe('A OUTRA 1 FICA COMO OBRA');
		expect(m.library_group_n_series({ count: 1, n: '1' })).toBe('1 SÉRIE');
		expect(m.library_queue_label({ count: 1, n: '1' })).toBe('Fila de downloads, 1 capítulo');
	});
	it('the series screen’s two offers say their words from messages/', () => {
		// English is the copy as it was: a phone screen's locators match it.
		expect(m.offer_might_be_one_series()).toBe('MIGHT BE ONE SERIES');
		expect(m.offer_not_a_series()).toBe('NOT A SERIES');
		expect(m.offer_not_a_series_again()).toBe("NOT A SERIES · WON'T ASK AGAIN");
		expect(m.offer_might_continue({ name: 'KAORI MAMA', part: 3 })).toBe(
			'MIGHT CONTINUE KAORI MAMA · AS PART 3'
		);
		expect(m.offer_not_this()).toBe('NOT THIS');
		expect(m.offer_not_this_again()).toBe("NOT THIS · WON'T ASK AGAIN");
		expect(m.offer_into_part({ name: 'KAORI MAMA', part: 3 })).toBe('INTO KAORI MAMA · AS PART 3');
		// MOVE names the same offer, so the pointer and the place say one word.
		expect(m.offer_move_join({ offer: m.offer_might_be_one_series() })).toBe(
			'TWO SERIES FROM ONE ENTRY · JOIN THEM IN MIGHT BE ONE SERIES'
		);
		// The library's ADDED TO / IS A WORK band, and the offers' own second
		// lines, landed with the count.
		expect(m.offer_added_to({ name: 'ISEKAI' })).toBe('ADDED TO ISEKAI');
		expect(m.offer_work_made({ name: 'ISEKAI' })).toBe('ISEKAI IS A WORK');
		expect(m.offer_why_name()).toBe("ITS TITLE STARTS WITH THE WORK'S NAME");
		expect(m.offer_why_part({ part: 1 })).toBe("ITS TITLE STARTS WITH PART 1'S TITLE");
		expect(m.offer_holds({ n: '2' })).toBe('THE WORK HOLDS 2 SERIES');
		// N BOOKS is a plural: one at 1, and one past it.
		expect(m.offer_suggestion_books({ count: 1, n: '1' })).toBe('1 BOOK');
		expect(m.offer_suggestion_books({ count: 3, n: '3' })).toBe('3 BOOKS');
		overwriteGetLocale(() => 'pt-BR');
		expect(m.offer_might_be_one_series()).toBe('PODE SER UMA SÉRIE');
		expect(m.offer_might_continue({ name: 'KAORI MAMA', part: 3 })).toBe(
			'PODE CONTINUAR KAORI MAMA · COMO PARTE 3'
		);
		expect(m.offer_not_this()).toBe('NÃO É ESTA');
		expect(m.offer_not_this_again()).toBe('NÃO É ESTA · NÃO PERGUNTO DE NOVO');
		expect(m.offer_not_a_series()).toBe('NÃO É UMA SÉRIE');
		expect(m.offer_into_part({ name: 'KAORI MAMA', part: 3 })).toBe(
			'PARA KAORI MAMA · COMO PARTE 3'
		);
		expect(m.offer_move_join({ offer: m.offer_might_be_one_series() })).toBe(
			'DUAS SÉRIES DE UMA ENTRADA · JUNTE-AS EM PODE SER UMA SÉRIE'
		);
		expect(m.offer_added_to({ name: 'ISEKAI' })).toBe('ADICIONADO A ISEKAI');
		expect(m.offer_work_made({ name: 'ISEKAI' })).toBe('ISEKAI É UMA OBRA');
		expect(m.offer_why_name()).toBe('O TÍTULO DELA COMEÇA COM O NOME DA OBRA');
		expect(m.offer_why_part({ part: 1 })).toBe('O TÍTULO DELA COMEÇA COM O TÍTULO DA PARTE 1');
		expect(m.offer_holds({ n: '2' })).toBe('A OBRA TEM 2 SÉRIES');
		expect(m.offer_suggestion_books({ count: 1, n: '1' })).toBe('1 LIVRO');
		expect(m.offer_suggestion_books({ count: 3, n: '3' })).toBe('3 LIVROS');
	});

	it('GET STARTED speaks it, plurals and all', () => {
		overwriteGetLocale(() => 'pt-BR');
		const f = {
			repositories: 1,
			installed: 1234,
			series: 2,
			servers: 0,
			phones: 0,
			records: 1,
			added: 0,
			queued: 0,
			downloaded: 0
		};
		const v = startView(f, ['phone']);
		expect(v.steps.map((s) => s.title)).toEqual([
			'Adicionar um repositório',
			'Instalar uma extensão',
			'Trazer uma biblioteca que você já tem',
			'Ler no celular',
			'Encontrar algo para ler',
			'Adicionar à sua biblioteca',
			'Baixar capítulos'
		]);
		expect(v.steps.map((s) => s.meta)).toEqual([
			'Feito · 1 repositório',
			'Feito · 1.234 instaladas',
			'Feito · 2 séries',
			'Pulado',
			'Feito · 1 série lida online',
			'+ ADICIONAR À BIBLIOTECA guarda · ler online não',
			'A linha DOWNLOAD da série · lê offline'
		]);
		expect(countLine(v)).toBe('4 DE 7 FEITOS · 1 PULADO');
		expect(v.parts.map((p) => p.line)).toEqual(['3 DE 4 FEITOS · 1 PULADO', '1 DE 3 · EM ORDEM']);
		expect(trailDone(v, 'repo')).toEqual({
			a: '✓ 01 FEITO · UM REPOSITÓRIO ADICIONADO',
			b: 'AINDA FALTA · 06 ADICIONAR À SUA BIBLIOTECA'
		});
	});

	it('the web edition’s GET STARTED and its folder speak it, plurals and all', async () => {
		overwriteGetLocale(() => 'pt-BR');
		const { doneLine, folderView, readWhen } = await import('../src/lib/web/folder-view');
		const none = {
			repositories: 0,
			installed: 0,
			series: 0,
			servers: 0,
			phones: 0,
			records: 0,
			added: 0,
			queued: 0,
			downloaded: 0
		};
		const v = startView(none, [], 'web');
		expect(countLine(v)).toBe('0 DE 1');
		expect(v.parts.map((p) => p.name)).toEqual([
			'SEUS ARQUIVOS',
			'TAMBÉM: FONTES NA WEB · OPCIONAL'
		]);
		expect(v.steps[0].title).toBe('Abrir uma pasta');
		expect(startView({ ...none, series: 1 }, [], 'web').steps[0].meta).toBe(
			'FEITO · 1 SÉRIE DA PASTA'
		);
		expect(startView({ ...none, series: 2 }, [], 'web').steps[0].meta).toBe(
			'FEITO · 2 SÉRIES DA PASTA'
		);
		const f = (series: number, notRead: number) =>
			folderView({
				record: {
					name: 'Quadrinhos',
					way: 'kept',
					addedAt: 0,
					readAt: 0,
					series,
					files: 1,
					bytes: 1,
					notRead: Array.from({ length: notRead }, (_, i) => ({
						path: `${i}.cbr`,
						why: 'cbr' as const
					}))
				},
				state: { name: 'Quadrinhos', readable: true, why: null },
				copy: null,
				inFolder: false
			});
		expect(doneLine(f(1, 1))).toBe('✓ 1 SÉRIE · 1 ARQUIVO NÃO LIDO');
		expect(doneLine(f(1234, 3))).toBe('✓ 1.234 SÉRIES · 3 ARQUIVOS NÃO LIDOS');
		expect(readWhen(0, 2 * 3_600_000)).toBe('LIDA HÁ 2 HORAS');
		expect(readWhen(0, 3_600_000)).toBe('LIDA HÁ 1 HORA');
	});
});

describe('SETTINGS’ catalog in Portuguese', () => {
	const all = (lang: 'en' | 'pt-BR') => {
		overwriteGetLocale(() => lang);
		return sections();
	};
	const row = (lang: 'en' | 'pt-BR', id: string) =>
		all(lang)
			.flatMap((s) => s.rows)
			.find((r) => r.id === id)!;
	const optLabels = (r: RowDef) =>
		r.control.type === 'seg' ? r.control.groups.flatMap((g) => g.opts.map((o) => o.label)) : [];

	it('builds its words per call: the same catalog, in the language asked for', () => {
		const en = all('en');
		const pt = all('pt-BR');
		// Nothing that is not a word moves between languages.
		const shape = (ss: typeof en) =>
			JSON.stringify(
				ss.map((s) => [
					s.id,
					s.n,
					s.words,
					s.aliases,
					s.rows.map((r) => [r.id, r.where, r.control.type, r.overrides])
				])
			);
		expect(shape(pt)).toBe(shape(en));
		expect(en.map((s) => s.title)).toEqual([
			'READING · MANGA AND MANHWA',
			'READING · NOVELS',
			'WATCHING',
			'DOWNLOADING',
			'LIBRARY',
			'CATALOGUES',
			'BROWSE',
			'DEVICES',
			'THIS PHONE'
		]);
		expect(pt.map((s) => s.title)).toEqual([
			'LEITURA · MANGÁ E MANHWA',
			'LEITURA · NOVELS',
			'ASSISTIR',
			'DOWNLOADS',
			'BIBLIOTECA',
			'CATÁLOGOS',
			'EXPLORAR',
			'DISPOSITIVOS',
			'ESTE CELULAR'
		]);
		expect(row('en', 'mode').meta).toBe(
			'WHERE A SERIES OF THE KIND STARTS · REMEMBER IN THE READER MAKES A SERIES DIFFER'
		);
		expect(row('pt-BR', 'mode').meta).toBe(
			'COMO UMA SÉRIE DO TIPO COMEÇA · LEMBRAR NO LEITOR FAZ A SÉRIE DIFERIR'
		);
		const mode = row('pt-BR', 'mode').control as { groups: { k?: string }[] };
		expect(mode.groups.map((g) => g.k)).toEqual(['MANGÁ', 'MANHWA', 'DOUJIN']);
		expect(optLabels(row('en', 'fit'))).toEqual(['WIDTH', 'HEIGHT', 'SCREEN']);
		expect(optLabels(row('pt-BR', 'fit'))).toEqual(['LARGURA', 'ALTURA', 'TELA']);
		expect(optLabels(row('pt-BR', 'spreads'))).toEqual(['DESLIGADO', 'LIGADO']);
	});

	it('leaves no English word on a row, but names, codes and sizes', () => {
		// A row's label, meta, RESET, group names and options: each is a message,
		// so in Portuguese it differs from its English, unless it is one of these.
		const same = new Set([
			// names: a service, a typeface, a code, a quality, a percentage
			'TMDB',
			'ANILIST',
			'MAL',
			'RANOBE',
			'KUMIKO',
			'PLEX SERIF',
			'PLEX SANS',
			'OPENDYSLEXIC',
			'JA',
			'EN',
			'ES',
			'ZH',
			'KO',
			'1080P',
			'720P',
			'360P',
			'10%',
			'20%',
			'30%',
			// the same word in both languages
			'ZOOM',
			'CURSOR',
			'LAYOUT',
			'FURIGANA',
			'VOLUME',
			'MANHWA',
			'DOUJIN',
			'NORMAL',
			'AUTO',
			'VERT.',
			'PLAYER',
			'ENGLISH',
			'PORTUGUÊS (BRASIL)'
		]);
		const words = (lang: 'en' | 'pt-BR') =>
			all(lang).flatMap((s) =>
				s.rows.flatMap((r) => [
					r.label,
					r.short,
					r.meta,
					r.reset,
					...(r.control.type === 'seg'
						? r.control.groups.flatMap((g) => [g.k, ...g.opts.flatMap((o) => [o.label, o.short])])
						: []),
					...(r.control.type === 'zoom' ? r.control.cells.map((c) => c.h) : [])
				])
			);
		const en = words('en');
		const pt = words('pt-BR');
		expect(pt.length).toBe(en.length);
		const left = en.filter((w, i) => w !== undefined && w === pt[i] && !same.has(w));
		expect(left).toEqual([]);
	});

	it('a Portuguese label with a word of nine letters or more carries a short one that fits', () => {
		const fits = (label: string) => label.split(/\s+/).every((w) => [...w].length <= 8);
		for (const s of all('pt-BR'))
			for (const r of s.rows)
				if (!fits(r.label)) {
					expect(r.short, `${r.label} has no short label`).toBeDefined();
					expect(fits(r.short!), `${r.short} is still too long`).toBe(true);
				}
	});

	it('names a device, its kind and where a row applies', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(deviceName('phone', true)).toBe('ESTE CELULAR');
		expect(deviceName('tv', true)).toBe('ESTA TV');
		expect(deviceName('desktop', false)).toBe('O DESKTOP');
		expect(deviceName('tv', false)).toBe('A TV');
		expect(deviceWord('phone', 'Android phone · app 2026.11.05')).toBe('CELULAR · APP');
		expect(deviceWord('desktop', 'Linux desktop · Firefox')).toBe('DESKTOP');
		const rows = Object.fromEntries(sections().flatMap((s) => s.rows.map((r) => [r.id, r])));
		expect(scopeLabel(rows['episodes-at'], 'ESTE TABLET')).toBe('TODOS OS DISPOSITIVOS');
		expect(scopeLabel(rows['speed'], 'ESTE TABLET')).toBe('CADA EPISÓDIO');
		expect(scopeLabel(rows['zoom'], 'O DESKTOP')).toBe('O DESKTOP · POR TELA');
		// The stored label stays the server's English: it is data, read back by isAppLabel.
		expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) TsundokuApp/2026.11.05', 'phone')).toBe(
			'Android phone · app 2026.11.05'
		);
		overwriteGetLocale(() => 'en');
		expect(deviceName('tv', true)).toBe('THIS TV');
		expect(deviceWord('phone', 'Android phone · app 2026.11.05')).toBe('PHONE · APP');
	});

	it('says a value and a RESET in the language', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(valueLabel('anime.audio', '')).toBe('SEGUIR O PLAYER');
		expect(valueLabel('text.size', undefined)).toBe('O DO DISPOSITIVO');
		expect(valueLabel('dl.audio', '')).toBe('TODOS');
		const images = sections().find((s) => s.id === 'images')!;
		expect(movesLine(resetMoves(images.rows, { 'reader.crop': true, 'mode.manhwa': 'rtl' }))).toBe(
			'MODO MANHWA D→E → VERT. · CORTAR BORDAS LIGADO → DESLIGADO'
		);
	});

	it('/settings takes Portuguese words beside the English, and no English start is taken', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(sectionFor('leitura')).toBe('images');
		expect(sectionFor('dispositivos')).toBe('devices');
		expect(sectionFor('explorar')).toBe('browse');
		expect(sectionFor('legendas')).toBe('watching');
		expect(sectionFor('dispo')).toBe('devices');
		// Starts an English word answered before an alias began with them.
		expect(sectionFor('l')).toBe('library');
		expect(sectionFor('li')).toBe('library');
		expect(sectionFor('ba')).toBe('library');
		overwriteGetLocale(() => 'en');
		expect(sectionFor('leitura')).toBe('images');
		expect(sectionFor('watching')).toBe('watching');
	});
});

{
	const pt = () => overwriteGetLocale(() => 'pt-BR');
	const en = () => overwriteGetLocale(() => 'en');

	/** Every language the track table knows, in Portuguese. */
	const PT: Record<string, string> = {
		af: 'Africâner',
		am: 'Amárico',
		ar: 'Árabe',
		az: 'Azerbaijano',
		be: 'Bielorrusso',
		bg: 'Búlgaro',
		bn: 'Bengali',
		bs: 'Bósnio',
		ca: 'Catalão',
		cs: 'Tcheco',
		cy: 'Galês',
		da: 'Dinamarquês',
		de: 'Alemão',
		el: 'Grego',
		en: 'Inglês',
		es: 'Espanhol',
		et: 'Estoniano',
		eu: 'Basco',
		fa: 'Persa',
		fi: 'Finlandês',
		fil: 'Filipino',
		fr: 'Francês',
		ga: 'Irlandês',
		gl: 'Galego',
		gu: 'Guzerate',
		he: 'Hebraico',
		hi: 'Híndi',
		hr: 'Croata',
		hu: 'Húngaro',
		hy: 'Armênio',
		id: 'Indonésio',
		is: 'Islandês',
		it: 'Italiano',
		ja: 'Japonês',
		ka: 'Georgiano',
		kk: 'Cazaque',
		km: 'Khmer',
		kn: 'Canarês',
		ko: 'Coreano',
		lo: 'Laosiano',
		lt: 'Lituano',
		lv: 'Letão',
		mk: 'Macedônio',
		ml: 'Malaiala',
		mn: 'Mongol',
		mr: 'Marati',
		ms: 'Malaio',
		my: 'Birmanês',
		nb: 'Norueguês bokmål',
		ne: 'Nepalês',
		nl: 'Holandês',
		nn: 'Norueguês nynorsk',
		no: 'Norueguês',
		pa: 'Panjabi',
		pl: 'Polonês',
		pt: 'Português',
		ro: 'Romeno',
		ru: 'Russo',
		si: 'Cingalês',
		sk: 'Eslovaco',
		sl: 'Esloveno',
		sq: 'Albanês',
		sr: 'Sérvio',
		sv: 'Sueco',
		sw: 'Suaíli',
		ta: 'Tâmil',
		te: 'Télugo',
		th: 'Tailandês',
		tr: 'Turco',
		uk: 'Ucraniano',
		und: 'Desconhecido',
		ur: 'Urdu',
		uz: 'Uzbeque',
		vi: 'Vietnamita',
		yue: 'Cantonês',
		zh: 'Chinês',
		zu: 'Zulu'
	};

	const NOW = new Date('2026-10-14T15:00:00').getTime();
	const H = 3600_000;

	const status = (over: Partial<WebViewStatus> = {}): WebViewStatus => ({
		state: 'idle',
		phase: null,
		percent: null,
		error: null,
		openPages: 0,
		waitingPages: 0,
		dir: null,
		...over
	});

	describe('settings-parts in Portuguese', () => {
		it('draws every language the track table knows; langName stays the table’s English', () => {
			for (const [code, name] of LANGS) {
				pt();
				expect(langWord(code), code).toBe(PT[code]);
				expect(langName(code), code).toBe(name);
				en();
				expect(langWord(code), code).toBe(name);
				expect(langName(code), code).toBe(name);
			}
			expect(Object.keys(PT).sort()).toEqual(LANGS.map(([c]) => c).sort());
		});

		it('names a variant, a blank label and an unknown one', () => {
			const cases: [string, string, string][] = [
				['pt-BR', 'Português (Brasil)', 'Portuguese (Brazil)'],
				['Latin American Spanish', 'Espanhol (América Latina)', 'Spanish (Latin America)'],
				['Chinese (Traditional)', 'Chinês (Tradicional)', 'Chinese (Traditional)'],
				['zh-Hans', 'Chinês (Simplificado)', 'Chinese (Simplified)'],
				['fr-CA', 'Francês (Canadá)', 'French (Canada)'],
				['Norwegian (nob)', 'Norueguês bokmål', 'Norwegian Bokmål'],
				['  ', 'Desconhecido', 'Unknown'],
				['Klingon', 'Klingon', 'Klingon']
			];
			for (const [label, p, e] of cases) {
				pt();
				expect(langWord(label)).toBe(p);
				expect(langName(label)).toBe(e);
				en();
				expect(langWord(label)).toBe(e);
				expect(langName(label)).toBe(e);
			}
		});

		it('names Ranobe’s languages, and any other by its code', () => {
			const cases: [string, string, string][] = [
				['en', 'INGLÊS', 'ENGLISH'],
				['ja', 'JAPONÊS', 'JAPANESE'],
				['pt', 'PORTUGUÊS', 'PORTUGUESE'],
				['pt-BR', 'PORTUGUÊS', 'PORTUGUESE'],
				['en-US', 'INGLÊS', 'ENGLISH'],
				['ko', 'KO', 'KO'],
				['zh-hant', 'ZH-HANT', 'ZH-HANT']
			];
			for (const [lang, p, e] of cases) {
				pt();
				expect(ranobeLangWord(lang)).toBe(p);
				expect(ranobeLangName(lang)).toBe(e);
				en();
				expect(ranobeLangWord(lang)).toBe(e);
				expect(ranobeLangName(lang)).toBe(e);
			}
		});

		it('says AUDIO’s line', () => {
			pt();
			expect(audioLine('JA', null, NOW)).toBe(
				'TODO ANIME COMEÇA EM JAPONÊS, A NÃO SER QUE UMA SÉRIE SEJA DIFERENTE'
			);
			expect(audioLine('PT-BR', null, NOW)).toBe(
				'TODO ANIME COMEÇA EM PORTUGUÊS (BRASIL), A NÃO SER QUE UMA SÉRIE SEJA DIFERENTE'
			);
			expect(audioLine(undefined, null, NOW)).toBe(
				'NADA DEFINIDO · O ORIGINAL DA FONTE TOCA PRIMEIRO'
			);
			expect(
				audioLine(undefined, { v: 'JA', title: "Hollin's Ferry", at: NOW - 20 * H }, NOW)
			).toBe(
				"NADA DEFINIDO · VALE A ÚLTIMA ESCOLHA DO PLAYER: JA, EM HOLLIN'S FERRY ONTEM · ANTES DE QUALQUER ESCOLHA, O ORIGINAL DA FONTE"
			);
			expect(audioLine(undefined, { v: 'JA', title: null, at: NOW - 2 * H }, NOW)).toBe(
				'NADA DEFINIDO · VALE A ÚLTIMA ESCOLHA DO PLAYER: JA HÁ 2 H · ANTES DE QUALQUER ESCOLHA, O ORIGINAL DA FONTE'
			);
			en();
			expect(audioLine('JA', null, NOW)).toBe(
				'EVERY ANIME STARTS IN JAPANESE, UNLESS A SERIES DIFFERS'
			);
			expect(audioLine(undefined, null, NOW)).toBe("NONE SET · THE SOURCE'S ORIGINAL PLAYS FIRST");
			expect(
				audioLine(undefined, { v: 'JA', title: "Hollin's Ferry", at: NOW - 20 * H }, NOW)
			).toBe(
				"NONE SET · THE PLAYER'S LAST CHOICE STANDS IN: JA, ON HOLLIN'S FERRY YESTERDAY · BEFORE ANY CHOICE, THE SOURCE'S ORIGINAL"
			);
			expect(audioLine(undefined, { v: 'JA', title: null, at: NOW - 2 * H }, NOW)).toBe(
				"NONE SET · THE PLAYER'S LAST CHOICE STANDS IN: JA 2 H AGO · BEFORE ANY CHOICE, THE SOURCE'S ORIGINAL"
			);
		});

		it('says SUBTITLES’ line', () => {
			const last = { subs: { v: 'EN', title: null, at: 0 } };
			const off = { subs: { v: null, title: null, at: 0 } };
			pt();
			const qual = (l: string) => `SÓ A FAIXA · ${l} · O ESTILO É A PRÓXIMA LINHA`;
			expect(subsLine({ subs: 'EN' }, last)).toBe(
				qual('INGLÊS, A NÃO SER QUE UMA SÉRIE SEJA DIFERENTE')
			);
			expect(subsLine({ subs: null }, last)).toBe(
				qual('SEM LEGENDAS, A NÃO SER QUE UMA SÉRIE SEJA DIFERENTE')
			);
			expect(subsLine({}, last)).toBe(qual('NADA DEFINIDO · VALE A ÚLTIMA ESCOLHA DO PLAYER: EN'));
			expect(subsLine({}, off)).toBe(
				qual('NADA DEFINIDO · VALE A ÚLTIMA ESCOLHA DO PLAYER: DESLIGADO')
			);
			expect(subsLine({}, { subs: null })).toBe(
				qual('NADA DEFINIDO · O IDIOMA DO DISPOSITIVO, ONDE A FONTE O TIVER')
			);
			en();
			const which = (l: string) => `WHICH TRACK, ONLY · ${l} · HOW IT LOOKS IS THE NEXT ROW`;
			expect(subsLine({ subs: 'ZH-HANT' }, last)).toBe(
				which('CHINESE (TRADITIONAL), UNLESS A SERIES DIFFERS')
			);
			expect(subsLine({ subs: null }, last)).toBe(which('NO SUBTITLES, UNLESS A SERIES DIFFERS'));
			expect(subsLine({}, off)).toBe(which("NONE SET · THE PLAYER'S LAST CHOICE STANDS IN: OFF"));
			expect(subsLine({}, { subs: null })).toBe(
				which("NONE SET · THE DEVICE'S LANGUAGE, WHERE THE SOURCE HAS IT")
			);
		});

		it('says an override’s line', () => {
			const at = new Date('2026-10-12T10:00:00').getTime();
			pt();
			expect(overrideLine('audio', 'EN', at, NOW)).toBe('ÁUDIO EN · ESCOLHIDO NO PLAYER, 12 OUT');
			expect(overrideLine('subs', null, at, NOW)).toBe(
				'LEGENDAS DESLIGADAS · ESCOLHIDO NO PLAYER, 12 OUT'
			);
			expect(overrideLine('subs', 'JA', NOW - 2 * H, NOW)).toBe(
				'LEGENDAS JA · ESCOLHIDO NO PLAYER, HÁ 2 H'
			);
			en();
			expect(overrideLine('audio', 'EN', at, NOW)).toBe('EN AUDIO · CHOSEN IN THE PLAYER, 12 OCT');
			expect(overrideLine('subs', null, at, NOW)).toBe(
				'SUBTITLES OFF · CHOSEN IN THE PLAYER, 12 OCT'
			);
			expect(overrideLine('subs', 'JA', NOW - 2 * H, NOW)).toBe(
				'JA SUBTITLES · CHOSEN IN THE PLAYER, 2 H AGO'
			);
		});

		it('says MODE’s and LAYOUT’s list line', () => {
			pt();
			expect(modeLine({ kind: 'manga', direction: 'ltr', rtl: false })).toBe(
				'E→D · MANGÁ · ESCOLHIDO NO LEITOR'
			);
			expect(modeLine({ kind: 'novel', direction: 'paged', rtl: true })).toBe(
				'PAGINADO · D→E · NOVEL · ESCOLHIDO NO LEITOR'
			);
			expect(modeLine({ kind: 'manga', direction: 'vertical', rtl: false })).toBe(
				'VERTICAL · MANGÁ · ESCOLHIDO NO LEITOR'
			);
			expect(modeLine({ kind: 'novel', direction: 'scroll', rtl: false })).toBe(
				'ROLAGEM · NOVEL · ESCOLHIDO NO LEITOR'
			);
			expect(modeLine({ kind: 'webtoon', direction: 'sideways', rtl: false })).toBe(
				'SIDEWAYS · WEBTOON · ESCOLHIDO NO LEITOR'
			);
			en();
			expect(modeLine({ kind: 'novel', direction: 'paged', rtl: true })).toBe(
				'PAGED · R→L · NOVEL · CHOSEN IN THE READER'
			);
			expect(modeLine({ kind: 'manga', direction: 'vertical', rtl: false })).toBe(
				'VERTICAL · MANGA · CHOSEN IN THE READER'
			);
			expect(modeLine({ kind: 'webtoon', direction: 'toString', rtl: false })).toBe(
				'TOSTRING · WEBTOON · CHOSEN IN THE READER'
			);
		});

		it('says the subtitle look in a line', () => {
			pt();
			expect(lookSummary(TODAYS_LOOK)).toBe('100% · BRANCO · FUNDO 60%');
			expect(
				lookSummary({ size: 125, color: 'cyan', bg: 100, outline: 'thin', pos: 'raised' })
			).toBe('125% · CIANO · FUNDO SÓLIDO · FINO · ELEVADA');
			expect(
				lookSummary({ size: 70, color: 'soft', bg: 'none', outline: 'thick', pos: 'top' })
			).toBe('70% · SUAVE · SEM FUNDO · GROSSO · TOPO');
			expect(
				lookSummary({ size: 80, color: 'yellow', bg: 80, outline: 'shadow', pos: 'bottom' })
			).toBe('80% · AMARELO · FUNDO 80% · SOMBRA');
			en();
			expect(lookSummary(TODAYS_LOOK)).toBe('100% · WHITE · BOX 60%');
			expect(
				lookSummary({ size: 80, color: 'yellow', bg: 80, outline: 'shadow', pos: 'bottom' })
			).toBe('80% · YELLOW · BOX 80% · SHADOW');
		});

		it('says NEEDS A WEBVIEW where drawn, and keeps NEEDS and the mark it stands for in English', () => {
			pt();
			expect(needsWord()).toBe('PRECISA DE UM WEBVIEW');
			expect(NEEDS).toBe('NEEDS A WEBVIEW');
			expect(webviewMark('on')).toBe(NEEDS);
			expect(webviewMark('unknown')).toBe(NEEDS);
			expect(webviewMark('off')).toBe('PRECISA DE UM WEBVIEW, QUE ESTA INSTALAÇÃO DESLIGOU');
			expect(webviewMark('unsupported')).toBe('PRECISA DE UM WEBVIEW, QUE ESTE MOTOR NÃO RODA');
			en();
			expect(needsWord()).toBe(NEEDS);
		});

		it('says the WebView’s state line and its phases', () => {
			pt();
			expect(stateLine(null, 'unsupported')).toBe(
				'ESTE MOTOR NÃO RODA UM · UM TSUNDOKU MAIS NOVO TRAZ UM'
			);
			expect(stateLine(null, 'on')).toBe('O MOTOR NÃO ESTÁ RESPONDENDO');
			expect(stateLine(null, 'off')).toBe('DESLIGADO');
			expect(stateLine(status({ state: 'off' }), 'off')).toBe('DESLIGADO');
			expect(stateLine(status({ state: 'idle' }), 'on')).toBe('AINDA NÃO FOI PRECISO');
			expect(
				stateLine(status({ state: 'starting', phase: 'downloading', percent: 40 }), 'on')
			).toBe('BAIXANDO 40 %');
			const phases: [string | null, string][] = [
				['locating', 'PROCURANDO'],
				['downloading', 'BAIXANDO'],
				['extracting', 'DESCOMPACTANDO'],
				['installing', 'INSTALANDO'],
				['initializing', 'INICIANDO'],
				[null, 'INICIANDO']
			];
			for (const [phase, word] of phases)
				expect(stateLine(status({ state: 'starting', phase }), 'on')).toBe(word);
			expect(stateLine(status({ state: 'ready', openPages: 1 }), 'on')).toBe(
				'PRONTO · 1 PÁGINA ABERTA'
			);
			expect(stateLine(status({ state: 'ready', openPages: 2, waitingPages: 3 }), 'on')).toBe(
				'PRONTO · 2 PÁGINAS ABERTAS · 3 EM ESPERA'
			);
			expect(stateLine(status({ state: 'failed', error: 'no display' }), 'on')).toBe(
				'FALHOU: no display'
			);
			expect(stateLine(status({ state: 'failed' }), 'on')).toBe('FALHOU: o motor não deu motivo');
			en();
			expect(stateLine(status({ state: 'starting', phase: 'locating' }), 'on')).toBe(
				'LOOKING FOR IT'
			);
			expect(stateLine(status({ state: 'starting', phase: 'installing' }), 'on')).toBe(
				'INSTALLING'
			);
			expect(stateLine(status({ state: 'starting', phase: 'downloading' }), 'on')).toBe(
				'DOWNLOADING'
			);
			expect(stateLine(status({ state: 'ready', openPages: 0 }), 'on')).toBe(
				'READY · 0 PAGES OPEN'
			);
			expect(stateLine(status({ state: 'failed' }), 'on')).toBe(
				'FAILED: the engine gave no reason'
			);
		});

		it('says the first-use line and a failure’s', () => {
			pt();
			const lead = 'OBTENDO O NAVEGADOR DE QUE ESTA FONTE PRECISA';
			expect(firstUseLine(status({ state: 'starting', phase: 'downloading', percent: 40 }))).toBe(
				`${lead} · 40 % DE CERCA DE 180 MB`
			);
			expect(firstUseLine(status({ state: 'starting', phase: 'locating' }))).toBe(
				`${lead} · CERCA DE 180 MB`
			);
			expect(firstUseLine(status({ state: 'starting', phase: 'installing' }))).toBe(
				`${lead} · INSTALANDO`
			);
			expect(firstUseLine(status({ state: 'failed' }))).toBe(
				'O navegador de que esta fonte precisa falhou.'
			);
			// A failure's line is thrown and may be kept: English in every language.
			expect(webviewFailure(status({ state: 'off' }))).toEqual({
				line: 'NEEDS A WEBVIEW, WHICH THIS INSTALL HAS TURNED OFF',
				state: 'off'
			});
			expect(webviewFailure(status({ state: 'starting', phase: 'installing' }))).toEqual({
				line: 'GETTING THE BROWSER THIS SOURCE NEEDS · INSTALLING',
				state: 'starting'
			});
			expect(
				webviewFailure(status({ state: 'starting', phase: 'downloading', percent: 5 }))
			).toEqual({
				line: 'GETTING THE BROWSER THIS SOURCE NEEDS · 5 % OF ABOUT 180 MB',
				state: 'starting'
			});
			expect(webviewFailure(status({ state: 'failed' }))).toEqual({
				line: 'The browser this source needs failed.',
				state: 'failed'
			});
			en();
			expect(firstUseLine(status({ state: 'starting', phase: 'installing' }))).toBe(
				'GETTING THE BROWSER THIS SOURCE NEEDS · INSTALLING'
			);
			expect(firstUseLine(status({ state: 'failed' }))).toBe(
				'The browser this source needs failed.'
			);
		});
	});
}

{
	/** Both languages' answers to one call: Portuguese first, then the English, unchanged. */
	function both<T>(f: () => T): { pt: T; en: T } {
		overwriteGetLocale(() => 'pt-BR');
		const pt = f();
		overwriteGetLocale(() => 'en');
		return { pt, en: f() };
	}
	const copy = (o: Partial<Copy>): Copy => ({
		entryId: 1,
		seriesId: 1,
		title: 'Summer Rain, Afterwards',
		site: 'nhentai',
		language: 'english',
		pages: 24,
		width: 1280,
		height: 1810,
		addedAt: Date.UTC(2023, 5, 11),
		rating: 0,
		favourite: false,
		read: null,
		shelves: [],
		series: null,
		work: null,
		hidden: false,
		...o
	});

	describe('dupes in Portuguese', () => {
		const same = (n: number) => Array.from({ length: n }, (_, i) => ({ a: i + 1, b: i + 1 }));
		const credits = [{ a: null, b: 1 }, ...same(24).map((r) => ({ a: r.a, b: r.b + 1 }))];
		const reason = (p: ReturnType<typeof pick>) => [p.ruleName, p.why];

		it('the rules are named in order, in the language read', () => {
			expect(RULES).toHaveLength(5);
			expect(both(() => RULES.map((r) => r()))).toEqual({
				pt: [
					'COMPLETA ANTES DA PARCIAL',
					'MAIS NÍTIDA',
					'MAIS PÁGINAS',
					'O QUE VOCÊ ESCOLHEU',
					'MAIS ANTIGA'
				],
				en: ['COMPLETE OVER PARTIAL', 'SHARPER', 'MORE PAGES', 'WHAT YOU CHOSE', 'OLDER']
			});
		});

		it('each rule says why', () => {
			const far = [...same(30), ...Array.from({ length: 66 }, (_, i) => ({ a: null, b: 31 + i }))];
			expect(both(() => reason(pick(copy({ pages: 30 }), copy({ pages: 96 }), far)))).toEqual({
				pt: ['COMPLETA ANTES DA PARCIAL', 'MAIS PÁGINAS · FALTA P 31–96 EM A'],
				en: ['COMPLETE OVER PARTIAL', 'MORE PAGES · A IS MISSING P 31–96']
			});
			expect(
				both(() => reason(pick(copy({ width: 1600, height: 2263 }), copy({ pages: 25 }), credits)))
			).toEqual({
				pt: ['MAIS NÍTIDA', 'MAIS NÍTIDA · A TEM 1600 × 2263, B TEM 1280 × 1810'],
				en: ['SHARPER', 'SHARPER · A IS 1600 × 2263, B IS 1280 × 1810']
			});
			const few = [...same(11), { a: 12, b: null }, { a: 13, b: null }, { a: null, b: 12 }];
			expect(both(() => reason(pick(copy({}), copy({ pages: 23 }), few)))).toEqual({
				pt: ['MAIS PÁGINAS', 'MAIS PÁGINAS · FALTA P 12–13 EM B'],
				en: ['MORE PAGES', 'MORE PAGES · B IS MISSING P 12–13']
			});
			expect(both(() => reason(pick(copy({}), copy({ rating: 3 }), same(24))))).toEqual({
				pt: ['O QUE VOCÊ ESCOLHEU', 'VOCÊ LEU, DEU NOTA OU PÔS B NUMA ESTANTE'],
				en: ['WHAT YOU CHOSE', 'YOU READ, RATED OR SHELVED B']
			});
			expect(
				both(() =>
					reason(
						pick(
							copy({ addedAt: new Date(2024, 1, 3, 12).getTime() }),
							copy({ addedAt: new Date(2023, 5, 11, 12).getTime() }),
							same(24)
						)
					)
				)
			).toEqual({
				pt: ['MAIS ANTIGA', 'BAIXADA PRIMEIRO · 2023-06-11'],
				en: ['OLDER', 'DOWNLOADED FIRST · 2023-06-11']
			});
		});

		it('what the kept copy takes over', () => {
			const lose = copy({
				rating: 3,
				favourite: true,
				read: 'read',
				shelves: ['Weekend'],
				series: { id: 9, title: 'Night Shift', position: 1 }
			});
			expect(both(() => carryOver(copy({}), lose))).toEqual({
				pt: ['NOTA 3', 'FAV', 'LIDO', 'ESTANTE WEEKEND', 'LUGAR EM NIGHT SHIFT'],
				en: ['RATING 3', 'FAV', 'READ', 'SHELF WEEKEND', 'PLACE IN NIGHT SHIFT']
			});
			expect(both(() => carryOver(copy({ read: 4 }), copy({ read: 18 })))).toEqual({
				pt: ['LIDO ATÉ P 18'],
				en: ['READ TO P 18']
			});
		});
	});
}

{
	/** Both languages' answers to one call: Portuguese first, then the English, unchanged. */
	function both<T>(f: () => T): { pt: T; en: T } {
		overwriteGetLocale(() => 'pt-BR');
		const pt = f();
		overwriteGetLocale(() => 'en');
		return { pt, en: f() };
	}
	describe('search commands in Portuguese', () => {
		const page = (q: string) => {
			const p = parseSearch(q);
			return p.type === 'page' ? { label: p.label, href: p.href } : p;
		};

		it('/ajuda, /configuracoes, /configurações and /destaques work in both languages', () => {
			for (const locale of ['en', 'pt-BR'] as const) {
				overwriteGetLocale(() => locale);
				expect(page('/ajuda')).toMatchObject({ href: '/help' });
				expect(page('/configuracoes')).toMatchObject({ href: '/settings' });
				expect(page('/configurações')).toMatchObject({ href: '/settings' });
				expect(page('/CONFIGURAÇÕES')).toMatchObject({ href: '/settings' });
				expect(page('/destaques')).toMatchObject({ href: '/highlights' });
				expect(page('/configurações leitura')).toMatchObject({
					href: '/settings?section=leitura'
				});
				expect(page('/destaques lampião')).toMatchObject({
					href: `/highlights?q=${encodeURIComponent('lampião')}`
				});
				expect(parseBar('/ajuda').type).toBe('page');
			}
		});

		it('the English commands still work in Portuguese, and the labels follow the language', () => {
			expect(both(() => page('/settings'))).toEqual({
				pt: { label: 'CONFIGURAÇÕES', href: '/settings' },
				en: { label: 'SETTINGS', href: '/settings' }
			});
			expect(both(() => page('/settings watching'))).toEqual({
				pt: { label: 'CONFIGURAÇÕES · WATCHING', href: '/settings?section=watching' },
				en: { label: 'SETTINGS · WATCHING', href: '/settings?section=watching' }
			});
			expect(both(() => page('/help'))).toEqual({
				pt: { label: 'AJUDA', href: '/help' },
				en: { label: 'HELP', href: '/help' }
			});
			expect(both(() => page('/highlights lamp'))).toEqual({
				pt: { label: 'DESTAQUES · LAMP', href: '/highlights?q=lamp' },
				en: { label: 'HIGHLIGHTS · LAMP', href: '/highlights?q=lamp' }
			});
			expect(both(() => page('/ajuda'))).toEqual({
				pt: { label: 'AJUDA', href: '/help' },
				en: { label: 'HELP', href: '/help' }
			});
			overwriteGetLocale(() => 'pt-BR');
			for (const [q, command] of [
				['/reveal', 'reveal'],
				['/hide', 'hide'],
				['/lock', 'lock'],
				['/words', 'words']
			] as const)
				expect(parseSearch(q)).toEqual({ type: 'command', command });
		});

		it('a topic is named by its title in the language read', () => {
			const label = both(() => (parseSearch('/help phone') as { label: string }).label);
			expect(label.en).toMatch(/^HELP · /);
			expect(label.pt).toMatch(/^AJUDA · /);
			expect(label.pt).toBe(label.pt.toLocaleUpperCase('pt-BR'));
		});

		it('reveal, hide and lock have no Portuguese word: those stay a query, or unknown in a bar', () => {
			for (const locale of ['en', 'pt-BR'] as const) {
				overwriteGetLocale(() => locale);
				for (const q of ['/revelar', '/ocultar', '/esconder', '/bloquear', '/trancar']) {
					expect(parseSearch(q)).toEqual({ type: 'query', text: q });
					expect(parseBar(q)).toEqual({ type: 'unknown', text: q });
				}
				// Nor is a near miss of a page's word a page.
				expect(parseSearch('/configuracao').type).toBe('query');
				expect(parseSearch('ajuda').type).toBe('query');
			}
		});
	});
}

{
	/** Both languages' answers to one call: Portuguese first, then the English, unchanged. */
	function both<T>(f: () => T): { pt: T; en: T } {
		overwriteGetLocale(() => 'pt-BR');
		const pt = f();
		overwriteGetLocale(() => 'en');
		return { pt, en: f() };
	}

	const day = (
		over: Partial<Omit<HistoryDay, 'last'>> & { last?: Partial<HistoryDay['last']> } = {}
	): HistoryDay => {
		const { last, ...rest } = over;
		return {
			seriesId: 1,
			title: 'T',
			kind: 'manhwa',
			hue: 0,
			cover: null,
			day: '2026-09-23',
			lastAt: 0,
			entryCount: 400,
			status: 'ongoing',
			first: { label: 'Ch. 380', rank: 380 },
			...rest,
			last: { label: 'Ch. 388', rank: 388, page: 11, pageCount: 54, finished: false, ...last }
		};
	};

	describe('history in Portuguese', () => {
		it('a forgotten record, a pruned one and a browsing record', () => {
			expect(both(() => historyMeta(day({ kind: 'anime', pruned: 'unopened' })))).toEqual({
				pt: 'ANIME · NÃO GUARDADO · SEM ABRIR HÁ 30 DIAS',
				en: 'ANIME · NOT KEPT · NOT OPENED IN 30 DAYS'
			});
			expect(both(() => historyMeta(day({ kind: 'manga', pruned: 'forgotten' })))).toEqual({
				pt: 'MANGÁ · NÃO GUARDADO · ESQUECIDO',
				en: 'MANGA · NOT KEPT · FORGOTTEN'
			});
			const record = day({ inLibrary: false, first: { label: 'Ch. 388', rank: 388 } });
			expect(both(() => historyMeta(record))).toEqual({
				pt: 'MANHWA · FORA DA BIBLIOTECA · CH. 388 · P. 12 DE 54',
				en: 'MANHWA · NOT IN LIBRARY · CH. 388 · P. 12 OF 54'
			});
			expect(both(() => historyMeta(record, true))).toEqual({
				pt: 'MANHWA · FORA DA BIB · CH. 388 · P. 12 DE 54',
				en: 'MANHWA · NOT IN LIB · CH. 388 · P. 12 OF 54'
			});
		});

		it('books, the end of a series and a single book', () => {
			const books = (first: number, last: number, more: Partial<HistoryDay['last']> = {}) =>
				day({
					kind: 'doujin',
					entryCount: 20,
					first: { label: `Vol. ${first}`, rank: first },
					last: { label: `Vol. ${last}`, rank: last, page: null, ...more }
				});
			expect(both(() => historyMeta(books(3, 5)))).toEqual({
				pt: 'DOUJIN · LIVRO 3 → 5',
				en: 'DOUJIN · BOOK 3 → 5'
			});
			expect(both(() => historyMeta(books(5, 5)))).toEqual({
				pt: 'DOUJIN · LIVRO 5',
				en: 'DOUJIN · BOOK 5'
			});
			expect(both(() => historyMeta(books(18, 20, { finished: true })))).toEqual({
				pt: 'DOUJIN · LIVRO 18 → 20 · EM DIA',
				en: 'DOUJIN · BOOK 18 → 20 · UP TO DATE'
			});
			expect(
				both(() => historyMeta(books(18, 20, { finished: true }), true)),
				'the phone drops UP TO DATE from a range'
			).toEqual({ pt: 'DOUJIN · LIVRO 18 → 20', en: 'DOUJIN · BOOK 18 → 20' });
			const single = day({
				kind: 'doujin',
				entryCount: 1,
				first: { label: 'Book', rank: 1 },
				last: { label: 'Book', rank: 1, page: 29, pageCount: 30, finished: true }
			});
			expect(both(() => historyMeta(single))).toEqual({
				pt: 'DOUJIN · CONCLUÍDO',
				en: 'DOUJIN · FINISHED'
			});
		});

		it('a day: today, yesterday, then its weekday and month', () => {
			expect(both(() => dayLabel('2026-09-23', 1, '2026-09-23', null))).toEqual({
				pt: { left: '01 — HOJE', right: 'QUA 23 SET' },
				en: { left: '01 — TODAY', right: 'WED 23 SEP' }
			});
			expect(both(() => dayLabel('2026-09-22', 2, '2026-09-23', null).left)).toEqual({
				pt: '02 — ONTEM',
				en: '02 — YESTERDAY'
			});
			expect(both(() => dayLabel('2026-02-21', 3, '2026-09-23', null).left)).toEqual({
				pt: '03 — SÁB 21 FEV',
				en: '03 — SAT 21 FEB'
			});
		});

		it('every weekday and month says in English what the old tables said', () => {
			const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
			const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
			const pad = (n: number) => String(n).padStart(2, '0');
			// Fourteen days in each month walks every weekday twice, in all twelve months.
			for (let month = 0; month < 12; month++)
				for (let date = 1; date <= 14; date++) {
					const d = new Date(2026, month, date);
					const key = `2026-${pad(month + 1)}-${pad(date)}`;
					expect(dayName(key)).toBe(`${DAYS[d.getDay()]} ${date} ${MONTHS[month]}`);
					expect(sinceDay(key)).toBe(`SINCE ${date} ${MONTHS[month]} 2026`);
				}
		});

		it('SINCE, and the totals by kind', () => {
			expect(both(() => sinceDay('2023-05-12'))).toEqual({
				pt: 'DESDE 12 MAI 2023',
				en: 'SINCE 12 MAY 2023'
			});
			const total = () =>
				historyTotal({
					ms: 3 * 3600e3,
					since: '2023-05-12',
					kinds: [
						{ kind: 'manga', ms: 2 * 3600e3, since: '2023-05-12' },
						{ kind: 'movie', ms: 3600e3, since: '2024-09-01' }
					]
				})!;
			expect(both(() => total().since)).toEqual({
				pt: 'DESDE 12 MAI 2023',
				en: 'SINCE 12 MAY 2023'
			});
			expect(both(() => total().kinds.map((k) => k.label))).toEqual({
				pt: ['MANGÁ 2 H 00', 'FILME 1 H 00 · DESDE 1 SET 2024'],
				en: ['MANGA 2 H 00', 'MOVIE 1 H 00 · SINCE 1 SEP 2024']
			});
		});
	});
}

{
	// Before anything imports db.ts: getDb() reads this once and memoises.
	process.env.DATABASE_PATH = ':memory:';
	process.env.RANOBE_TOKEN = 'rb_test';
	process.env.RANOBE_URL = 'https://ranobe.test/api/v1';

	const { getDb } = await import('$lib/server/db');
	const { seedSample } = await import('$lib/server/fixtures');
	const rv = await import('$lib/server/ranobe-review');

	const db = getDb();
	const NOW = Date.UTC(2026, 8, 27, 14, 20);
	seedSample(db, NOW);
	const root = (db.prepare(`SELECT id FROM roots WHERE name = 'Library'`).get() as { id: number })
		.id;

	function series(title: string, n = 3, kind = 'novel'): number {
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, source, hue, added_at, indexed_at) VALUES (?, ?, ?, 'epub', 230, ?, ?)`
				)
				.run(root, title, kind, NOW, NOW).lastInsertRowid
		);
		for (let i = 1; i <= n; i++)
			db.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, file) VALUES (?, ?, ?, ?, ?)`
			).run(id, i, `Chapter ${i}`, NOW, `${title}.epub`);
		return id;
	}
	const searched = (id: number, query: string, at: number | null, found: number) =>
		db
			.prepare(
				`INSERT INTO ranobe_searches (series_id, query, searched_at, found) VALUES (?, ?, ?, ?)`
			)
			.run(id, query, at, found);
	const anilist = (id: number, anilistId: number, format: string) =>
		db
			.prepare(
				`INSERT INTO series_links (series_id, anilist_id, via, linked_at, format) VALUES (?, ?, 'exact', ?, ?)`
			)
			.run(id, anilistId, NOW, format);

	/** The same call in Portuguese, then in English. */
	function both<T>(f: () => T): [T, T] {
		overwriteGetLocale(() => 'pt-BR');
		const pt = f();
		overwriteGetLocale(() => 'en');
		return [pt, f()];
	}
	const rows = (id: number) => rv.ranobeItem(id)!.rows.map((r) => `${r.label}=${r.value}`);
	const line = (id: number) => rv.ranobeItem(id)!.searchedLine;
	const unlinked = (id: number) => rv.ranobeSeries(id)!.unlinkedMeta;
	const meta = (id: number) => rv.ranobeSeries(id)!.link!.meta;

	describe('links in Portuguese: the Ranobe review’s lines', () => {
		it('THIS SERIES’ rows: the labels, the count in the language, the AniList row', () => {
			const big = series('Quiet Harbor', 1234);
			expect(both(() => rows(big))).toEqual([
				['FONTE=EPUB', 'ENTRADAS=1.234', 'IDIOMA=INGLÊS', 'ANILIST=NÃO VINCULADO'],
				['SOURCE=EPUB', 'ENTRIES=1,234', 'LANGUAGE=ENGLISH', 'ANILIST=NOT LINKED']
			]);
			const comic = series('Ironwood');
			anilist(comic, 98436, 'MANGA');
			expect(both(() => rows(comic)[3])).toEqual([
				'ANILIST=SÓ A CAPA · 98436, A DO QUADRINHO',
				'ANILIST=COVER ONLY · 98436, THE COMIC’S'
			]);
		});

		it('the line under them: waiting, never searched, found, found nothing', () => {
			const never = series('Never Searched');
			expect(both(() => line(never))).toEqual([
				'AINDA NÃO BUSCADA · BUSCAR DE NOVO PERGUNTA AO RANOBE AGORA',
				'NOT SEARCHED YET · SEARCH AGAIN ASKS RANOBE NOW'
			]);
			const waits = series('Waits');
			searched(waits, 'Waits', null, 0);
			expect(both(() => line(waits))).toEqual([
				'UMA BUSCA POR “Waits” ESPERA A PRÓXIMA RODADA',
				'A SEARCH FOR “Waits” WAITS FOR THE NEXT PASS'
			]);
			const one = series('Found One');
			searched(one, 'Found One', NOW, 1);
			expect(both(() => line(one))).toEqual([
				'SEM ID DO ANILIST OU DO MAL PARA DIZER QUAL · BUSCA NO RANOBE, SÓ NOVELS · 1 ENCONTRADO',
				'NO ANILIST OR MAL ID TO SAY WHICH · SEARCHED RANOBE, NOVELS ONLY · 1 FOUND'
			]);
			const many = series('Found Many');
			searched(many, 'Found Many', NOW, 3);
			anilist(many, 1, 'NOVEL');
			expect(both(() => line(many))).toEqual([
				'O RANOBE NÃO CONHECIA NENHUM DOS IDS · BUSCA NO RANOBE, SÓ NOVELS · 3 ENCONTRADOS',
				'RANOBE KNEW NONE OF ITS IDS · SEARCHED RANOBE, NOVELS ONLY · 3 FOUND'
			]);
			const comic = series('Comic Linked');
			searched(comic, 'Comic Linked', NOW, 2);
			anilist(comic, 2, 'MANGA');
			expect(both(() => line(comic))).toEqual([
				'O VÍNCULO DO ANILIST É DO QUADRINHO, ENTÃO NÃO FOI CONSULTADO · BUSCA NO RANOBE, SÓ NOVELS · 2 ENCONTRADOS',
				'ITS ANILIST LINK IS THE COMIC’S, SO IT WASN’T ASKED · SEARCHED RANOBE, NOVELS ONLY · 2 FOUND'
			]);
			const none = series('Found None');
			searched(none, 'Found None', NOW, 0);
			expect(both(() => line(none))).toEqual([
				'BUSCA NO RANOBE POR “Found None”, SÓ NOVELS · 0 ENCONTRADO',
				'SEARCHED RANOBE FOR “Found None”, NOVELS ONLY · 0 FOUND'
			]);
		});

		it('a sibling’s meta: its chapters, its volume, a second copy', () => {
			const a = series('Twin Title, Vol. 1', 1);
			series('Twin Title, Vol. 2', 12);
			series('Twin Title Volume 2', 1);
			expect(both(() => rv.siblingsOf(a).map((s) => s.meta))).toEqual([
				['EPUB · 1 CAPÍTULO · VOL. 2', 'EPUB · 12 CAPÍTULOS · VOL. 2 · UMA SEGUNDA CÓPIA'],
				['EPUB · 1 CHAPTERS · VOL. 2', 'EPUB · 12 CHAPTERS · VOL. 2 · A SECOND COPY']
			]);
		});
	});

	describe('links in Portuguese: the series screen’s Ranobe lines', () => {
		it('not linked: hidden, suggested, settled, unlinked, candidates, nothing found', () => {
			const hidden = series('Hidden One');
			db.prepare(`UPDATE series SET hidden = 1 WHERE id = ?`).run(hidden);
			expect(both(() => unlinked(hidden))).toEqual([
				'SÉRIES OCULTAS NUNCA SÃO CONSULTADAS NO RANOBE',
				'HIDDEN SERIES ARE NEVER LOOKED UP ON RANOBE'
			]);
			const sug = series('Suggested One');
			db.prepare(
				`INSERT INTO ranobe_work_suggestions (series_id, bundle, status, sent_at) VALUES (?, 42, 'pending', ?)`
			).run(sug, NOW);
			expect(both(() => unlinked(sug))).toEqual([
				'SUGERIDO AO RANOBE · PACOTE 42 · ESPERA SUA REVISÃO LÁ',
				'SUGGESTED TO RANOBE · BUNDLE 42 · WAITS FOR YOUR REVIEW THERE'
			]);
			const settled = series('Settled One');
			rv.notOnRanobe(settled, NOW);
			expect(both(() => unlinked(settled))).toEqual([
				'NÃO ESTÁ NO RANOBE · RESOLVIDO NA REVISÃO · NADA ENVIADO',
				'NOT ON RANOBE · SETTLED IN THE REVIEW · NOTHING SENT'
			]);
			const gone = series('Unlinked One');
			db.prepare(
				`INSERT INTO ranobe_decisions (series_id, decision, at) VALUES (?, 'unlinked', ?)`
			).run(gone, NOW);
			expect(both(() => unlinked(gone))).toEqual([
				'DESVINCULADO · NENHUMA RODADA VAI VINCULAR DE NOVO',
				'UNLINKED · A PASS WON’T LINK IT AGAIN'
			]);
			const one = series('One Candidate');
			searched(one, 'One Candidate', NOW, 1);
			const two = series('Two Candidates');
			searched(two, 'Two Candidates', NOW, 2);
			expect(both(() => [unlinked(one), unlinked(two)])).toEqual([
				[
					'1 CANDIDATO DA ÚLTIMA RODADA · NENHUM ESCOLHIDO',
					'2 CANDIDATOS DA ÚLTIMA RODADA · NENHUM ESCOLHIDO'
				],
				[
					'1 CANDIDATE FROM THE LAST PASS · NONE CHOSEN',
					'2 CANDIDATES FROM THE LAST PASS · NONE CHOSEN'
				]
			]);
			const nothing = series('Nothing Found');
			searched(nothing, 'Nothing Found', NOW, 0);
			anilist(nothing, 7, 'NOVEL');
			const fresh = series('Not Searched');
			expect(both(() => [unlinked(nothing), unlinked(fresh)])).toEqual([
				[
					'ANILIST 7 · CAPA E DETALHES · O RANOBE NÃO ENCONTROU NADA PELOS IDS NEM PELO TÍTULO',
					'AINDA NÃO BUSCADA NO RANOBE'
				],
				[
					'ANILIST 7 · COVER AND DETAILS · RANOBE FOUND NOTHING BY ITS IDS OR ITS TITLE',
					'NOT SEARCHED ON RANOBE YET'
				]
			]);
		});

		it('linked: the edition, by chapter, the series that share it', () => {
			const link = (id: number, work: string, edition: string | null) =>
				db
					.prepare(
						`INSERT INTO ranobe_links (series_id, work, edition, lang, via, linked_at) VALUES (?, ?, ?, 'en', 'review', ?)`
					)
					.run(id, work, edition, NOW);
			const a = series('Shared A');
			const b = series('Shared B');
			link(a, 'w1', 'e1');
			link(b, 'w1', 'e1');
			db.prepare(`UPDATE entries SET ranobe_unit = 'e1:chapter:1' WHERE series_id = ?`).run(a);
			expect(both(() => meta(a))).toEqual([
				'RANOBE W1 · EDIÇÃO EM INGLÊS · POR CAPÍTULO · 2 SÉRIES COMPARTILHAM ESTA OBRA',
				'RANOBE W1 · ENGLISH EDITION · BY CHAPTER · 2 SERIES SHARE IT'
			]);
			const c = series('No Edition');
			link(c, 'w2', null);
			expect(both(() => meta(c))).toEqual([
				'RANOBE W2 · AINDA SEM EDIÇÃO EM INGLÊS',
				'RANOBE W2 · NO ENGLISH EDITION YET'
			]);
		});

		it('a comic’s counts on Ranobe: none yet, so far, still running, all of them', () => {
			const units = (work: string, count: number, open: boolean) =>
				db
					.prepare(
						`INSERT INTO ranobe_work_units (work, type, count, open_run, checked_at) VALUES (?, 'chapter', ?, ?, ?)`
					)
					.run(work, count, open ? 1 : 0, NOW);
			const link = (id: number, work: string) =>
				db
					.prepare(
						`INSERT INTO ranobe_links (series_id, work, lang, via, linked_at) VALUES (?, ?, 'en', 'review', ?)`
					)
					.run(id, work, NOW);
			const none = series('Comic None', 1, 'manga');
			link(none, 'c0');
			const anime = series('Anime None', 1, 'anime');
			link(anime, 'a0');
			expect(both(() => [meta(none), meta(anime)])).toEqual([
				[
					'RANOBE C0 · AINDA SEM CONTAGEM DE CAPÍTULOS NO RANOBE',
					'RANOBE A0 · AINDA SEM CONTAGEM DE EPISÓDIOS NO RANOBE'
				],
				['RANOBE C0 · NO CHAPTER COUNT ON RANOBE YET', 'RANOBE A0 · NO EPISODE COUNT ON RANOBE YET']
			]);
			const far = series('Comic Far', 1, 'manga');
			link(far, 'c1');
			units('c1', 1200, true);
			const one = series('Anime One', 1, 'anime');
			link(one, 'a1');
			units('a1', 1, true);
			const running = series('Comic Running', 1, 'manga');
			link(running, 'c2');
			units('c2', 0, true);
			const done = series('Anime Done', 1, 'anime');
			link(done, 'a3');
			units('a3', 24, false);
			const doneOne = series('Comic One', 1, 'manga');
			link(doneOne, 'c4');
			units('c4', 1, false);
			expect(both(() => [far, one, running, done, doneOne].map(meta))).toEqual([
				[
					'RANOBE C1 · 1.200 CAPÍTULOS ATÉ AGORA NO RANOBE',
					'RANOBE A1 · 1 EPISÓDIO ATÉ AGORA NO RANOBE',
					'RANOBE C2 · AINDA EM ANDAMENTO NO RANOBE',
					'RANOBE A3 · 24 EPISÓDIOS NO RANOBE',
					'RANOBE C4 · 1 CAPÍTULO NO RANOBE'
				],
				[
					'RANOBE C1 · 1,200 CHAPTERS SO FAR ON RANOBE',
					'RANOBE A1 · 1 EPISODES SO FAR ON RANOBE',
					'RANOBE C2 · STILL RUNNING ON RANOBE',
					'RANOBE A3 · 24 EPISODES ON RANOBE',
					'RANOBE C4 · 1 CHAPTERS ON RANOBE'
				]
			]);
		});
	});
}

{
	// The Ranobe block above set this first; said again so the block stands alone.
	process.env.DATABASE_PATH = ':memory:';

	const added = await import('../src/routes/browse/added.server');
	const concealing = await import('../src/routes/browse/conceal.server');

	const MD: TickSource = {
		id: '1',
		name: 'MangaDex',
		family: 'mihon',
		addsHidden: false,
		hidden: false
	};
	const AS: TickSource = { ...MD, id: '2', name: 'Asura Scans' };
	const WC: TickSource = { ...MD, id: '3', name: 'Weeb Central', addsHidden: true };
	const KA: TickSource = { ...MD, id: '4', name: 'KickAssAnime', family: 'aniyomi' };

	let n = 0;
	const tick = (source: TickSource, over: Partial<Tick> = {}): Tick => {
		n++;
		return {
			id: `${source.id}~m${n}`,
			title: `Series ${n}`,
			cover: '',
			hue: 0,
			meta: '',
			source,
			twin: false,
			where: 'POPULAR',
			list: 'popular',
			...over
		};
	};
	const ok = (seriesId: number, over: Partial<Extract<PressAnswer, { status: 'added' }>> = {}) =>
		({
			status: 'added',
			seriesId,
			hidden: false,
			sourceHidden: false,
			queued: 10,
			...over
		}) as PressAnswer;

	/** The same call in Portuguese, then in English. */
	function both<T>(f: () => T): { pt: T; en: T } {
		overwriteGetLocale(() => 'pt-BR');
		const pt = f();
		overwriteGetLocale(() => 'en');
		return { pt, en: f() };
	}

	describe('BROWSE in Portuguese', () => {
		it('says a press as it runs', () => {
			const items: PressItem[] = [
				{ tick: tick(MD), answer: ok(1) },
				{ tick: tick(MD), answer: null },
				{ tick: tick(AS), answer: null }
			];
			expect(both(() => runningTitle(items).title)).toEqual({
				pt: 'ADICIONANDO 3 SÉRIES',
				en: 'ADDING 3 SERIES'
			});
			expect(both(() => runningTitle(items.slice(0, 1)).title)).toEqual({
				pt: 'ADICIONANDO 1 SÉRIE',
				en: 'ADDING 1 SERIES'
			});
			expect(both(() => lanesLine(items))).toEqual({
				pt: 'MANGADEX 1 DE 2 · ASURA SCANS 0 DE 1',
				en: 'MANGADEX 1 OF 2 · ASURA SCANS 0 OF 1'
			});
		});

		it('says a result, all added, and its numbers in the language', () => {
			const items: PressItem[] = Array.from({ length: 1200 }, (_, i) => ({
				tick: tick(i < 700 ? MD : AS),
				answer: ok(i + 1)
			}));
			const r = both(() =>
				resultLines(items, { reveal: false, which: 'first', shelves: ['Later'] })!
			);
			expect(r.pt.title).toBe('1.200 SÉRIES ADICIONADAS · 12.000 CAPÍTULOS NA FILA');
			expect(r.en.title).toBe('ADDED 1,200 SERIES · 12,000 CHAPTERS QUEUED');
			expect(r.pt.detail).toBe('MANGADEX 700 · ASURA SCANS 500 · EM LATER');
			expect(r.en.detail).toBe('MANGADEX 700 · ASURA SCANS 500 · ON LATER');
			const one = both(
				() =>
					resultLines([{ tick: tick(MD), answer: ok(1, { queued: 1 }) }], {
						reveal: false,
						which: 'first',
						shelves: []
					})!.title
			);
			expect(one).toEqual({
				pt: '1 SÉRIE ADICIONADA · 1 CAPÍTULO NA FILA',
				en: 'ADDED 1 SERIES · 1 CHAPTER QUEUED'
			});
		});

		it('says what failed and what was stale', () => {
			const items: PressItem[] = [
				{ tick: tick(MD), answer: ok(1) },
				{ tick: tick(AS), answer: { status: 'failed', reason: 'refused' } },
				{ tick: tick(AS), answer: { status: 'failed', reason: 'refused' } },
				{
					tick: tick(MD, { title: 'Ashfall' }),
					answer: { status: 'failed', reason: 'no-answer' }
				},
				{ tick: tick(MD, { title: 'Gone' }), answer: { status: 'failed', reason: 'gone' } },
				{ tick: tick(MD), answer: { status: 'skipped', reason: 'in-library' } },
				{ tick: tick(MD), answer: { status: 'skipped', reason: 'in-library' } },
				{ tick: tick(MD), answer: { status: 'skipped', reason: 'adding' } }
			];
			const r = both(() => resultLines(items, { reveal: false, which: 'first', shelves: [] })!);
			expect(r.pt.title).toBe('1 DE 8 ADICIONADA · 10 CAPÍTULOS NA FILA');
			expect(r.en.title).toBe('ADDED 1 OF 8 · 10 CHAPTERS QUEUED');
			expect(r.pt.detail).toBe(
				'4 NÃO ADICIONADAS · ASURA SCANS RECUSOU 2 · ASHFALL NÃO RESPONDEU · GONE NÃO ESTÁ MAIS NA FONTE · 3 PULADAS · 2 JÁ ESTAVAM NA BIBLIOTECA · 1 JÁ ESTAVA SENDO ADICIONADA'
			);
			expect(r.en.detail).toBe(
				'4 NOT ADDED · ASURA SCANS REFUSED 2 · ASHFALL DID NOT ANSWER · GONE IS NOT AT ITS SOURCE · 3 SKIPPED · 2 WAS IN THE LIBRARY BY THEN · 1 WAS ALREADY BEING ADDED'
			);
			expect(both(() => FAIL_WORDS.failed())).toEqual({ pt: 'FALHOU', en: 'FAILED' });
		});

		it('says what was added hidden, named and not', () => {
			const items: PressItem[] = [
				{ tick: tick(MD), answer: ok(1) },
				{ tick: tick(WC), answer: ok(2, { hidden: true }) },
				{ tick: tick(WC), answer: ok(3, { hidden: true }) }
			];
			const r = both(() => resultLines(items, { reveal: false, which: 'first', shelves: [] })!);
			expect(r.pt.title).toBe('3 SÉRIES ADICIONADAS · 2 DELAS OCULTAS');
			expect(r.pt.detail).toBe(
				'WEEB CENTRAL ADICIONA SUAS SÉRIES OCULTAS · 30 CAPÍTULOS NA FILA · REVELAR AS MOSTRA'
			);
			expect(r.en.detail).toBe(
				'WEEB CENTRAL ADDS ITS SERIES HIDDEN · 30 CHAPTERS QUEUED · REVEAL SHOWS THEM'
			);
			const two = [
				...items,
				{ tick: tick({ ...WC, id: '9', name: 'Toonily' }), answer: ok(4, { hidden: true }) }
			];
			const named = both(
				() => resultLines(two, { reveal: true, which: 'none', shelves: [] })!.detail
			);
			expect(named).toEqual({
				pt: 'WEEB CENTRAL, TOONILY ADICIONAM SUAS SÉRIES OCULTAS',
				en: 'WEEB CENTRAL, TOONILY ADD ITS SERIES HIDDEN'
			});
			items[2] = { tick: items[2].tick, answer: ok(3, { hidden: true, sourceHidden: true }) };
			expect(
				both(() => resultLines(items, { reveal: false, which: 'none', shelves: [] })!.detail)
			).toEqual({
				pt: '2 DELAS OCULTAS PELA FONTE · A FONTE ESTÁ OCULTA COM ELAS · REVELAR MOSTRA AS DUAS',
				en: '2 OF THEM HIDDEN BY THEIR SOURCE · THE SOURCE IS HIDDEN WITH THEM · REVEAL SHOWS BOTH'
			});
		});

		it('counts episodes apart, and says a queue that did not answer', () => {
			const items: PressItem[] = [
				{ tick: tick(MD), answer: ok(1, { queued: 2 }) },
				{ tick: tick(KA), answer: ok(2, { queued: 1 }) },
				{ tick: tick(KA), answer: ok(3, { queued: 'down' }) }
			];
			const r = both(() => resultLines(items, { reveal: false, which: 'all', shelves: [] })!);
			expect(r.pt.title).toBe('3 SÉRIES ADICIONADAS · 2 CAPÍTULOS · 1 EPISÓDIO NA FILA');
			expect(r.en.title).toBe('ADDED 3 SERIES · 2 CHAPTERS · 1 EPISODE QUEUED');
			expect(r.pt.detail).toBe(
				'ALGUMAS FORA DA FILA · OS DOWNLOADS NÃO ESTÃO RESPONDENDO · MANGADEX 1 · KICKASSANIME 2'
			);
		});

		it('says what UNDO leaves, before and after', () => {
			const list = Array.from({ length: 14 }, (_, i) => ({ seriesId: i + 1 }));
			expect(both(() => undoBefore(list, []))).toEqual({
				pt: { cell: 'DESFAZER', detail: '', out: 14 },
				en: { cell: 'UNDO', detail: '', out: 14 }
			});
			expect(both(() => undoBefore(list, [1, 2]))).toEqual({
				pt: {
					cell: 'DESFAZER 12',
					detail: '2 TÊM UM CAPÍTULO BAIXADO AGORA · DESFAZER DEIXA ESSAS 2',
					out: 12
				},
				en: {
					cell: 'UNDO 12',
					detail: '2 HAVE A CHAPTER DOWNLOADED NOW · UNDO LEAVES THOSE 2',
					out: 12
				}
			});
			expect(both(() => undoBefore(list.slice(0, 2), [1]).detail)).toEqual({
				pt: '1 TEM UM CAPÍTULO BAIXADO AGORA · DESFAZER A DEIXA',
				en: '1 HAS A CHAPTER DOWNLOADED NOW · UNDO LEAVES IT'
			});
			expect(both(() => undoBefore(list.slice(0, 1), [1]).detail)).toEqual({
				pt: 'SEM DESFAZER: TODAS TÊM ALGO BAIXADO OU LIDO',
				en: 'NO UNDO: EVERY ONE HAS SOMETHING DOWNLOADED OR READ'
			});
			const manga: PressItem[] = [{ tick: tick(MD), answer: ok(1) }];
			expect(
				both(() => undoneLines({ out: 12, stayed: 2, gone: 0, queuedOut: 120 }, manga))
			).toEqual({
				pt: {
					title: 'DESFEITO · 12 RETIRADAS, COM SEUS 120 CAPÍTULOS NA FILA',
					detail: '2 FICAM: ALGO DELAS FOI BAIXADO OU LIDO · O EXCLUIR DA BIBLIOTECA AS RETIRA'
				},
				en: {
					title: 'UNDONE · 12 TAKEN OUT, WITH THEIR 120 QUEUED CHAPTERS',
					detail:
						"2 STAY: SOMETHING OF THEM IS DOWNLOADED OR READ · THE LIBRARY'S DELETE TAKES THEM OUT"
				}
			});
			expect(both(() => undoneLines({ out: 1, stayed: 1, gone: 0, queuedOut: 0 }))).toEqual({
				pt: {
					title: 'DESFEITO · 1 RETIRADA',
					detail: '1 FICA: ALGO DELA FOI BAIXADO OU LIDO · O EXCLUIR DA BIBLIOTECA A RETIRA'
				},
				en: {
					title: 'UNDONE · 1 TAKEN OUT',
					detail:
						"1 STAYS: SOMETHING OF IT IS DOWNLOADED OR READ · THE LIBRARY'S DELETE TAKES IT OUT"
				}
			});
			const anime: PressItem[] = [{ tick: tick(KA), answer: ok(2) }];
			const mixed = [...manga, ...anime];
			expect(
				both(() => undoneLines({ out: 2, stayed: 0, gone: 0, queuedOut: 3 }, anime).title)
			).toEqual({
				pt: 'DESFEITO · 2 RETIRADAS, COM SEUS 3 EPISÓDIOS NA FILA',
				en: 'UNDONE · 2 TAKEN OUT, WITH THEIR 3 QUEUED EPISODES'
			});
			expect(
				both(() => undoneLines({ out: 2, stayed: 0, gone: 0, queuedOut: 3 }, mixed).title)
			).toEqual({
				pt: 'DESFEITO · 2 RETIRADAS, COM OS 3 DELAS NA FILA',
				en: 'UNDONE · 2 TAKEN OUT, WITH THEIR 3 QUEUED'
			});
		});

		it("says the ADDED band's refusals in the request's language", async () => {
			expect(both(() => added.refusedWords('409'))).toEqual({
				pt: 'algo dela já foi baixado ou lido',
				en: 'something of it is downloaded or read now'
			});
			expect(both(() => added.shelveGone())).toEqual({
				pt: 'a série não está mais na biblioteca',
				en: 'the series is not in the library now'
			});
			const here = new URL('http://localhost/browse');
			const form = (name: string) => {
				const f = new FormData();
				f.set('name', name);
				return f;
			};
			overwriteGetLocale(() => 'pt-BR');
			expect(await added.newShelfAdded(form(' '), null, here, null)).toEqual({
				status: 400,
				message: 'uma estante precisa de um nome'
			});
			expect(await added.newShelfAdded(form('Later'), null, here, null)).toEqual({
				status: 409,
				message: 'esta página não soube dizer qual série · use uma estante acima'
			});
			overwriteGetLocale(() => 'en');
			expect(await added.newShelfAdded(form(' '), null, here, null)).toEqual({
				status: 400,
				message: 'a shelf needs a name'
			});
			expect(await added.newShelfAdded(form('Later'), null, here, null)).toEqual({
				status: 409,
				message: 'this page could not say which series · use a shelf above'
			});
		});

		it("says CONCEAL's refusal in the request's language", () => {
			expect(both(() => concealing.conceal('no-such-source'))).toEqual({
				pt: { ok: false, message: 'nada dela está à mostra' },
				en: { ok: false, message: 'nothing from it is shown' }
			});
		});
	});
}

{
	// The Ranobe block above set this first; said again so the block stands alone.
	process.env.DATABASE_PATH = ':memory:';
	process.env.ENGINE_URL = 'http://127.0.0.1:1';
	process.env.ENGINE_TOKEN = 'i18n-domain';
	process.env.ENGINE_STORE = join(process.cwd(), 'temp', 'i18n-domain-store');
	mkdirSync(process.env.ENGINE_STORE, { recursive: true });

	const { getDb } = await import('$lib/server/db');
	const band = await import('../src/routes/browse/extensions/select.server');
	const extensionsPage = await import('../src/routes/browse/extensions/+page.server');
	const { revealValue } = await import('$lib/server/prefs');

	const db = getDb();
	db.exec(
		`INSERT INTO engine_repos (id, base, name, fingerprint, added_at) VALUES (1, 'https://r/', 'Repo', 'f', 0);`
	);
	const extension = (pkg: string, sourceId: string, versionCode = 1) => {
		db.prepare(
			`INSERT INTO engine_extensions (pkg, repo_id, name, kind, version_code, version_name, lib, handle, installed_at, updated_at, failed)
		VALUES (?, 1, ?, 'manga', ?, '1.0', '1.4', ?, 0, 0, '')`
		).run(pkg, pkg, versionCode, pkg.padEnd(64, '0'));
		db.prepare(
			`INSERT INTO engine_sources (id, pkg, name, lang, base_url) VALUES (?, ?, ?, 'en', 'https://example.org')`
		).run(sourceId, pkg, pkg);
	};
	/** What the repository lists for [pkg]: a listing makes it not obsolete, a higher version an update. */
	const listAt = (pkg: string, versionCode: number) =>
		db.prepare(`INSERT INTO engine_listings (repo_id, pkg, listing) VALUES (1, ?, ?)`).run(
			pkg,
			JSON.stringify({
				pkg,
				name: pkg,
				kind: 'manga',
				versionCode,
				versionName: `${versionCode}.0`,
				lib: '1.4',
				adult: false,
				apkUrl: '',
				jarUrl: null,
				iconUrl: null,
				sources: [{ id: `s-${pkg}`, name: pkg, lang: 'en', baseUrl: '' }]
			})
		);
	// Obsolete: installed, listed by no repository. Updatable: listed at a newer version.
	extension('x.obs', '9001');
	extension('x.upd', '9002');
	listAt('x.upd', 2);

	const cookies = (reveal: boolean) => ({
		get: (n: string) => (reveal && n === 'tsundoku_reveal' ? revealValue(undefined) : undefined)
	});

	async function act(
		name: 'flags' | 'undoFlags' | 'updateSome' | 'back',
		fields: Record<string, string | string[]>
	): Promise<string> {
		const form = new FormData();
		for (const [key, value] of Object.entries(fields))
			for (const v of Array.isArray(value) ? value : [value]) form.append(key, v);
		const answer = (await extensionsPage.actions[name]({
			request: new Request('http://localhost/browse/extensions', { method: 'POST', body: form }),
			cookies: cookies(false)
		} as never)) as { data?: { message?: string } };
		return String(answer.data?.message);
	}

	async function removeRefusal(location: string): Promise<string | null> {
		const out = (await extensionsPage.load({
			url: new URL(location, 'http://localhost'),
			request: new Request('http://localhost/browse/extensions'),
			cookies: cookies(false)
		} as never)) as unknown as { removeRefusal: string | null };
		return out.removeRefusal;
	}

	/** Each language, in turn: what the server answers in it. */
	async function both<T>(run: () => Promise<T> | T): Promise<{ pt: T; en: T }> {
		overwriteGetLocale(() => 'pt-BR');
		const pt = await run();
		overwriteGetLocale(() => 'en');
		return { pt, en: await run() };
	}

	describe('EXTENSIONS in Portuguese', () => {
		it('UNDO’s refusal, naming a source or not', async () => {
			const unknown = () =>
				band.undoRefusal('offHistory', true, [{ sourceId: 'nowhere', previous: false }], false);
			expect(await both(unknown)).toEqual({
				pt: 'DESFAZER RECUSADO · UMA FONTE MUDOU DESDE ENTÃO',
				en: 'UNDO REFUSED · A SOURCE WAS CHANGED SINCE'
			});
			const named = () =>
				band.undoRefusal('offHistory', true, [{ sourceId: '9001', previous: false }], true);
			expect(await both(named)).toEqual({
				pt: 'DESFAZER RECUSADO · X.OBS MUDOU DESDE ENTÃO',
				en: 'UNDO REFUSED · X.OBS WAS CHANGED SINCE'
			});
		});

		it('the bar’s refusals', async () => {
			expect(await both(() => act('flags', { flag: 'neverTracked', value: 'true' }))).toEqual({
				pt: 'NADA MARCADO',
				en: 'NOTHING TICKED'
			});
			expect(await both(() => act('flags', { flag: 'nope', value: 'true' }))).toEqual({
				pt: 'Essa opção não existe',
				en: 'No such switch'
			});
			expect(await both(() => act('flags', { flag: 'hidden', value: 'maybe' }))).toEqual({
				pt: 'Nem ligado nem desligado',
				en: 'Not on or off'
			});
			expect(await both(() => act('undoFlags', { flag: 'hidden', to: '1', from: '' }))).toEqual({
				pt: 'Nada a desfazer',
				en: 'Nothing to undo'
			});
			expect(await both(() => act('updateSome', { pkg: 'x.obs' }))).toEqual({
				pt: 'NADA MARCADO TEM ATUALIZAÇÃO',
				en: 'NOTHING TICKED HAS AN UPDATE'
			});
			expect(await both(() => act('back', { pkg: 'x.obs' }))).toEqual({
				pt: 'A versão anterior não está mais guardada',
				en: 'The previous version is no longer kept'
			});
		});

		it('an update that took nothing names what did not update', async () => {
			expect(await both(() => act('updateSome', { pkg: 'x.upd' }))).toEqual({
				pt: 'x.upd: a atualização falhou',
				en: 'x.upd did not update'
			});
		});

		it('REMOVE’s question when nothing ticked may go, at one and at many', async () => {
			expect(await both(() => removeRefusal('/browse/extensions?select=1&removeSel=1'))).toEqual({
				pt: 'NADA MARCADO',
				en: 'NOTHING TICKED'
			});
			expect(
				await both(() => removeRefusal('/browse/extensions?select=1&removeSel=1&pkg=x.obs'))
			).toEqual({
				pt: 'NADA MARCADO PODE SAIR · X.OBS ESTÁ OBSOLETA E FICA',
				en: 'NOTHING TICKED MAY GO · X.OBS IS OBSOLETE AND STAYS'
			});
			for (const pkg of ['x.ob2', 'x.ob3', 'x.ob4', 'x.ob5']) extension(pkg, `s-${pkg}`);
			const many =
				'/browse/extensions?select=1&removeSel=1&pkg=x.obs&pkg=x.ob2&pkg=x.ob3&pkg=x.ob4';
			expect(await both(() => removeRefusal(many))).toEqual({
				pt: 'NADA MARCADO PODE SAIR · X.OBS, X.OB2, X.OB3, MAIS 1 ESTÃO OBSOLETAS E FICAM',
				en: 'NOTHING TICKED MAY GO · X.OBS, X.OB2, X.OB3, 1 MORE ARE OBSOLETE AND STAY'
			});
		});
	});
}

{
	/** Says `fn` in Portuguese, then in English, so each case pins both. */
	const both = <T>(fn: () => T): [T, T] => {
		overwriteGetLocale(() => 'pt-BR');
		const pt = fn();
		overwriteGetLocale(() => 'en');
		return [pt, fn()];
	};

	/** Chapters 1–30: 1–10 on disk at 40 MB each, 1–5 read. */
	const entries = Array.from({ length: 30 }, (_, i) => ({
		id: i + 1,
		number: i + 1,
		readAt: i < 5 ? 1 : null,
		available: i < 10,
		bytes: i < 10 ? 40_000_000 : 0,
		matter: '' as const
	}));
	const urls = new Map(entries.map((e) => [e.id, `/c/${e.number}`]));
	const chapters = entries.map((e) => ({
		id: 1000 + e.number,
		url: `/c/${e.number}`,
		downloaded: false
	}));
	const item = (
		n: number,
		state: QueueItem['state'],
		extra: Partial<QueueItem> = {}
	): QueueItem => ({
		chapterId: 1000 + n,
		state,
		progress: 0,
		tries: 0,
		pageCount: 20,
		number: n,
		name: `Chapter ${n}`,
		key: 'mihon:1:/m',
		mangaId: 7,
		mangaTitle: 'Lantern Street',
		...extra
	});
	const clock = () => '14:02';

	describe('DOWNLOADS in Portuguese', () => {
		it('a row’s state, and its tries at one and many', () => {
			const at = (s: DownloadState) => both(() => downloadStatus(s));
			expect(at({ kind: 'importing' })).toEqual(['IMPORTANDO', 'IMPORTING']);
			expect(at({ kind: 'queued', chapterId: 1 })).toEqual(['NA FILA', 'QUEUED']);
			expect(at({ kind: 'downloading', chapterId: 1, page: 10, pages: 20, fraction: 0.5 })).toEqual(
				['BAIXANDO · 10 / 20', 'DOWNLOADING · 10 / 20']
			);
			expect(at({ kind: 'failed', chapterId: 1, tries: 1 })).toEqual([
				'FALHOU · 1 TENTATIVA',
				'FAILED · 1 TRY'
			]);
			expect(at({ kind: 'failed', chapterId: 1, tries: 3 })).toEqual([
				'FALHOU · 3 TENTATIVAS',
				'FAILED · 3 TRIES'
			]);
			expect(both(() => downloadStatus({ kind: 'failed', chapterId: 1, tries: 3 }, true))).toEqual([
				'FALHOU',
				'FAILED'
			]);
			expect(both(() => tries(1))).toEqual(['1 TENTATIVA', '1 TRY']);
		});

		it('ALL’s confirmation, its count, place and queue', () => {
			const states = chapterStates(entries, urls, chapters, []);
			const ids = entries.filter((e) => e.readAt === null && !e.available).map((e) => e.id);
			expect(both(() => confirmLines(entries, ids, 2316))).toEqual([
				{
					title: 'BAIXAR 20 CAPÍTULOS?',
					lines: [
						'CAP. 11 – 30 · TODO CAPÍTULO NÃO LIDO SEM ARQUIVO',
						'CERCA DE 800 MB EM /MNT/HDD2 · 40 MB POR CAPÍTULO NESTA SÉRIE',
						'NA FILA ATRÁS DE 2.316 CAPÍTULOS DE OUTRAS SÉRIES'
					]
				},
				{
					title: 'DOWNLOAD 20 CHAPTERS?',
					lines: [
						'CH. 11 – 30 · EVERY UNREAD CHAPTER WITH NO FILE',
						'ABOUT 800 MB ON /MNT/HDD2 · 40 MB A CHAPTER IN THIS SERIES',
						'QUEUED BEHIND 2,316 CHAPTERS OF OTHER SERIES'
					]
				}
			]);
			expect(both(() => confirmLines(entries, [11], 0).title)).toEqual([
				'BAIXAR 1 CAPÍTULO?',
				'DOWNLOAD 1 CHAPTER?'
			]);
			expect(both(() => confirmLines(entries, [11], 0).lines[0])).toEqual([
				'CAP. 11 · TODO CAPÍTULO NÃO LIDO SEM ARQUIVO',
				'CH. 11 · EVERY UNREAD CHAPTER WITH NO FILE'
			]);
			const none = [{ ...entries[20] }];
			expect(both(() => confirmLines(none, [21], 0).lines.slice(1))).toEqual([
				['TAMANHO DESCONHECIDO · NADA DESTA SÉRIE ESTÁ NO DISCO AINDA', 'NADA MAIS ESTÁ NA FILA'],
				['SIZE UNKNOWN · NOTHING OF THIS SERIES IS ON DISK YET', 'NOTHING ELSE IS QUEUED']
			]);
			const read = entries.map((e) => (e.id === 20 ? { ...e, readAt: 1 } : e));
			expect(both(() => confirmLines(read, [21], 0).lines.at(-1))).toEqual([
				'CAPÍTULOS LIDOS SEM ARQUIVO FICAM DE FORA',
				'READ CHAPTERS WITH NO FILE ARE LEFT OUT'
			]);
			expect(states.size).toBe(30);
		});

		it('what is under way, at one and many', () => {
			const one = chapterStates(entries, urls, chapters, [
				item(12, 'QUEUED'),
				item(13, 'DOWNLOADING'),
				item(14, 'ERROR')
			]);
			expect(both(() => underWay(downloadCounts(entries, one)))).toEqual([
				'1 BAIXANDO · 1 NA FILA · 1 FALHOU · CAP. 14 FALHOU',
				'1 DOWNLOADING · 1 QUEUED · 1 FAILED · CH. 14 FAILED'
			]);
			const many = chapterStates(entries, urls, chapters, [item(14, 'ERROR'), item(15, 'ERROR')]);
			expect(both(() => fileQueueMeta(downloadCounts(entries, many)))).toEqual([
				['2 FALHARAM'],
				['2 FAILED']
			]);
			const nothing = chapterStates(entries, urls, chapters, []);
			expect(both(() => underWay(downloadCounts(entries, nothing)))).toEqual([
				'NADA NA FILA',
				'NOTHING QUEUED'
			]);
		});

		it('the queue’s spans, chapters and episodes', () => {
			const spans = () =>
				queueView(
					[
						item(1, 'QUEUED'),
						item(1200, 'QUEUED'),
						item(3, 'QUEUED', { key: 'aniyomi:2:/a', mangaId: 9 })
					],
					() => ({ id: 1, title: 't', hidden: false, cover: null, hue: 0 }),
					true
				).groups.map((g) => g.span);
			expect(both(spans)).toEqual([
				['CAP. 1 – 1200', 'EP. 3'],
				['CH. 1 – 1200', 'EP. 3']
			]);
			expect(both(() => count(2316))).toEqual(['2.316', '2,316']);
		});

		it('the ADDED band, at one and many', () => {
			expect(both(() => addedDetail(1, null))).toEqual([
				'1 CAPÍTULO · NENHUM BAIXADO',
				'1 CHAPTER · NONE DOWNLOADED'
			]);
			expect(both(() => addedDetail(1200, '10'))).toEqual([
				'1.200 CAPÍTULOS · 10 BAIXANDO',
				'1,200 CHAPTERS · 10 DOWNLOADING'
			]);
			expect(both(() => addedDetail(2, 'down', true))).toEqual([
				'2 EPISÓDIOS · FORA DA FILA · O DOWNLOAD NÃO RESPONDE',
				'2 EPISODES · NOT QUEUED · DOWNLOADING ISN’T ANSWERING'
			]);
		});

		it('a preview’s DOWNLOAD row and its question', () => {
			expect(both(() => previewDownload(143))).toEqual([
				{
					a: '143 capítulos não lidos, não baixados',
					b: 'ADICIONA À SUA BIBLIOTECA ANTES · PERGUNTA',
					cells: [
						{ label: 'PRIMEIROS 10', which: 'next', acc: true },
						{ label: 'TODOS 143', which: 'all', acc: false }
					]
				},
				{
					a: '143 unread chapters not downloaded',
					b: 'ADDS IT TO YOUR LIBRARY FIRST · IT ASKS',
					cells: [
						{ label: 'FIRST 10', which: 'next', acc: true },
						{ label: 'ALL 143', which: 'all', acc: false }
					]
				}
			]);
			expect(both(() => previewDownload(1, true).a)).toEqual([
				'1 episódio não visto, não baixado',
				'1 unwatched episode not downloaded'
			]);
			expect(both(() => previewDownload(1).cells[0].label)).toEqual(['PRIMEIRO 1', 'FIRST 1']);
			expect(both(() => previewDownload(0, true).a)).toEqual([
				'Nada não visto para baixar',
				'Nothing unwatched to download'
			]);
			expect(both(() => previewDownload(3, false, false, true).b)).toEqual([
				'○ OFFLINE · BAIXAR PRECISA DA INTERNET',
				'○ OFFLINE · DOWNLOADING NEEDS THE INTERNET'
			]);
			expect(both(() => previewConfirm('Lone Ascent', 143, 'next'))).toEqual([
				{
					title: 'BAIXAR ADICIONA À SUA BIBLIOTECA',
					lines: [
						'LONE ASCENT VAI PARA A SUA BIBLIOTECA, ONDE OS DOWNLOADS FICAM.',
						'DEPOIS, OS PRIMEIROS 10 CAPÍTULOS NÃO LIDOS SÃO BAIXADOS.',
						'DESFAZER, NA PÁGINA DELA, A TIRA DE NOVO, ATÉ UM SER BAIXADO.'
					],
					confirm: 'ADICIONAR E BAIXAR'
				},
				{
					title: 'DOWNLOADING ADDS IT TO YOUR LIBRARY',
					lines: [
						'LONE ASCENT GOES INTO YOUR LIBRARY, WHERE DOWNLOADS ARE KEPT.',
						'THEN ITS FIRST 10 UNREAD CHAPTERS DOWNLOAD.',
						'UNDO ON ITS PAGE TAKES IT OUT AGAIN, UNTIL ONE HAS DOWNLOADED.'
					],
					confirm: 'ADD AND DOWNLOAD'
				}
			]);
			expect(both(() => previewConfirm('x', 1, 'next', true).lines[1])).toEqual([
				'DEPOIS, 1 EPISÓDIO NÃO VISTO É BAIXADO.',
				'THEN ITS FIRST 1 UNWATCHED EPISODE DOWNLOAD.'
			]);
			expect(both(() => previewConfirm('x', 1200, 'all', true).lines[1])).toEqual([
				'DEPOIS, TODOS OS 1.200 EPISÓDIOS NÃO VISTOS SÃO BAIXADOS.',
				'THEN ALL 1,200 UNWATCHED EPISODES DOWNLOAD.'
			]);
		});

		it('the series’ DOWNLOAD row: counts, cells, FOLLOW and the engine down', () => {
			const states = chapterStates(entries, urls, chapters, [item(14, 'ERROR')]);
			expect(both(() => downloadRow(entries, { kind: 'ok', states }, true, clock))).toEqual([
				{
					a: '20 capítulos não lidos, não baixados',
					b: '1 FALHOU · CAP. 14 FALHOU',
					cells: [
						{ label: 'PRÓXIMOS 10', which: 'next', acc: true, dim: false },
						{ label: 'TODOS 19', which: 'all', acc: false, dim: false }
					]
				},
				{
					a: '20 unread chapters not downloaded',
					b: '1 FAILED · CH. 14 FAILED',
					cells: [
						{ label: 'NEXT 10', which: 'next', acc: true, dim: false },
						{ label: 'ALL 19', which: 'all', acc: false, dim: false }
					]
				}
			]);
			const all = entries.map((e) => ({ ...e, available: true }));
			const done = chapterStates(all, urls, chapters, []);
			const follow = { on: true, checked: 1 };
			expect(
				both(() =>
					downloadRow(all, { kind: 'ok', states: done }, true, clock, follow, () => '2 H', EPISODES)
				)
			).toEqual([
				{
					a: 'Todo episódio não visto baixado ou a caminho',
					b: 'SEGUINDO · EPISÓDIOS NOVOS SÃO BAIXADOS ASSIM QUE SAEM · VERIFICADO 2 H',
					cells: [{ label: 'SEGUINDO ✓', which: 'unfollow', acc: true, dim: false }]
				},
				{
					a: 'Every unwatched episode downloaded or on its way',
					b: 'FOLLOWING · NEW EPISODES DOWNLOAD AS THEY APPEAR · CHECKED 2 H',
					cells: [{ label: 'FOLLOWING ✓', which: 'unfollow', acc: true, dim: false }]
				}
			]);
			expect(
				both(
					() =>
						downloadRow(entries, { kind: 'ok', states }, true, clock, {
							on: false,
							checked: null
						}).cells.at(-1)?.label
				)
			).toEqual(['SEGUIR', 'FOLLOW']);
			expect(both(() => downloadRow(all, { kind: 'down', since: 0 }, true, clock).a)).toEqual([
				'Todo capítulo não lido baixado',
				'Every unread chapter downloaded'
			]);
			const [pt, en] = both(() => downloadRow(entries, { kind: 'down', since: 0 }, true, clock).b);
			expect(pt).toMatch(/ · DESDE 14:02$/);
			expect(en).toMatch(/ · SINCE 14:02$/);
			expect(
				both(() =>
					downloadRow(entries.slice(25), { kind: 'down', since: 0 }, true, clock).cells.map(
						(c) => c.label
					)
				)
			).toEqual([['PRÓXIMOS 5'], ['NEXT 5']]);
		});

		it('the search’s KIND band names every kind, read per call', () => {
			expect(both(() => KINDS.map(kindTab))).toEqual([
				['MANGÁ', 'MANHWA', 'DOUJINS', 'NOVELS', 'ANIME', 'FILMES', 'SÉRIES DE TV'],
				['MANGA', 'MANHWA', 'DOUJINS', 'NOVELS', 'ANIME', 'MOVIES', 'SHOWS']
			]);
			expect(both(() => KIND_TAB.movie)).toEqual(['FILMES', 'MOVIES']);
			expect(both(() => ({ ...KIND_TAB }).show)).toEqual(['SÉRIES DE TV', 'SHOWS']);
		});
	});
}

describe('sizes and days in the reader’s language', () => {
	/** Says `fn` in Portuguese, then in English. */
	const both = <T>(fn: () => T): { pt: T; en: T } => {
		overwriteGetLocale(() => 'pt-BR');
		const pt = fn();
		overwriteGetLocale(() => 'en');
		return { pt, en: fn() };
	};

	it('a size keeps toFixed’s digits and writes the language’s decimal separator', () => {
		const sizes = [0, 999, 1000, 1150, 1550, 15_000, 99_950, 100_000, 1_500_000, 2.34e9, 5e12];
		const { pt, en } = both(() => sizes.map((n) => bytes(n)));
		// toFixed's digits, a round number said as one ("1 KB", never "1.0 KB"),
		// and the unit chosen after rounding (99,950 B is "100 KB").
		expect(en).toEqual([
			'',
			'999 B',
			'1 KB',
			'1.1 KB',
			'1.6 KB',
			'15 KB',
			'100 KB',
			'100 KB',
			'1.5 MB',
			'2.3 GB',
			'5 TB'
		]);
		expect(pt).toEqual(en.map((s) => s.replace('.', ',')));
		// toFixed's rounding, not Intl's: 1.15 is stored a little under it.
		expect(both(() => decimal(1.15, 1))).toEqual({ pt: '1,1', en: '1.1' });
	});

	it('a count said short is cut, never rounded, with the language’s separator and its own unit', () => {
		const counts = [0, 812, 999, 1000, 1290, 2000, 12_345, 999_999, 1e6, 2_500_000, 12_345_678];
		const { pt, en } = both(() => counts.map((n) => countShort(n)));
		// One decimal under 10 and none from it, a trailing zero dropped (2K,
		// never 2.0K), and cut: 1,290 is 1.2K and 999,999 is 999K.
		expect(en).toEqual(['0', '812', '999', '1K', '1.2K', '2K', '12K', '999K', '1M', '2.5M', '12M']);
		expect(pt).toEqual([
			'0',
			'812',
			'999',
			'1 MIL',
			'1,2 MIL',
			'2 MIL',
			'12 MIL',
			'999 MIL',
			'1 MI',
			'2,5 MI',
			'12 MI'
		]);
		// A plain space before the unit, as a size has one, never Intl's no-break one.
		expect(pt.join('')).not.toMatch(/\u00a0/);
	});

	it('a count is the language’s at every copy that made its own', () => {
		expect(both(() => labelCount(1234))).toEqual({ pt: '1.234', en: '1,234' });
		expect(both(() => downloadsCount(2316))).toEqual({ pt: '2.316', en: '2,316' });
		expect(both(() => previewN(1234))).toEqual({ pt: '1.234', en: '1,234' });
		expect(both(() => unitsLabel({ chapter: 1470, volume: 1 }))).toEqual({
			pt: '1 VOLUME · 1.470 CHAPTERS',
			en: '1 VOLUME · 1,470 CHAPTERS'
		});
		const remote = {
			status: 'reading',
			progress: { type: 'chapter', number: '12', of: 1200 },
			rating: null,
			favourite: false
		};
		expect(both(() => remoteLine(remote))).toEqual({
			pt: 'READING · CH. 12 OF 1.200',
			en: 'READING · CH. 12 OF 1,200'
		});
	});

	it('a film’s day and the filters’ SINCE read their month in the language', () => {
		const now = Date.UTC(2026, 5, 1);
		expect(both(() => dayWords('2026-09-03', now))).toEqual({ pt: '3 SET', en: '3 SEP' });
		expect(both(() => dayWords('2025-12-31', now))).toEqual({
			pt: '31 DEZ 2025',
			en: '31 DEC 2025'
		});
		expect(both(() => dayWords('2026-02-28', now))).toEqual({ pt: '28 FEV', en: '28 FEB' });
		const since = (added: string) => filterWords({ ...NO_FILTERS, added }).at(-1);
		expect(both(() => since('2026-09-03'))).toEqual({ pt: 'DESDE 3 SET', en: 'SINCE 3 SEP' });
	});
});

{
	describe('SEARCH in Portuguese', () => {
		const made = (members: number) => ({
			made: { work: { name: 'Lantern Street' }, members: Array.from({ length: members }) }
		});
		const added = (facts: number) => ({
			addedWork: { workId: 7, name: 'Lantern Street', facts: Array.from({ length: facts }) }
		});

		it('GROUP into a Work’s band, made: one and many', () => {
			overwriteGetLocale(() => 'pt-BR');
			expect(workBand(made(1))).toMatchObject({
				title: 'LANTERN STREET É UMA OBRA',
				detail: '1 SÉRIE · CADA UMA FICA COMO ESTÁ',
				kind: 'create'
			});
			expect(workBand(made(3)).detail).toBe('3 SÉRIES · CADA UMA FICA COMO ESTÁ');
			overwriteGetLocale(() => 'en');
			expect(workBand(made(1))).toMatchObject({
				title: 'LANTERN STREET IS A WORK',
				detail: '1 SERIES · EACH KEEPS ITS OWN',
				kind: 'create'
			});
			expect(workBand(made(3)).detail).toBe('3 SERIES · EACH KEEPS ITS OWN');
		});

		it('GROUP into a Work’s band, added to: one and many', () => {
			overwriteGetLocale(() => 'pt-BR');
			expect(workBand(added(1))).toMatchObject({
				title: 'ADICIONADO A LANTERN STREET',
				detail: '1 SÉRIE · NO FIM DA SEQUÊNCIA',
				kind: 'add'
			});
			expect(workBand(added(2)).detail).toBe('2 SÉRIES · NO FIM DA SEQUÊNCIA');
			overwriteGetLocale(() => 'en');
			expect(workBand(added(1))).toMatchObject({
				title: 'ADDED TO LANTERN STREET',
				detail: '1 SERIES · AT THE END OF THE RUN',
				kind: 'add'
			});
			expect(workBand(added(2)).detail).toBe('2 SERIES · AT THE END OF THE RUN');
		});

		it('a count past a thousand is the language’s own number', () => {
			overwriteGetLocale(() => 'pt-BR');
			expect(workBand(added(1200)).detail).toBe('1.200 SÉRIES · NO FIM DA SEQUÊNCIA');
			overwriteGetLocale(() => 'en');
			expect(workBand(added(1200)).detail).toBe('1,200 SERIES · AT THE END OF THE RUN');
		});
	});
}

{
	/** The same call in Portuguese, then in English. */
	const both = <T>(fn: () => T): { pt: T; en: T } => {
		overwriteGetLocale(() => 'pt-BR');
		const pt = fn();
		overwriteGetLocale(() => 'en');
		return { pt, en: fn() };
	};

	const card = (over: Partial<SeriesCard> = {}): SeriesCard => ({
		cover: null,
		id: 1,
		title: 'Lantern Street',
		kind: 'manga',
		rating: 0,
		favourite: false,
		hidden: false,
		newCount: 3,
		entryCount: 58,
		readCount: 41,
		hue: 30,
		indexed: true,
		addedAt: 0,
		...over
	});
	const item = (over: Partial<SeriesCard> = {}, entryLabel = 'Ch. 214'): ContinueItem => ({
		...card(over),
		entryLabel,
		lastReadAt: 0,
		resumeId: null
	});
	const f = (patch: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...patch });

	describe('LIBRARY in Portuguese', () => {
		it('groups a count and a percent the language’s way', () => {
			expect(both(() => labelCount(1284))).toEqual({ pt: '1.284', en: '1,284' });
			expect(both(() => percent(0.71))).toEqual({ pt: '71%', en: '71%' });
		});

		it('says a CONTINUE row’s kind, place and cache', () => {
			const row = item({ kind: 'manga', entryCount: 1243 });
			expect(both(() => continueSub(row))).toEqual({
				pt: 'MANGÁ · Ch. 214 de 1.243',
				en: 'MANGA · Ch. 214 of 1,243'
			});
			expect(both(() => continueSub(row, { cached: true }))).toEqual({
				pt: 'MANGÁ · Ch. 214 de 1.243 · EM CACHE',
				en: 'MANGA · Ch. 214 of 1,243 · CACHED'
			});
			expect(both(() => continueSub(row, { cached: false }))).toEqual({
				pt: 'MANGÁ · FORA DO CACHE',
				en: 'MANGA · NOT CACHED'
			});
		});

		it('says the sheet’s meta line, +1 NEW and +3 NEW', () => {
			expect(both(() => sheetMeta(card()))).toEqual({
				pt: 'MANGÁ · 58 CAP · 41 LIDOS · +3 NOVOS',
				en: 'MANGA · 58 CH · 41 READ · +3 NEW'
			});
			expect(both(() => sheetMeta(card({ newCount: 1 })))).toEqual({
				pt: 'MANGÁ · 58 CAP · 41 LIDOS · +1 NOVO',
				en: 'MANGA · 58 CH · 41 READ · +1 NEW'
			});
			expect(both(() => sheetMeta(card({ kind: 'anime', newCount: 0 })))).toEqual({
				pt: 'ANIME · 58 EP · 41 VISTOS',
				en: 'ANIME · 58 EP · 41 WATCHED'
			});
		});

		it('names every sort', () => {
			expect(both(() => SORTS.map(sortName))).toEqual({
				pt: [
					'ÚLTIMAS LIDAS',
					'ÚLTIMAS ADICIONADAS',
					'PROGRESSO',
					'TÍTULO',
					'NOTA',
					'NOTA PÚBLICA',
					'ALEATÓRIO'
				],
				en: [
					'RECENTLY READ',
					'RECENTLY ADDED',
					'PROGRESS',
					'TITLE',
					'RATING',
					'PUBLIC SCORE',
					'RANDOM'
				]
			});
		});

		it('says the filters in words for the section label', () => {
			const all = f({
				kind: 'movie',
				min: 8,
				fav: 0,
				form: 'oneoff',
				lang: 'ja',
				added: '2026-08-01',
				dl: 0,
				followed: true,
				progress: 'unread',
				hidden: true
			});
			expect(both(() => filterWords(all))).toEqual({
				pt: [
					'FILMES',
					'NOTA 4+',
					'NÃO FAV',
					'AVULSOS',
					'JA',
					'DESDE 1 AGO',
					'NÃO BAIXADAS',
					'SEGUIDAS',
					'NÃO LIDAS',
					'OCULTAS'
				],
				en: [
					'MOVIES',
					'RATED 4+',
					'NOT FAV',
					'ONE-OFF',
					'JA',
					'SINCE 1 AUG',
					'NOT DOWNLOADED',
					'FOLLOWED',
					'UNREAD',
					'HIDDEN'
				]
			});
			expect(
				both(() =>
					filterWords(f({ unrated: true, fav: 1, form: 'series', dl: 1, progress: 'read' }))
				)
			).toEqual({
				pt: ['SEM NOTA', 'FAV', 'SÉRIES', 'BAIXADAS', 'LIDAS'],
				en: ['UNRATED', 'FAV', 'SERIES', 'DOWNLOADED', 'READ']
			});
		});

		it('draws the FILTER panel’s rows and choices', () => {
			const rows = () =>
				filterRows(NO_FILTERS, ['ja'], true, true, true, ['manga', 'show'], {
					kind: true,
					form: true
				}).map((r) => [r.label, ...r.choices.map((c) => c.label)]);
			expect(both(rows)).toEqual({
				pt: [
					['NOTA', 'QUALQUER', 'SEM NOTA', 'NO MÍNIMO'],
					['FAV', 'QUALQUER', 'FAV', 'NÃO FAV'],
					['FORMATO', 'QUALQUER', 'SÉRIES', 'AVULSOS'],
					['TIPO', 'QUALQUER', 'MANGÁ', 'SÉRIES'],
					['IDIOMA', 'QUALQUER', 'JA'],
					['DATA DE ENTRADA', 'QUALQUER'],
					['BAIXADAS', 'QUALQUER', 'SIM', 'NÃO'],
					['SEGUIDAS', 'QUALQUER', 'SÓ'],
					['LEITURA', 'QUALQUER', 'NÃO LIDAS', 'LIDAS'],
					['● OCULTAS', 'QUALQUER', 'SÓ']
				],
				en: [
					['RATING', 'ANY', 'UNRATED', 'AT LEAST'],
					['FAV', 'ANY', 'FAV', 'NOT FAV'],
					['FORM', 'ANY', 'SERIES', 'ONE-OFF'],
					['KIND', 'ANY', 'MANGA', 'SHOWS'],
					['LANGUAGE', 'ANY', 'JA'],
					['DATE ADDED', 'ANY'],
					['DOWNLOADED', 'ANY', 'YES', 'NO'],
					['FOLLOWED', 'ANY', 'ONLY'],
					['READING', 'ANY', 'UNREAD', 'READ'],
					['● HIDDEN', 'ANY', 'ONLY']
				]
			});
		});

		it('draws PUBLIC SCORE’s row and word, each catalogue on its own scale', () => {
			const row = () => {
				const r = filterRows(f({ publicMin: 70 }), [], false, false, true, [], {
					public: true
				}).find((x) => x.key === 'public')!;
				return [r.label, ...r.choices.map((c) => c.label)];
			};
			expect(both(row)).toEqual({
				pt: ['NOTA PÚBLICA', 'QUALQUER', '60% · 6', '70% · 7', '80% · 8', '90% · 9'],
				en: ['PUBLIC SCORE', 'ANY', '60% · 6', '70% · 7', '80% · 8', '90% · 9']
			});
			// The brands are names, untranslated, as on the series screen.
			expect(both(() => filterWords(f({ publicMin: 80, fav: 0 })))).toEqual({
				pt: ['ANILIST 80%+ · TMDB 8+', 'NÃO FAV'],
				en: ['ANILIST 80%+ · TMDB 8+', 'NOT FAV']
			});
		});
	});
}

describe('a waiting save’s band and a clip’s refusals in Portuguese', () => {
	it('names a list’s status and a setting that wait in the reader’s language', async () => {
		const items = new Map<string, OutboxItem>();
		useOutboxStore({
			all: async () => [...items.values()],
			get: async (k) => items.get(k),
			put: async (i) => void items.set(i.key, structuredClone(i)),
			remove: async (k) => void items.delete(k)
		});
		try {
			await queueSave('tracking:5:all', '/series/5?/tracking', { form: { status: 'reading' } }, {});
			await queueSave(
				'setting:anime.audio',
				'/settings?/set',
				{ form: { id: 'anime.audio', v: '"ja"' } },
				{}
			);
			overwriteGetLocale(() => 'pt-BR');
			await saves.reread();
			const what = (k: string) => saves.bands.find((b) => b.key === k)?.what;
			expect(what('tracking:5:all')).toBe('STATUS DA LISTA NÃO SALVO');
			expect(what('setting:anime.audio')).toBe('CONFIGURAÇÃO NÃO SALVA');
		} finally {
			items.clear();
			await saves.reread();
		}
	});

	it('counts the settings refused, and reads a clip’s failure and refusal when drawn', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(m.save_settings_refused({ count: 1, n: num(1), reason: 'X' })).toBe(
			'1 CONFIGURAÇÃO NÃO SALVA · X'
		);
		expect(m.save_settings_refused({ count: 1200, n: num(1200), reason: 'X' })).toBe(
			'1.200 CONFIGURAÇÕES NÃO SALVAS · X'
		);
		expect([CLIP_WHY.stream, CLIP_WHY.disk, CLIP_WHY.file, CLIP_WHY.gone]).toEqual([
			'O STREAM PAROU DE RESPONDER',
			'SEM ESPAÇO NO DISCO',
			'NÃO DEU PARA LER O ARQUIVO',
			'O EPISÓDIO SUMIU'
		]);
		expect([400, 403, 404, 409, 501].map((s) => CLIP_REFUSED[s])).toEqual([
			'ESSE TRECHO NÃO PODE SER GUARDADO',
			'O ANÔNIMO NÃO GUARDA CLIPES',
			'O EPISÓDIO SUMIU',
			'NÃO GUARDADO AQUI',
			'NÃO NESTE CELULAR'
		]);
		// The same tables, read again in English: nothing was kept from the first read.
		overwriteGetLocale(() => 'en');
		expect(CLIP_REFUSED[400]).toBe("THAT RANGE CAN'T BE KEPT");
		expect(CLIP_WHY.gone).toBe('THE EPISODE IS GONE');
		expect(m.save_settings_refused({ count: 2, n: num(2), reason: 'X' })).toBe(
			'2 SETTINGS NOT SAVED · X'
		);
	});
});

describe('the series screen’s LISTS and DETAILS in Portuguese', () => {
	const NOW = Date.UTC(2026, 10, 4, 12, 0);
	const reading = { status: 'reading' as const, progress: 214, score: 9 };
	const fact = (service: 'anilist' | 'mal', o: Partial<TrackFacts> = {}): TrackFacts => ({
		service,
		signedIn: true,
		linked: true,
		state: reading,
		waiting: null,
		sentAt: NOW - 12 * 60_000,
		...o
	});
	const link = (linked: LinkState['linked']): LinkState => ({
		linked,
		decision: null,
		candidates: 0,
		searched: true,
		queued: false,
		hidden: false,
		cover: { a: '', b: '' }
	});
	const input = (o: Partial<ListsInput>): ListsInput => ({
		seriesId: 7,
		kind: 'manhwa',
		link: null,
		tracking: null,
		ranobe: null,
		seasons: null,
		neverTracked: false,
		expanded: false,
		offline: false,
		privacy: {},
		now: NOW,
		linksHref: '/links',
		settingsHref: '/settings',
		...o
	});
	const sent = () =>
		input({
			link: link({
				anilistId: 1,
				malId: 2,
				title: 'A Made-Up Tower',
				via: 'list',
				ids: 'ANILIST 1 · MAL 2',
				resolving: false,
				coverOnly: false,
				wrongKind: false,
				kind: 'manhwa',
				format: 'MANGA',
				country: null,
				year: null
			}),
			tracking: {
				facts: [fact('anilist'), fact('mal')],
				hidden: false,
				neverTracked: false,
				coverOnly: false,
				catalogueTracks: true,
				links: []
			}
		});

	it('says what was sent from the line itself, never from its English words', () => {
		expect(sentWord(listsRow(sent()))).toBe('SENT CH. 214');
		overwriteGetLocale(() => 'pt-BR');
		expect(sentWord(listsRow(sent()))).toBe('ENVIADO CAP. 214');
	});

	it('reads Ranobe’s SENT in the reader’s language from the line’s own `sent`', () => {
		const ranobe = (facts: Partial<RanobeFacts> = {}): RanobeSeries => ({
			configured: true,
			hidden: false,
			link: {
				work: 'W7',
				title: 'A Made-Up Lantern',
				href: 'https://ranobe.example/works/7',
				meta: 'RANOBE W7 · BY VOLUME'
			},
			unlinkedMeta: '',
			facts: {
				configured: true,
				hidden: false,
				linked: true,
				suggested: false,
				edition: true,
				comic: false,
				counted: false,
				suggestionRefused: false,
				lang: 'en',
				remote: {
					status: 'reading',
					progress: { type: 'volume', number: '5', of: 6 },
					rating: 8,
					favourite: false
				},
				sentAt: NOW - 12 * 60_000,
				failed: null,
				half: null,
				...facts
			}
		});
		const novel = (facts: Partial<RanobeFacts> = {}, offline = false) =>
			sentWord(listsRow(input({ kind: 'novel', ranobe: ranobe(facts), offline })));
		const words = () => [
			novel(),
			novel({ sentAt: NOW }),
			novel({}, true),
			novel({ failed: { unit: 'e1:volume:6', error: 'RANOBE DID NOT ANSWER', at: NOW } })
		];
		expect(words()).toEqual(['SENT VOL. 5', 'SENT VOL. 5', '', '']);
		overwriteGetLocale(() => 'pt-BR');
		expect(words()).toEqual(['ENVIADO VOL. 5', 'ENVIADO VOL. 5', '', '']);
	});

	/** An anime's season: watching EP. 8 of 24, sent, on AniList alone. */
	const seasonOf = (n: number, o: Partial<SeasonTrack> = {}): SeasonTrack => ({
		season: n,
		from: 1,
		to: 24,
		count: 24,
		aired: 24,
		watched: 8,
		part: 1,
		parts: [{ part: 1, from: 1, to: 24 }],
		link: null,
		facts: [
			{
				...fact('anilist', { state: { status: 'reading', progress: 8, score: 8 } }),
				part: 1,
				of: 24
			}
		],
		other: null,
		waits: null,
		hidden: false,
		coverOnly: false,
		wrongKind: false,
		...o
	});
	const rowOf = (n: number, o: Partial<SeasonRow> = {}): SeasonRow => ({
		season: n,
		from: 1,
		to: 24,
		count: 24,
		aired: 24,
		watched: 8,
		link: {
			anilistId: 100 + n,
			malId: null,
			title: `A Made-Up Show ${n}`,
			via: 'review',
			format: 'TV',
			episodes: 24,
			year: 2024,
			resolvedAt: NOW
		},
		parts: [],
		candidates: 0,
		searched: true,
		queued: false,
		decision: null,
		searchTitle: 'A Made-Up Show',
		...o
	});
	const show = (tracks: SeasonTrack[]) =>
		input({
			kind: 'anime',
			link: link({
				anilistId: 101,
				malId: null,
				title: 'A Made-Up Show',
				via: 'review',
				ids: 'ANILIST 101',
				resolving: false,
				coverOnly: false,
				wrongKind: false,
				kind: 'anime',
				format: 'TV',
				country: null,
				year: null
			}),
			seasons: tracks.map((t) => rowOf(t.season)),
			tracking: {
				facts: [],
				hidden: false,
				neverTracked: false,
				coverOnly: false,
				catalogueTracks: true,
				links: [],
				openSeason: tracks[0].season,
				seasons: tracks
			}
		});
	const linesOf = (i: ListsInput) =>
		(listsRow(i)?.items ?? []).flatMap((x) => (x.type === 'line' ? [x.line] : []));
	/** A season in two parts: part 2 being watched, part 1 done (or not), on its own line or AniList's. */
	const twoParts = (other: SeasonTrack['other'], seasons = 2) =>
		show([
			seasonOf(1, { part: 2, other }),
			...Array.from({ length: seasons - 1 }, (_, k) => seasonOf(k + 2))
		]);

	it('says a list’s status in the reader’s language: a comic’s line, a season’s, a season’s other part', () => {
		const said = () => ({
			comic: linesOf(sent())[0].states[0].l,
			season: linesOf(show([seasonOf(1), seasonOf(2)]))[0].states[0].l,
			done: linesOf(twoParts({ part: 1, state: 'completed', progress: 24, of: 24 }))[0].states[0],
			partway: linesOf(twoParts({ part: 1, state: 'reading', progress: 5, of: 12 }))[0].states[0].r,
			oneSeason: linesOf(twoParts({ part: 1, state: 'completed', progress: 24, of: 24 }, 1))[0]
				.states[0].r
		});
		expect(said()).toEqual({
			comic: 'READING · CH. 214 · 9',
			season: 'WATCHING · EP. 8 OF 24 · 8',
			done: {
				l: 'PART 2 · WATCHING · EP. 8 OF 24 · 8',
				r: 'PART 1 COMPLETED',
				quiet: false,
				alert: false
			},
			partway: 'PART 1 WATCHING 5 OF 12',
			oneSeason: 'PART 1 COMPLETED'
		});
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual({
			comic: 'LENDO · CAP. 214 · 9',
			season: 'ASSISTINDO · EP. 8 DE 24 · 8',
			done: {
				l: 'PARTE 2 · ASSISTINDO · EP. 8 DE 24 · 8',
				r: 'PARTE 1 COMPLETO',
				quiet: false,
				alert: false
			},
			partway: 'PARTE 1 ASSISTINDO 5 DE 12',
			oneSeason: 'PARTE 1 COMPLETO'
		});
	});

	it('says a season tab’s word in the reader’s language, and COMPLETED by the status', () => {
		const tab = (t: SeasonTrack | null, row = rowOf(1)) => seasonTabWord(t, row);
		const state = (status: TrackFacts['state']) =>
			seasonOf(1, { facts: [{ ...fact('anilist', { state: status }), part: 1, of: 24 }] });
		const words = () => [
			// Completed with its progress: the status, not EP. 24 / 24.
			tab(state({ status: 'completed', progress: 24, score: null })),
			tab(state({ status: 'completed', progress: 0, score: null })),
			tab(state({ status: 'reading', progress: 8, score: 8 })),
			tab(state({ status: 'reading', progress: 0, score: null })),
			tab(state({ status: 'planning', progress: 0, score: null })),
			tab(state({ status: 'dropped', progress: 3, score: null })),
			tab(state(null)),
			tab(null),
			tab(seasonOf(1), rowOf(1, { link: null }))
		];
		expect(words()).toEqual([
			'COMPLETED',
			'COMPLETED',
			'EP. 8 / 24',
			'WATCHING',
			'PLANNING',
			'EP. 3 / 24',
			'NOT LISTED',
			'NOT LISTED',
			'NOT LINKED'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(words()).toEqual([
			'COMPLETO',
			'COMPLETO',
			'EP. 8 / 24',
			'ASSISTINDO',
			'PLANEJANDO',
			'EP. 3 / 24',
			'FORA DA LISTA',
			'FORA DA LISTA',
			'NÃO VINCULADA'
		]);
	});

	it('marks a list not linked, and counts the marks, in Portuguese', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(listsMarks(listsRow(input({ link: link(null) })))).toEqual([
			{ tag: 'ANILIST', text: 'ANILIST SEM LINK · NADA É ENVIADO' }
		]);
		const marks = [
			{ tag: 'MAL', text: 'x' },
			{ tag: 'ANILIST', text: 'y' }
		];
		expect(detailsLine({ names: [], marks, quiet: [], running: null }).state).toBe(
			'2 PARA VER · MAL · ANILIST'
		);
	});
});

describe('a merged show’s SOURCE row in Portuguese', () => {
	const line = (o: Partial<ShowSeasonLine>): ShowSeasonLine => ({
		number: 1,
		seriesId: 3,
		title: 'Season One',
		source: 'A Source',
		listed: '28 EP. LISTED',
		n: 28,
		of: null,
		followed: false,
		...o
	});
	const out = line({ listed: '2 OF 12 OUT', n: 2, of: 12 });

	it('says what a season lists in English, byte for byte', () => {
		expect(listedWords(line({}))).toBe('28 EP. LISTED');
		expect(listedWords(out)).toBe('2 OF 12 OUT');
		expect(seasonOut(out)).toBe(true);
		expect(seasonOut(line({}))).toBe(false);
	});

	it('says a count of 1,000 or more with its separator in English too, and a kept copy as it was', () => {
		// A count is num() in an English line too (doc/I18N.md); the server's
		// English `listed`, what a copy kept before the counts draws, says 1200.
		expect(listedWords(line({ n: 1200, listed: '1200 EP. LISTED' }))).toBe('1,200 EP. LISTED');
		expect(listedWords(line({ n: 999, listed: '999 EP. LISTED' }))).toBe('999 EP. LISTED');
		const kept = line({ listed: '1200 EP. LISTED', n: undefined, of: undefined });
		expect(listedWords(kept)).toBe('1200 EP. LISTED');
	});

	it('says it in Portuguese from the counts', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(listedWords(line({}))).toBe('28 EP. LISTADOS');
		expect(listedWords(out)).toBe('2 DE 12 LANÇADOS');
		expect(listedWords(line({ n: 1200, listed: '1200 EP. LISTED' }))).toBe('1.200 EP. LISTADOS');
	});

	it('draws a copy kept before the counts as its English', () => {
		overwriteGetLocale(() => 'pt-BR');
		const old = { ...out, n: undefined, of: undefined };
		expect(listedWords(old)).toBe('2 OF 12 OUT');
		expect(seasonOut(old)).toBe(true);
	});
});

// Each message a screen shares with another route is a module of its own, and
// SvelteKit names every module a page needs in its `link` header: translating
// the readers pushed that header past the 16 KB a Node client reads. The hook
// moves the preloads into the page's <head> instead (src/hooks.server.ts).
describe('a page’s modulepreloads, which the message modules multiply', async () => {
	const { modulepreloadTags, preloadsInHead } = await import('../src/hooks.server');
	const header = [
		'<./_app/immutable/entry/start.A1.js>; rel="modulepreload"; nopush',
		'<./_app/immutable/assets/0.B2.css>; rel="preload"; as="style"; nopush',
		'<./_app/immutable/chunks/a&b"c.C3.js>; rel="modulepreload"; nopush'
	].join(', ');
	const page = (parts: string[], type = 'text/html') =>
		new Response(
			new ReadableStream({
				start(c) {
					for (const p of parts) c.enqueue(new TextEncoder().encode(p));
					c.close();
				}
			}),
			{ headers: { link: header, 'content-type': type, 'content-length': '99' } }
		);

	it('says each modulepreload entry as a tag, escaped, and leaves the style preloads out', () => {
		expect(modulepreloadTags(header)).toBe(
			'<link rel="modulepreload" href="./_app/immutable/entry/start.A1.js">\n\t\t' +
				'<link rel="modulepreload" href="./_app/immutable/chunks/a&amp;b&quot;c.C3.js">'
		);
		expect(modulepreloadTags('<x.css>; rel="preload"; as="style"')).toBe('');
	});

	it('drops the header and puts the tags before </head>, even split across chunks, the rest as it came', async () => {
		const out = preloadsInHead(
			page(['<html><head><title>t</title></he', 'ad><body>a', 'b</body>'])
		);
		expect(out.headers.get('link')).toBeNull();
		expect(out.headers.get('content-length')).toBeNull();
		const html = await out.text();
		expect(html).toBe(
			'<html><head><title>t</title>' + modulepreloadTags(header) + '\n\t</head><body>ab</body>'
		);
		expect(html.match(/rel="modulepreload"/g)).toHaveLength(2);
	});

	it('keeps a character split across chunks whole, before </head> and after it', async () => {
		// "Livro é bom" with 'é' (two bytes) cut between chunks: once inside the
		// held head, once in the body after the tags are placed.
		const bytes = new TextEncoder().encode('<head>é</head><p>Livro é bom</p>');
		const cut = (at: number[]) =>
			new Response(
				new ReadableStream({
					start(c) {
						let from = 0;
						for (const to of [...at, bytes.length]) {
							c.enqueue(bytes.slice(from, to));
							from = to;
						}
						c.close();
					}
				}),
				{ headers: { link: header, 'content-type': 'text/html' } }
			);
		const inBody = bytes.indexOf(0xc3, 14) + 1;
		const html = await preloadsInHead(cut([7, inBody])).text();
		expect(html).toBe(`<head>é${modulepreloadTags(header)}\n\t</head><p>Livro é bom</p>`);
		expect(html).not.toContain('\ufffd');
	});

	it('leaves alone what is not a page, and a page with no head goes as it came', async () => {
		const json = page(['{}'], 'application/json');
		expect(preloadsInHead(json)).toBe(json);
		const plain = new Response('<p>', { headers: { 'content-type': 'text/html' } });
		expect(preloadsInHead(plain)).toBe(plain);
		expect(await preloadsInHead(page(['<p>no head</p>'])).text()).toBe('<p>no head</p>');
	});
});

describe('a sentence said once', () => {
	const en = JSON.parse(
		readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8')
	) as Record<string, unknown>;
	const pt = JSON.parse(
		readFileSync(new URL('../messages/pt-BR.json', import.meta.url), 'utf8')
	) as Record<string, unknown>;

	/**
	 * Two keys whose one English is said in two Portuguese on purpose, each with
	 * its reason. Only grammar earns a place here: the word agrees with what it
	 * is said of, which English does not mark.
	 */
	const AGREES: Record<string, string> = {
		'cloud_done_copied = folder_meta_copy':
			'COPIADO of what a service’s scan read (its sibling LIDO DA NUVEM), COPIADA of the folder, a pasta (its siblings GUARDADA, ESCOLHIDA)'
	};

	/** Every pair of keys with one English of four words or more and two Portuguese. */
	const clashes = () => {
		const byEnglish = new Map<string, string[]>();
		for (const k of Object.keys(en)) {
			const words = en[k];
			if (typeof words !== 'string' || words.split(/\s+/).length < 4) continue;
			byEnglish.set(words, [...(byEnglish.get(words) ?? []), k]);
		}
		return [...byEnglish.values()].flatMap((keys) =>
			keys.flatMap((k, i) =>
				keys
					.slice(i + 1)
					.filter((o) => JSON.stringify(pt[o]) !== JSON.stringify(pt[k]))
					.map((o) => [k, o].sort().join(' = '))
			)
		);
	};

	it('no message repeats another message’s English in other Portuguese', () => {
		// A word on its own may differ by what it agrees with (LIDO, LIDA); a
		// sentence of four words or more that reads the same in English is the
		// same thing said, and two Portuguese versions of it are a slip. Reuse
		// the first key instead of making another.
		expect(clashes().filter((c) => !Object.hasOwn(AGREES, c))).toEqual([]);
	});

	it('allows only pairs that still differ, so an allowance cannot outlive its reason', () => {
		expect(clashes().filter((c) => Object.hasOwn(AGREES, c))).toEqual(Object.keys(AGREES));
	});
});

/** A chapter, or with `o` a book, an episode or a film's one entry. */
const entry = (number: number, o: Partial<SeriesEntry> = {}): SeriesEntry => ({
	id: 500 + number,
	number,
	label: `Ch. ${number}`,
	title: '',
	readAt: null,
	lastPosition: null,
	lastOpenedAt: null,
	pageCount: 20,
	file: `${number}.cbz`,
	bytes: 1_000_000,
	rating: 0,
	favourite: false,
	addedAt: number,
	coverPage: null,
	available: true,
	locator: '',
	matter: '',
	lastOffset: null,
	volume: '',
	originSource: '',
	tags: [],
	...o
});

describe('CONTINUE’s words in Portuguese', () => {
	const read = { readAt: 1, lastOpenedAt: 1 };
	const at = (page: number) => ({ lastPosition: page - 1, lastOpenedAt: 9 });
	const manga = (...entries: SeriesEntry[]) => ({ kind: 'manga' as const, entries });
	const doujin = (...entries: SeriesEntry[]) => ({ kind: 'doujin' as const, entries });
	const step = (s: { kind: 'manga' | 'doujin' | 'novel'; entries: SeriesEntry[] }) => {
		const a = continueAction(s);
		return [a.label, a.meta, a.short];
	};
	const episode = (n: number, o: Partial<SeriesEntry> = {}, durationS: number | null = 1440) =>
		entry(n, {
			available: false,
			episode: { durationS, season: 2, number: n, note: '', thumb: '', endingAt: null },
			...o
		});
	const cta = (o: Partial<Parameters<typeof continueCta>[0]>) =>
		continueCta({
			action: { label: 'X', meta: '', short: '', entry: null },
			editions: null,
			outline: false,
			anime: false,
			readOnline: false,
			notYet: [],
			...o
		});

	it('says them in English, byte for byte', () => {
		expect(step(manga(entry(1), entry(2)))).toEqual(['START', 'CH. 1', 'CH. 1']);
		expect(step(manga(entry(1, read), entry(2, at(5))))).toEqual([
			'CONTINUE',
			'CH. 2 · P. 5 OF 20',
			'CH. 2'
		]);
		expect(step(manga(entry(1, read))).slice(0, 2)).toEqual(['READ AGAIN', 'CH. 1']);
		expect(step(doujin(entry(1), entry(2), entry(3)))).toEqual(['START', 'BOOK 1', 'BOOK 1']);
		expect(step(doujin(entry(1, read), entry(2, at(5)), entry(3)))).toEqual([
			'CONTINUE',
			'BOOK 2 · P. 5 OF 20',
			'BOOK 2'
		]);
		expect(step(doujin(entry(1, read), entry(2, read)))).toEqual(['READ AGAIN', '2 BOOKS', '']);
		expect(step(doujin(entry(1)))).toEqual(['READ', '20 PAGES', '']);
		expect(step(doujin(entry(1, at(5))))).toEqual(['READ FROM P. 5', '20 PAGES', 'P. 5']);
		expect(step(doujin(entry(1, read)))).toEqual(['READ AGAIN', '20 PAGES', '']);
		const vol = (n: number, v: string, o: Partial<SeriesEntry> = {}) =>
			entry(n, { volume: v, file: `${v}.epub`, ...o });
		expect(
			step({ kind: 'novel', entries: [vol(1, 'A', read), vol(2, 'B', read), vol(3, 'B', at(4))] })
		).toEqual(['CONTINUE', 'VOL. 2 · CH. 2 · 20%', 'VOL. 2 · CH. 2']);
		expect(cta({ outline: true })).toMatchObject({ label: 'CONTINUE', short: 'CONTINUE' });
		const book = { entryId: 7, base: true, rows: [] };
		expect(cta({ editions: { editions: [book], opens: 7, at: 11, read: false } }).label).toBe(
			'READ FROM P. 12'
		);
		const off = { label: 'START', meta: '', short: '', entry: { id: 3, available: false } };
		expect(cta({ action: off, notYet: [3] }).short).toBe('NOT READ YET');
		expect(cta({ action: off }).short).toBe('NO FILE');
		expect(animeContinue([episode(1, read), episode(2, read)]).label).toBe('WATCH AGAIN');
		expect(animeContinue([episode(1), episode(2)])).toMatchObject({
			label: 'START',
			meta: 'S2 · EP. 1 · STREAMS',
			short: 'S2 EP. 1'
		});
		expect(
			animeContinue([episode(1, read), episode(2, { lastPosition: 600, lastOpenedAt: 9 })])
		).toMatchObject({
			label: 'CONTINUE',
			meta: 'S2 · EP. 2 · 14:00 LEFT',
			short: 'S2 EP. 2 · 14:00 LEFT'
		});
		const now = Date.UTC(2026, 10, 12);
		const film = (o: Partial<SeriesEntry> = {}) =>
			entry(1, {
				available: false,
				episode: {
					durationS: 118 * 60,
					season: null,
					number: null,
					note: '',
					thumb: '',
					endingAt: null
				},
				...o
			});
		expect(filmAction([film()], 118, now)).toMatchObject({ label: 'PLAY', meta: '1 H 58' });
		expect(filmAction([film({ lastPosition: 76 * 60 })], 118, now)).toMatchObject({
			label: 'CONTINUE · 42 MIN LEFT',
			meta: '1 H 16 OF 1 H 58',
			short: '42 MIN LEFT'
		});
		expect(
			filmAction([film({ readAt: new Date(2026, 10, 3, 20).getTime() })], 118, now)
		).toMatchObject({ label: 'WATCH AGAIN', meta: 'WATCHED 3 NOV' });
		expect(filmAction([], 118, now).label).toBe('PLAY');
	});

	it('says them in Portuguese, the producers’ and continueCta’s own', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(step(manga(entry(1), entry(2)))).toEqual(['COMEÇAR', 'CH. 1', 'CH. 1']);
		expect(step(manga(entry(1, read), entry(2, at(5))))).toEqual([
			'CONTINUAR',
			'CH. 2 · P. 5 DE 20',
			'CH. 2'
		]);
		expect(step(manga(entry(1, read))).slice(0, 2)).toEqual(['LER DE NOVO', 'CH. 1']);
		expect(step(doujin(entry(1), entry(2), entry(3)))).toEqual(['COMEÇAR', 'LIVRO 1', 'LIVRO 1']);
		expect(step(doujin(entry(1, read), entry(2, at(5)), entry(3)))).toEqual([
			'CONTINUAR',
			'LIVRO 2 · P. 5 DE 20',
			'LIVRO 2'
		]);
		expect(step(doujin(entry(1, read), entry(2, read)))).toEqual(['LER DE NOVO', '2 LIVROS', '']);
		expect(step(doujin(entry(1)))).toEqual(['LER', '20 PÁGINAS', '']);
		expect(step(doujin(entry(1, at(5))))).toEqual(['LER DA P. 5', '20 PÁGINAS', 'P. 5']);
		expect(step(doujin(entry(1, read)))).toEqual(['LER DE NOVO', '20 PÁGINAS', '']);
		// A count of 1,000 or more takes the language's separator (num()).
		expect(step(doujin(entry(1, { ...at(1200), pageCount: 1500 })))).toEqual([
			'LER DA P. 1.200',
			'1.500 PÁGINAS',
			'P. 1.200'
		]);
		const vol = (n: number, v: string, o: Partial<SeriesEntry> = {}) =>
			entry(n, { volume: v, file: `${v}.epub`, ...o });
		expect(
			step({ kind: 'novel', entries: [vol(1, 'A', read), vol(2, 'B', read), vol(3, 'B', at(4))] })
		).toEqual(['CONTINUAR', 'VOL. 2 · CAP. 2 · 20%', 'VOL. 2 · CAP. 2']);
		expect(cta({ outline: true })).toMatchObject({ label: 'CONTINUAR', short: 'CONTINUAR' });
		const book = { entryId: 7, base: true, rows: [] };
		expect(cta({ editions: { editions: [book], opens: 7, at: 11, read: false } }).label).toBe(
			'LER DA P. 12'
		);
		const off = { label: 'COMEÇAR', meta: '', short: '', entry: { id: 3, available: false } };
		expect(cta({ action: off, notYet: [3] }).short).toBe('AINDA NÃO LIDO');
		expect(cta({ action: off }).short).toBe('SEM ARQUIVO');
		expect(animeContinue([episode(1, read), episode(2, read)]).label).toBe('VER DE NOVO');
		expect(animeContinue([episode(1), episode(2)])).toMatchObject({
			label: 'COMEÇAR',
			meta: 'T2 · EP. 1 · POR STREAMING',
			short: 'T2 EP. 1'
		});
		expect(
			animeContinue([episode(1, read), episode(2, { lastPosition: 600, lastOpenedAt: 9 })])
		).toMatchObject({
			label: 'CONTINUAR',
			meta: 'T2 · EP. 2 · FALTAM 14:00',
			short: 'T2 EP. 2 · FALTAM 14:00'
		});
		const now = Date.UTC(2026, 10, 12);
		const film = (o: Partial<SeriesEntry> = {}) =>
			entry(1, {
				available: false,
				episode: {
					durationS: 118 * 60,
					season: null,
					number: null,
					note: '',
					thumb: '',
					endingAt: null
				},
				...o
			});
		expect(filmAction([film()], 118, now)).toMatchObject({ label: 'TOCAR', meta: '1 H 58' });
		expect(filmAction([film({ lastPosition: 76 * 60 })], 118, now)).toMatchObject({
			label: 'CONTINUAR · FALTAM 42 MIN',
			meta: '1 H 16 DE 1 H 58',
			short: 'FALTAM 42 MIN'
		});
		expect(
			filmAction([film({ readAt: new Date(2026, 10, 3, 20).getTime() })], 118, now)
		).toMatchObject({ label: 'VER DE NOVO', meta: 'VISTO 3 NOV', short: 'VISTO 3 NOV' });
		expect(filmAction([], 118, now).label).toBe('TOCAR');
	});
});

describe('the FILE row’s words in Portuguese', () => {
	const gone = (n: number, o: Partial<SeriesEntry> = {}) => entry(n, { available: false, ...o });
	const folder = (n: number) => entry(n, { file: '' });

	it('says them in English, byte for byte', () => {
		expect(fileMeta([entry(1), entry(2)])).toBe('2 CBZ · 2 MB');
		expect(fileMeta([gone(1), gone(2)], ['3 QUEUED'])).toBe('NOT DOWNLOADED · 3 QUEUED');
		expect(fileMeta([entry(1), gone(2), gone(3)])).toBe('1 OF 3 DOWNLOADED · 1 CBZ · 1 MB');
		expect(fileMeta([folder(1)])).toBe('1 FOLDER · 1 MB');
		expect(fileMeta([folder(1), folder(2)])).toBe('2 FOLDERS · 2 MB');
		expect(
			fileMeta([entry(1, { originSource: 'Asura' }), entry(2, { originSource: 'Bato' }), entry(3)])
		).toBe('2 FROM ASURA AND BATO · 3 CBZ · 3 MB');
		expect(fileMeta([entry(1, { originSource: 'Asura' })])).toBe('1 FROM ASURA · 1 CBZ · 1 MB');
		expect(entriesLine([entry(1), entry(2)])).toBe('2 ENTRIES · 2 CBZ · 2 MB');
	});

	it('says them in Portuguese, and a count of 1,000 or more with its separator', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(fileMeta([entry(1), entry(2)])).toBe('2 CBZ · 2 MB');
		expect(fileMeta([gone(1), gone(2)], ['3 NA FILA'])).toBe('NÃO BAIXADO · 3 NA FILA');
		expect(fileMeta([entry(1), gone(2), gone(3)])).toBe('1 DE 3 BAIXADOS · 1 CBZ · 1 MB');
		expect(fileMeta([folder(1)])).toBe('1 PASTA · 1 MB');
		expect(fileMeta([folder(1), folder(2)])).toBe('2 PASTAS · 2 MB');
		expect(
			fileMeta([entry(1, { originSource: 'Asura' }), entry(2, { originSource: 'Bato' }), entry(3)])
		).toBe('2 DE ASURA E BATO · 3 CBZ · 3 MB');
		expect(entriesLine([entry(1), entry(2)])).toBe('2 ITENS · 2 CBZ · 2 MB');
		const many = Array.from({ length: 1200 }, (_, i) => entry(i + 1, { bytes: 1000 }));
		expect(fileMeta(many)).toBe('1.200 CBZ · 1,2 MB');
		expect(fileMeta([...many, gone(1201)])).toBe('1.200 DE 1.201 BAIXADOS · 1.200 CBZ · 1,2 MB');
	});
});

describe('the OCR row’s words in Portuguese', () => {
	const place = (p: Partial<OcrPlace> = {}): OcrPlace => ({
		reads: true,
		language: 'japanese',
		done: 41,
		total: 58,
		ahead: 0,
		next: 'CH. 42',
		failed: 0,
		running: true,
		notText: 0,
		...p
	});

	it('says them in English, byte for byte', () => {
		expect(ocrLines(place({ reads: false }))).toMatchObject({
			a: 'NOT DETECTED AS JAPANESE',
			b: 'OCR MAKES THE PAGES LOOKUP-READY'
		});
		expect(ocrLines(place({ reads: false, language: 'english' })).a).toBe(
			'NOT DETECTED AS ENGLISH'
		);
		expect(ocrLines(place({ total: 0 })).a).toBe('NO CHAPTERS DOWNLOADED');
		expect(ocrLines(place({ ahead: null, failed: 3, running: false }))).toMatchObject({
			a: '41 OF 58 CHAPTERS',
			b: "3 DIDN'T READ · TRIED AGAIN IN A WEEK"
		});
		expect(ocrLines(place({ ahead: 2 }))).toMatchObject({
			a: '41 OF 58 CHAPTERS · QUEUED',
			b: 'WAITING FOR 2 SERIES ON THE WORKSTATION'
		});
		expect(ocrLines(place({})).b).toBe('RUNNING ON THE WORKSTATION · CH. 42 NEXT');
		expect(ocrLines(place({ running: false })).b).toBe('NEXT ON THE WORKSTATION · EVERY HALF HOUR');
	});

	it('says them in Portuguese, but the sentences that name the workstation', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(ocrLines(place({ reads: false }))).toMatchObject({
			a: 'NÃO DETECTADA COMO JAPONÊS',
			b: 'O OCR DEIXA AS PÁGINAS PRONTAS PARA CONSULTA'
		});
		expect(ocrLines(place({ reads: false, language: 'english' })).a).toBe(
			'NÃO DETECTADA COMO INGLÊS'
		);
		// A language the table doesn't know is drawn as the library names it.
		expect(ocrLines(place({ reads: false, language: 'klingon' })).a).toBe(
			'NÃO DETECTADA COMO KLINGON'
		);
		expect(ocrLines(place({ total: 0 })).a).toBe('NENHUM CAPÍTULO BAIXADO');
		expect(ocrLines(place({ ahead: null, failed: 3, running: false }))).toMatchObject({
			a: '41 DE 58 CAPÍTULOS',
			b: '3 NÃO FORAM LIDOS · NOVA TENTATIVA EM UMA SEMANA'
		});
		expect(ocrLines(place({ ahead: null, failed: 1, running: false })).b).toBe(
			'1 NÃO FOI LIDO · NOVA TENTATIVA EM UMA SEMANA'
		);
		expect(ocrLines(place({ done: 1, total: 1200, ahead: 2 }))).toMatchObject({
			a: '1 DE 1.200 CAPÍTULOS · NA FILA',
			b: 'WAITING FOR 2 SERIES ON THE WORKSTATION'
		});
		// The workstation's sentences stay English (tests/web/words.spec.ts); the next
		// chapter's piece is the reader's language, and CH. 42 is the queue's, as it comes.
		expect(ocrLines(place({})).b).toBe('RUNNING ON THE WORKSTATION · CH. 42 A SEGUIR');
		expect(ocrLines(place({ running: false })).b).toBe('NEXT ON THE WORKSTATION · EVERY HALF HOUR');
	});
});

describe('the series’ meta line, a chapter’s title and a volume’s head in Portuguese', () => {
	const meta = (kind: Kind, entries: SeriesEntry[], status = 'ongoing', source = 'Mihon') =>
		seriesMeta({ kind, source, status, entries });
	const books = [entry(1), entry(2), entry(3)];

	it('says them in English, byte for byte', () => {
		expect(meta('manhwa', [entry(1)])).toBe('MANHWA · MIHON · ONGOING');
		expect(meta('manga', [entry(1)], 'completed')).toBe('MANGA · MIHON · COMPLETED');
		expect(meta('manga', [entry(1)], 'hiatus')).toBe('MANGA · MIHON · HIATUS');
		expect(meta('manga', [entry(1)], 'cancelled')).toBe('MANGA · MIHON · CANCELLED');
		expect(meta('manga', [entry(1)], 'licensed')).toBe('MANGA · MIHON · LICENSED');
		expect(meta('novel', [entry(1)], 'completed', 'epub')).toBe('WEB NOVEL · EPUB · COMPLETED');
		expect(meta('doujin', books, '', 'hentoid')).toBe('DOUJIN SERIES · 3 BOOKS');
		expect(meta('doujin', [entry(1)], '', 'hentoid')).toBe('DOUJIN · HENTOID · 1 BOOK');
		expect(meta('anime', [entry(1)], '', '')).toBe('ANIME');
		expect(entryTitle(entry(388, { title: 'Ashes at Veyne' }), 'manga')).toBe(
			'Chapter 388 - Ashes at Veyne'
		);
		expect(entryTitle(entry(12.5), 'manga')).toBe('Chapter 12.5');
		expect(entryTitle(entry(212, { title: 'The Commission' }), 'novel')).toBe(
			'212 — The Commission'
		);
		expect(volumeMeta({ chapters: 1, read: 0 })).toBe('1 CHAPTER');
		expect(volumeMeta({ chapters: 11, read: 4 })).toBe('11 CHAPTERS · 4 READ');
	});

	it('says them in Portuguese: the kind as kindName says it, the source as it is', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(meta('manhwa', [entry(1)])).toBe('MANHWA · MIHON · EM ANDAMENTO');
		expect(meta('manga', [entry(1)], 'completed')).toBe('MANGÁ · MIHON · CONCLUÍDA');
		expect(meta('manga', [entry(1)], 'Hiatus')).toBe('MANGÁ · MIHON · EM HIATO');
		expect(meta('manga', [entry(1)], 'cancelled')).toBe('MANGÁ · MIHON · CANCELADA');
		// A status none of the words is the source's own, drawn as it gave it.
		expect(meta('manga', [entry(1)], 'licensed')).toBe('MANGÁ · MIHON · LICENSED');
		expect(meta('novel', [entry(1)], 'completed', 'epub')).toBe('WEB NOVEL · EPUB · CONCLUÍDA');
		expect(meta('doujin', books, '', 'hentoid')).toBe('SÉRIE DE DOUJINS · 3 LIVROS');
		expect(meta('doujin', [entry(1)], '', 'hentoid')).toBe('DOUJIN · HENTOID · 1 LIVRO');
		expect(meta('movie', [entry(1)], '', '')).toBe(kindName('movie'));
		expect(entryTitle(entry(388, { title: 'Ashes at Veyne' }), 'manga')).toBe(
			'Capítulo 388 - Ashes at Veyne'
		);
		expect(entryTitle(entry(12.5), 'manga')).toBe('Capítulo 12.5');
		expect(volumeMeta({ chapters: 1, read: 0 })).toBe('1 CAPÍTULO');
		expect(volumeMeta({ chapters: 1200, read: 1 })).toBe('1.200 CAPÍTULOS · 1 LIDO');
		expect(volumeMeta({ chapters: 11, read: 4 })).toBe('11 CAPÍTULOS · 4 LIDOS');
	});
});

describe('the COVER row, a link’s source and a list’s status in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const cover = (o: Partial<CoverFacts> = {}): CoverFacts => ({
		key: '',
		url: false,
		urlFailed: false,
		downloaded: 1,
		kind: 'manga',
		linkCover: false,
		...o
	});
	const both = (f: CoverFacts) => {
		const l = coverLines(f);
		return [l.a, l.b];
	};
	const VIAS = ['mihon', 'list', 'exact', 'review', 'relations', 'pasted', 'other'];

	it('says them in English byte for byte', () => {
		expect(both(cover())).toEqual(['NONE', '']);
		expect(both(cover({ kind: 'novel' }))).toEqual(['NONE', 'THE EPUB HAS NO IMAGE']);
		expect(both(cover({ downloaded: 0, url: true, urlFailed: true }))).toEqual([
			'NONE',
			'MIHON’S COVER URL IS DEAD · NOTHING DOWNLOADED'
		]);
		expect(both(cover({ kind: 'anime', urlFailed: true, downloaded: 0 }))).toEqual([
			'NONE',
			'ITS SOURCE’S COVER IS DEAD · NOTHING DOWNLOADED'
		]);
		expect(both(cover({ key: 'link:tmdb:1', kind: 'movie' }))).toEqual(['FROM THE TMDB LINK', '']);
		expect(both(cover({ key: 'link:anilist:1' }))).toEqual(['FROM THE ANILIST LINK', '']);
		expect(both(cover({ key: 'chosen:a', linkCover: true }))).toEqual([
			'CHOSEN BY HAND',
			'COMES BEFORE THE LINK’S'
		]);
		expect(both(cover({ key: 'book:1' }))).toEqual(['ITS FIRST BOOK’S', '']);
		expect(both(cover({ key: 'edition:1' }))).toEqual(['THE OPENING EDITION’S', '']);
		expect(both(cover({ key: 'file:a' }))).toEqual(['FROM THE FILES', '']);
		expect(both(cover({ key: 'epub:a' }))).toEqual(['THE EPUB’S OWN', '']);
		expect(both(cover({ key: 'url:a' }))).toEqual(['FROM MIHON’S COVER URL', '']);
		expect(both(cover({ key: 'url:a', kind: 'show' }))).toEqual(['FROM THE SOURCE’S COVER', '']);
		expect(both(cover({ key: 'page:1', pageOf: 'CH. 1' }))).toEqual(['FIRST PAGE OF CH. 1', '']);
		expect(both(cover({ key: 'page:1', linkCover: true }))).toEqual([
			'FIRST PAGE OF THE FIRST CHAPTER',
			'THE LINK’S COVER DIDN’T LOAD'
		]);
		expect(both(cover({ drawn: true }))).toEqual(['KEPT UNTIL ITS SOURCE IS ASKED', '']);
		expect(VIAS.map((v) => viaLabel(v, false))).toEqual([
			'FROM MIHON’S MAL TRACKER',
			'FROM YOUR ANILIST LIST',
			'THE SAME TITLE ON ANILIST',
			'CHOSEN IN THE REVIEW',
			'FROM ANILIST’S RELATIONS',
			'PASTED',
			''
		]);
		// An anime's tracker can only have come from Aniyomi's backup.
		expect(VIAS.map((v) => viaLabel(v, true))).toEqual([
			'FROM ANIYOMI’S MAL TRACKER',
			'FROM YOUR ANILIST LIST',
			'THE SAME TITLE ON ANILIST',
			'CHOSEN IN THE REVIEW',
			'FROM ANILIST’S RELATIONS',
			'PASTED',
			''
		]);
		expect(STATUSES.map((s) => statusWord(s))).toEqual([
			'READING',
			'PLANNING',
			'ON HOLD',
			'COMPLETED',
			'DROPPED'
		]);
		expect(statusWord('reading', true)).toBe('WATCHING');
		expect(statusWord('completed', true)).toBe('COMPLETED');
	});

	it('says them in Portuguese, with an entry’s label as it is', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(both(cover())).toEqual(['NENHUMA', '']);
		expect(both(cover({ kind: 'novel' }))).toEqual(['NENHUMA', 'O EPUB NÃO TEM IMAGEM']);
		expect(both(cover({ downloaded: 0, url: true, urlFailed: true }))).toEqual([
			'NENHUMA',
			'O URL DE CAPA DO MIHON NÃO CARREGA · NADA BAIXADO'
		]);
		expect(both(cover({ kind: 'anime', urlFailed: true, downloaded: 0 }))).toEqual([
			'NENHUMA',
			'A CAPA DA FONTE NÃO CARREGA · NADA BAIXADO'
		]);
		expect(both(cover({ key: 'link:tmdb:1', kind: 'movie' }))).toEqual(['DO VÍNCULO DO TMDB', '']);
		expect(both(cover({ key: 'link:anilist:1' }))).toEqual(['DO VÍNCULO DO ANILIST', '']);
		expect(both(cover({ key: 'chosen:a', linkCover: true }))).toEqual([
			'ESCOLHIDA À MÃO',
			'VEM ANTES DA DO VÍNCULO'
		]);
		expect(both(cover({ key: 'book:1' }))).toEqual(['A DO PRIMEIRO LIVRO', '']);
		expect(both(cover({ key: 'edition:1' }))).toEqual(['A DA EDIÇÃO DE ABERTURA', '']);
		expect(both(cover({ key: 'file:a' }))).toEqual(['DOS ARQUIVOS', '']);
		expect(both(cover({ key: 'epub:a' }))).toEqual(['A DO PRÓPRIO EPUB', '']);
		expect(both(cover({ key: 'url:a' }))).toEqual(['DO URL DE CAPA DO MIHON', '']);
		expect(both(cover({ key: 'url:a', kind: 'show' }))).toEqual(['DA CAPA DA FONTE', '']);
		expect(both(cover({ key: 'page:1', pageOf: 'CH. 1' }))).toEqual([
			'PRIMEIRA PÁGINA DE CH. 1',
			''
		]);
		expect(both(cover({ key: 'page:1', linkCover: true }))).toEqual([
			'PRIMEIRA PÁGINA DO PRIMEIRO CAPÍTULO',
			'A CAPA DO VÍNCULO NÃO CARREGOU'
		]);
		expect(both(cover({ drawn: true }))).toEqual(['MANTIDA ATÉ A FONTE SER CONSULTADA', '']);
		expect(VIAS.map((v) => viaLabel(v, false))).toEqual([
			'DO RASTREADOR MAL DO MIHON',
			'DA SUA LISTA DO ANILIST',
			'O MESMO TÍTULO NO ANILIST',
			'ESCOLHIDO NA REVISÃO',
			'DAS RELAÇÕES DO ANILIST',
			'COLADO',
			''
		]);
		expect(VIAS.map((v) => viaLabel(v, true))).toEqual([
			'DO RASTREADOR MAL DO ANIYOMI',
			'DA SUA LISTA DO ANILIST',
			'O MESMO TÍTULO NO ANILIST',
			'ESCOLHIDO NA REVISÃO',
			'DAS RELAÇÕES DO ANILIST',
			'COLADO',
			''
		]);
		expect(STATUSES.map((s) => statusWord(s))).toEqual([
			'LENDO',
			'PLANEJANDO',
			'PAUSADO',
			'COMPLETO',
			'ABANDONADO'
		]);
		expect(statusWord('reading', true)).toBe('ASSISTINDO');
		expect(statusWord('dropped', true)).toBe('ABANDONADO');
	});
});

describe('an import result’s 03: the files that came in, by unit, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	it('says one unit when one came in, and none for several or none', () => {
		expect(m.import_result_files_of({ n: '0', unit: 'EPISODE' })).toBe('0 EPISODE FILES CAME IN');
		expect(m.import_result_files({ n: '0' })).toBe('0 FILES CAME IN');
		overwriteGetLocale(() => 'pt-BR');
		expect(m.import_result_files_of({ n: '0', unit: 'EPISÓDIO' })).toBe(
			'0 ARQUIVOS DE EPISÓDIO CHEGARAM'
		);
		expect(m.import_result_files({ n: '0' })).toBe('0 ARQUIVOS CHEGARAM');
	});
});

{
	// The kind switch's plan reads the database; the blocks above set it to memory,
	// said again so this block stands alone. Nothing is on disk: no folder, no move.
	process.env.DATABASE_PATH = ':memory:';
	const { getDb } = await import('$lib/server/db');
	const { planKindSwitch, switchKind } = await import('$lib/server/kind-switch');
	const db = getDb();
	const library = join(process.cwd(), 'temp', 'i18n-domain-switch');
	const root = Number(
		db.prepare(`INSERT INTO roots (name, path) VALUES ('Switch', '/i18n-domain-switch')`).run()
			.lastInsertRowid
	);
	let made = 0;
	/** A video of `n` entries, the first `watched` of them watched. */
	function video(kind: Kind, n: number, watched = 0): number {
		made += 1;
		const id = Number(
			db
				.prepare(
					`INSERT INTO series (root_id, title, kind, added_at, origin_key) VALUES (?, ?, ?, 0, ?)`
				)
				.run(root, `Switch ${made}`, kind, `aniyomi:7:/i18n-switch/${made}`).lastInsertRowid
		);
		for (let p = 1; p <= n; p++)
			db.prepare(
				`INSERT INTO entries (series_id, position, label, added_at, source_url, read_at) VALUES (?, ?, ?, 0, ?, ?)`
			).run(id, p, `Ep. ${p}`, `/i18n-switch/${made}/${p}`, p <= watched ? 1 : null);
		return id;
	}
	const queue = (id: number, state: 'queued' | 'downloading', pages = 0, done = 0) =>
		db
			.prepare(
				`INSERT INTO download_queue (entry_id, series_id, position, state, pages, done_pages, queued_at)
				SELECT id, series_id, position, ?, ?, ?, 0 FROM entries WHERE series_id = ? ORDER BY position LIMIT 1`
			)
			.run(state, pages, done, id);
	const anilist = (id: number) =>
		db
			.prepare(
				`INSERT INTO series_links (series_id, anilist_id, mal_id, via, linked_at) VALUES (?, 11, 12, 'exact', 1)`
			)
			.run(id);
	const seasonLinks = (id: number, n: number) => {
		for (let s = 1; s <= n; s++)
			db.prepare(
				`INSERT INTO series_season_links (series_id, season, part, anilist_id, via, linked_at) VALUES (?, ?, 1, ?, 'review', 1)`
			).run(id, s, 100 + s);
	};
	const tmdb = (id: number, media: 'movie' | 'tv', collection: number | null = null) =>
		db
			.prepare(
				`INSERT INTO series_tmdb_links (series_id, tmdb_id, media, via, collection_id, linked_at) VALUES (?, 5, ?, 'exact', ?, 1)`
			)
			.run(id, media, collection);
	const folders = (id: number, n: number) => {
		for (let s = 1; s <= n; s++)
			db.prepare(
				`INSERT INTO series_season_facts (series_id, season, origin_key, folder) VALUES (?, ?, ?, ?)`
			).run(id, s, `aniyomi:8:/${id}/${s}`, `Anime/Own ${id} ${s}`);
	};

	// An anime of two episodes, one watched, linked on AniList and Ranobe, a file on its way.
	const linked = video('anime', 2, 1);
	anilist(linked);
	db.prepare(
		`INSERT INTO ranobe_links (series_id, work, lang, via, linked_at) VALUES (?, 'w', 'en', 'pasted', 1)`
	).run(linked);
	queue(linked, 'downloading', 4, 2);
	// A film in a TMDB collection, its file queued.
	const film = video('movie', 1);
	tmdb(film, 'movie', 9);
	queue(film, 'queued');
	// A show linked on TMDB, and an anime with a link for each of two seasons.
	const show = video('show', 1);
	tmdb(show, 'tv');
	const seasons = video('anime', 1);
	seasonLinks(seasons, 2);
	// Refused: grouped from three seasons, and seasons in folders of their own.
	const grouped = video('show', 1);
	db.prepare(`INSERT INTO season_merges (series_id, made_at, facts) VALUES (?, 1, ?)`).run(
		grouped,
		JSON.stringify({ order: [1, 2, 3] })
	);
	const oneFolder = video('anime', 1);
	folders(oneFolder, 1);
	const twoFolders = video('anime', 1);
	folders(twoFolders, 2);

	const plan = (id: number, to: Kind) => {
		const p = planKindSwitch(id, to, library, db, 'self');
		if (!p) throw new Error(`no plan for ${id} → ${to}`);
		return { refused: p.refused, busy: p.busy, changes: p.changes, stays: p.stays };
	};
	const said = () => ({
		toFilm: plan(linked, 'movie'),
		toShow: plan(linked, 'show'),
		film: plan(film, 'show'),
		show: plan(show, 'movie'),
		toAnime: plan(show, 'anime').changes,
		seasons: plan(seasons, 'show').changes[0],
		grouped: plan(grouped, 'anime').refused,
		oneFolder: plan(oneFolder, 'show').refused,
		twoFolders: plan(twoFolders, 'show').refused
	});

	describe('the kind switch’s plan in Portuguese', () => {
		afterEach(() => {
			overwriteGetLocale(() => 'en');
			vi.unstubAllEnvs();
		});
		// TMDB's key decides the last change: none here, one for the show's case.
		const keyed = (key: string) => {
			vi.stubEnv('TMDB_API_KEY', key);
			vi.stubEnv('TMDB_API_RC_TOKEN', '');
		};

		it('says it in English byte for byte', () => {
			keyed('');
			const s = said();
			expect(s.toFilm).toEqual({
				refused: 'ONE ENTRY · THIS HAS 2',
				busy: 'DOWNLOADING · 50%',
				changes: [
					'THE EPISODE BECOMES THE FILM',
					'LOSES ITS ANILIST LINK',
					'ANILIST AND MAL KEEP WHAT THEY HAVE, AND NOTHING MORE IS SENT TO THEM',
					'LOSES ITS RANOBE LINK',
					'TMDB HAS NO KEY HERE, SO IT HAS NO LINK YET'
				],
				stays: [
					'1 EPISODE WATCHED',
					'RATING AND FAV',
					'ITS NAMES',
					'SHELVES AND TAGS',
					'THE WORK IT IS IN',
					'THE SOURCE',
					'SKIP MARKS AND PICTURES'
				]
			});
			expect(s.film).toEqual({
				refused: null,
				busy: 'QUEUED',
				changes: [
					'THE FILM BECOMES EPISODE 1 OF A LIST',
					'ITS COLLECTION GOES',
					'TMDB IS ASKED AGAIN, AS A SHOW, AND ASKS YOU BEFORE IT LINKS'
				],
				stays: [
					'PROGRESS',
					'RATING AND FAV',
					'ITS NAMES',
					'SHELVES AND TAGS',
					'THE WORK IT IS IN',
					'THE SOURCE'
				]
			});
			expect(s.show.changes).toEqual([
				'THE EPISODE BECOMES THE FILM',
				'TMDB IS ASKED AGAIN, AS A MOVIE'
			]);
			expect(s.toAnime).toEqual([
				'LOSES ITS TMDB LINK',
				'ANILIST IS ASKED BY ITS TITLE, AND ASKS YOU BEFORE IT LINKS'
			]);
			expect(s.seasons).toBe('LOSES ITS ANILIST LINKS, ONE FOR EACH OF 2 SEASONS');
			expect(s.grouped).toBe('3 SEASONS GROUPED · UNGROUP FIRST');
			expect(s.oneFolder).toBe('A SEASON HAS A FOLDER OF ITS OWN');
			expect(s.twoFolders).toBe('2 SEASONS HAVE FOLDERS OF ITS OWN');
			keyed('k');
			expect(said().toShow.changes.at(-1)).toBe(
				'TMDB IS ASKED BY ITS TITLE, AND ASKS YOU BEFORE IT LINKS'
			);
		});

		it('says it in Portuguese, a catalogue’s name as it is', async () => {
			keyed('');
			overwriteGetLocale(() => 'pt-BR');
			const s = said();
			expect(s.toFilm).toEqual({
				refused: 'UMA ENTRADA · ESTA TEM 2',
				busy: 'BAIXANDO · 50%',
				changes: [
					'O EPISÓDIO VIRA O FILME',
					'PERDE O VÍNCULO DO ANILIST',
					'ANILIST E MAL FICAM COM O QUE TÊM, E NADA MAIS É ENVIADO A ELES',
					'PERDE O VÍNCULO DO RANOBE',
					'O TMDB NÃO TEM CHAVE AQUI, ENTÃO AINDA NÃO HÁ VÍNCULO'
				],
				stays: [
					'1 EPISÓDIO VISTO',
					'NOTA E FAV',
					'OS NOMES',
					'ESTANTES E TAGS',
					'A OBRA EM QUE ESTÁ',
					'A FONTE',
					'MARCAS DE PULO E IMAGENS'
				]
			});
			expect(s.film).toEqual({
				refused: null,
				busy: 'NA FILA',
				changes: [
					'O FILME VIRA O EPISÓDIO 1 DE UMA LISTA',
					'A COLEÇÃO SAI',
					'O TMDB É CONSULTADO DE NOVO, COMO SÉRIE DE TV, E PERGUNTA A VOCÊ ANTES DE VINCULAR'
				],
				stays: [
					'PROGRESSO',
					'NOTA E FAV',
					'OS NOMES',
					'ESTANTES E TAGS',
					'A OBRA EM QUE ESTÁ',
					'A FONTE'
				]
			});
			expect(s.show.changes).toEqual([
				'O EPISÓDIO VIRA O FILME',
				'O TMDB É CONSULTADO DE NOVO, COMO FILME'
			]);
			expect(s.toAnime).toEqual([
				'PERDE O VÍNCULO DO TMDB',
				'O ANILIST É CONSULTADO PELO TÍTULO, E PERGUNTA A VOCÊ ANTES DE VINCULAR'
			]);
			expect(s.seasons).toBe('PERDE OS VÍNCULOS DO ANILIST, UM PARA CADA UMA DAS 2 TEMPORADAS');
			expect(s.grouped).toBe('3 TEMPORADAS AGRUPADAS · DESAGRUPE ANTES');
			expect(s.oneFolder).toBe('UMA TEMPORADA TEM PASTA PRÓPRIA');
			expect(s.twoFolders).toBe('2 TEMPORADAS TÊM PASTAS PRÓPRIAS');
			keyed('k');
			expect(said().toShow.changes.at(-1)).toBe(
				'O TMDB É CONSULTADO PELO TÍTULO, E PERGUNTA A VOCÊ ANTES DE VINCULAR'
			);
			// A switch refused says so in an error's text, English as every error's is,
			// and nothing moves.
			await expect(switchKind(linked, 'movie', library, db, 0, 'self')).rejects.toThrow(
				/^ONE ENTRY · THIS HAS 2$/
			);
			await expect(switchKind(film, 'show', library, db, 0, 'self')).rejects.toThrow(
				/^the file is queued: it moves once it is here$/
			);
			expect(plan(film, 'show').busy).toBe('NA FILA');
		});
	});
}

describe('what surrounds a film or a show, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const NOW = Date.UTC(2026, 10, 12);
	const show = (seasons: [number, number, string | null][], title = 'Harbour Lights Season 2') =>
		showView({
			facts: {
				id: 1,
				inProduction: true,
				next: null,
				seasons: seasons.map(([season, episodes, airDate]) => ({
					season,
					episodes,
					airDate,
					name: `Season ${season}`
				}))
			},
			showName: 'Harbour Lights',
			seriesId: 2,
			seriesTitle: title,
			held: [{ seriesId: 1, title: 'Harbour Lights' }],
			declined: new Set(),
			now: NOW
		})!;
	const four = (): [number, number, string | null][] => [
		[1, 10, '2020-01-01'],
		[2, 8, '2024-01-01'],
		[3, 8, '2026-11-03'],
		[4, 1200, '2027-02-01']
	];
	const parts = (n: number): TmdbCollection => ({
		id: 1,
		name: 'The Long Ferry Collection',
		parts: Array.from({ length: n }, (_, i) => ({
			id: 11 + i,
			title: i ? `The Long Ferry: Part ${i + 1}` : 'The Long Ferry',
			year: 2020 + i,
			date: null
		}))
	});
	const held = (o: Record<number, Partial<HeldFilm>>) =>
		new Map(
			Object.entries(o).map(([id, h]) => [
				Number(id),
				{ seriesId: Number(id) * 10, watched: false, runtime: null, workId: null, ...h }
			])
		);
	const film = (
		n: number,
		thisId: number,
		h: Map<number, HeldFilm>,
		workId: number | null = null
	) => collectionView({ collection: parts(n), thisId, held: h, workId })!;
	const said = () => {
		const v = show(four());
		const parted = film(3, 11, held({ 12: { watched: true, runtime: 100 }, 13: {} }));
		const lone = film(3, 11, held({ 13: {} }));
		const work = film(3, 11, held({ 12: { workId: 5 }, 13: {} }), 5);
		const whole = film(3, 11, held({ 12: { workId: 5 }, 13: { workId: 5 } }), 5);
		const folded = film(8, 13, held({ 16: {} }));
		return {
			heads: v.heads.map((h) => h.head),
			row: [v.row.title, v.row.meta],
			band: [v.band?.title, v.band?.meta],
			all: show([
				[1, 10, '2020-01-01'],
				[2, 8, '2024-01-01']
			]).row.meta,
			parted:
				parted.mode === 'parts'
					? [
							parted.at,
							parted.foot.words,
							...parted.items.map((i) => (i.type === 'row' ? `${i.row.tag} | ${i.row.meta}` : ''))
						]
					: [],
			lone:
				lone.mode === 'parts'
					? [lone.foot.words, ...lone.items.map((i) => (i.type === 'row' ? i.row.meta : ''))]
					: [],
			work:
				work.mode === 'work'
					? [
							work.line,
							...work.facts.map((f) => `${f.title} | ${f.meta}`),
							work.rows[0].tag,
							work.rows[0].meta
						]
					: [],
			whole: whole.mode === 'work' ? whole.line : '',
			folds:
				folded.mode === 'parts'
					? folded.items.flatMap((i) => (i.type === 'fold' ? [i.words] : []))
					: []
		};
	};

	it('says it in English byte for byte', () => {
		const s = said();
		expect(s.heads).toEqual([
			'SEASON 1 · 10 EP',
			'SEASON 2 · 8 EP · THIS SERIES',
			'SEASON 3 · 8 EP · TMDB · FROM 3 NOV',
			'SEASON 4 · 1,200 EP · TMDB · FROM 1 FEB 2027'
		]);
		expect(s.row).toEqual(['2 of 4 in the library', 'TMDB LISTS 4 · S3, S4 NOT IN THE LIBRARY']);
		expect(s.band).toEqual([
			'SEASON 3 IS OUT · NOT IN YOUR LIBRARY',
			'TMDB · 8 EP · FROM 3 NOV · NO SERIES HOLDS IT'
		]);
		expect(s.all).toBe('TMDB LISTS 2 · ALL IN THE LIBRARY');
		expect(s.parted).toEqual([
			'PART 1 OF 3',
			'3 OF 3 IN THE LIBRARY · NOT A WORK',
			'PART 1 | THIS FILM · 2020',
			'PART 2 | 2021 · 1 H 40 · WATCHED',
			'PART 3 | 2022 · NOT WATCHED'
		]);
		expect(s.lone).toEqual([
			'2 OF 3 IN THE LIBRARY · NOT A WORK',
			'THIS FILM · 2020',
			'2021 · NOT IN THE LIBRARY',
			'2022 · NOT WATCHED'
		]);
		expect(s.work).toEqual([
			'THE LONG FERRY COLLECTION · 2 IN THE WORK',
			'PART 3 · PART 3 | IN THE LIBRARY · NOT IN THE WORK',
			'TMDB 1',
			'THIS FILM · 2020'
		]);
		expect(s.whole).toBe('THE LONG FERRY COLLECTION · ALL 3 IN THE WORK');
		expect(s.folds).toEqual(['↑ PART 1 · 1 NOT', '↓ PARTS 6 – 8 · 1 IN LIBRARY · 2 NOT']);
	});

	it('says it in Portuguese, a day as dayWords says it and a title as it is', () => {
		overwriteGetLocale(() => 'pt-BR');
		const s = said();
		const nov = dayWords('2026-11-03', NOW);
		expect(s.heads).toEqual([
			'TEMPORADA 1 · 10 EP',
			'TEMPORADA 2 · 8 EP · ESTA SÉRIE',
			`TEMPORADA 3 · 8 EP · TMDB · A PARTIR DE ${nov}`,
			`TEMPORADA 4 · 1.200 EP · TMDB · A PARTIR DE ${dayWords('2027-02-01', NOW)}`
		]);
		expect(s.row).toEqual(['2 de 4 na biblioteca', 'O TMDB LISTA 4 · T3, T4 FORA DA BIBLIOTECA']);
		expect(s.band).toEqual([
			'TEMPORADA 3 LANÇADA · FORA DA SUA BIBLIOTECA',
			`TMDB · 8 EP · A PARTIR DE ${nov} · NENHUMA SÉRIE A TEM`
		]);
		expect(s.all).toBe('O TMDB LISTA 2 · TODAS NA BIBLIOTECA');
		expect(s.parted).toEqual([
			'PARTE 1 DE 3',
			'3 DE 3 NA BIBLIOTECA · NÃO É UMA OBRA',
			'PARTE 1 | ESTE FILME · 2020',
			'PARTE 2 | 2021 · 1 H 40 · VISTO',
			'PARTE 3 | 2022 · NÃO VISTO'
		]);
		expect(s.lone).toEqual([
			'2 DE 3 NA BIBLIOTECA · NÃO É UMA OBRA',
			'ESTE FILME · 2020',
			'2021 · FORA DA BIBLIOTECA',
			'2022 · NÃO VISTO'
		]);
		expect(s.work).toEqual([
			'THE LONG FERRY COLLECTION · 2 NA OBRA',
			'PARTE 3 · PART 3 | NA BIBLIOTECA · FORA DA OBRA',
			'TMDB 1',
			'ESTE FILME · 2020'
		]);
		expect(s.whole).toBe('THE LONG FERRY COLLECTION · TODAS AS 3 NA OBRA');
		expect(s.folds).toEqual(['↑ PARTE 1 · 1 FORA', '↓ PARTES 6 – 8 · 1 NA BIBLIOTECA · 2 FORA']);
	});
});

describe('the public score’s words on the series screen, in both languages', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	/** Says `fn` in Portuguese, then in English. */
	const both = <T>(fn: () => T): { pt: T; en: T } => {
		overwriteGetLocale(() => 'pt-BR');
		const pt = fn();
		overwriteGetLocale(() => 'en');
		return { pt, en: fn() };
	};

	it('TMDB’s score takes the language’s decimal, and its votes a short count and the language’s word', () => {
		const tmdb = (score: number, votes: number) => both(() => tmdbScoreWords({ score, votes }));
		expect(tmdb(7, 12_345)).toEqual({ pt: 'TMDB 7,0 · 12 MIL VOTOS', en: 'TMDB 7.0 · 12K VOTES' });
		// The word agrees with the votes themselves, never with the short figure.
		expect(tmdb(7.812, 1_290)).toEqual({
			pt: 'TMDB 7,8 · 1,2 MIL VOTOS',
			en: 'TMDB 7.8 · 1.2K VOTES'
		});
		expect(tmdb(8, 2_000)).toEqual({ pt: 'TMDB 8,0 · 2 MIL VOTOS', en: 'TMDB 8.0 · 2K VOTES' });
		expect(tmdb(6.5, 999_999)).toEqual({
			pt: 'TMDB 6,5 · 999 MIL VOTOS',
			en: 'TMDB 6.5 · 999K VOTES'
		});
		expect(tmdb(6.5, 999)).toEqual({ pt: 'TMDB 6,5 · 999 VOTOS', en: 'TMDB 6.5 · 999 VOTES' });
		expect(tmdb(10, 1)).toEqual({ pt: 'TMDB 10,0 · 1 VOTO', en: 'TMDB 10.0 · 1 VOTE' });
		expect(tmdb(9, 2_500_000)).toEqual({
			pt: 'TMDB 9,0 · 2,5 MI VOTOS',
			en: 'TMDB 9.0 · 2.5M VOTES'
		});
		// toFixed's digits, as the library's PUBLIC SCORE reads the tenth.
		expect(tmdb(6.85, 10)).toEqual({ pt: 'TMDB 6,8 · 10 VOTOS', en: 'TMDB 6.8 · 10 VOTES' });
		for (const none of [null, {}, { score: 0, votes: 0 }, { score: 7, votes: 0 }])
			expect(both(() => tmdbScoreWords(none))).toEqual({ pt: '', en: '' });
	});

	it('AniList’s is a percent as labels.ts writes one, which reads alike in both', () => {
		expect(both(() => anilistScoreWords(84, 80))).toEqual({ pt: 'ANILIST 84%', en: 'ANILIST 84%' });
		expect(both(() => anilistScoreWords(null, 71))).toEqual({
			pt: 'ANILIST 71%',
			en: 'ANILIST 71%'
		});
		expect(both(() => anilistScoreWords(null, null))).toEqual({ pt: '', en: '' });
		// Every score AniList gives comes back as itself through the fraction.
		for (let n = 1; n <= 100; n++)
			expect(both(() => anilistScoreWords(n, null))).toEqual({
				pt: `ANILIST ${n}%`,
				en: `ANILIST ${n}%`
			});
	});
});

describe('the seasons around an anime and its other forms’ facts, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const node = (
		id: number,
		format: string,
		status: string | null,
		o: Partial<RelNode> = {}
	): RelNode => ({
		id,
		type: 'ANIME',
		format,
		status,
		episodes: null,
		year: null,
		title: { english: `Lantern ${id}`, romaji: null, native: null },
		edges: [],
		...o
	});
	const graph: RelGraph = {
		nodes: Object.fromEntries(
			[
				node(1, 'TV', 'FINISHED', { episodes: 12 }),
				node(2, 'TV', 'RELEASING', { episodes: 1200 }),
				node(3, 'TV', 'NOT_YET_RELEASED', { year: 2027 }),
				node(4, 'OVA', 'CANCELLED'),
				node(5, 'OVA', 'HIATUS', { episodes: 2 }),
				node(6, 'MOVIE', 'FINISHED')
			].map((n) => [String(n.id), n])
		)
	};
	const walk = (o: Partial<Walked>): Walked => ({
		before: [1, 2],
		firstAt: 2,
		next: 3,
		extras: [4, 5, 6],
		needs: [],
		truncated: false,
		...o
	});
	const heads = (w: Walked) => {
		const a = seasonsAround(graph, w, { title: 'Lantern Season 3', inLibrary: new Map() });
		return [...a.before, a.next!, ...a.extras].map((h) => [h.label, ...h.facts].join(' · '));
	};
	const said = () => ({
		heads: heads(walk({})),
		line: seasonsAround(graph, walk({}), { title: 'Lantern', inLibrary: new Map() }).extrasLine,
		one: seasonsAround(graph, walk({ extras: [6] }), { title: 'Lantern', inLibrary: new Map() })
			.extrasLine,
		truncated: heads(walk({ truncated: true, extras: [] })).slice(0, 2),
		unknown: heads(walk({ next: null, extras: [] })).at(-1),
		forms: formFacts(
			node(7, 'MANGA', 'RELEASING', { type: 'MANGA', chapters: 1200, volumes: 3, episodes: 12 })
		)
	});

	it('says them in English byte for byte, AniList’s formats as they are', () => {
		const s = said();
		expect(s.heads).toEqual([
			'SEASON 1 · 12 EP',
			'SEASON 2 · AIRING · 1,200 EP',
			'NEXT SEASON · ANNOUNCED · 2027',
			'OVA · CANCELLED',
			'OVA · ON HIATUS · 2 EP',
			'MOVIE'
		]);
		expect(s.line).toBe('+ 3 EXTRAS · 2 OVA · 1 MOVIE');
		expect(s.one).toBe('+ 1 EXTRA · 1 MOVIE');
		expect(s.truncated).toEqual(['SEASON · 12 EP', 'SEASON · AIRING · 1,200 EP']);
		expect(s.unknown).toBe('NEXT SEASON');
		expect(s.forms).toEqual(['MANGA', 'RELEASING', '1,200 CH.', '3 VOL.', '12 EP.']);
	});

	it('says them in Portuguese, AniList’s formats and statuses on OTHER FORMS as they are', () => {
		overwriteGetLocale(() => 'pt-BR');
		const s = said();
		expect(s.heads).toEqual([
			'TEMPORADA 1 · 12 EP',
			'TEMPORADA 2 · EM EXIBIÇÃO · 1.200 EP',
			'PRÓXIMA TEMPORADA · ANUNCIADA · 2027',
			'OVA · CANCELADA',
			'OVA · EM HIATO · 2 EP',
			'MOVIE'
		]);
		expect(s.line).toBe('+ 3 EXTRAS · 2 OVA · 1 MOVIE');
		expect(s.one).toBe('+ 1 EXTRA · 1 MOVIE');
		expect(s.truncated).toEqual(['TEMPORADA · 12 EP', 'TEMPORADA · EM EXIBIÇÃO · 1.200 EP']);
		expect(s.unknown).toBe('PRÓXIMA TEMPORADA');
		expect(s.forms).toEqual(['MANGA', 'RELEASING', '1.200 CAP.', '3 VOL.', '12 EP.']);
	});
});

describe('an anime’s episode lines, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	/** Episode `n` of `season`, 24 minutes long. */
	const ep = (n: number, season: number | null, o: Partial<SeriesEntry> = {}) => ({
		...entry(n, { id: 600 + (season ?? 0) * 100 + n, bytes: 0, available: false, ...o }),
		episode: { durationS: 1440, season, number: n, note: '' as const, thumb: '', endingAt: null }
	});
	const show = [
		ep(1, 1, { readAt: 1, available: true, bytes: 0 }),
		ep(2, 1, { lastPosition: 600, available: true, bytes: 300_000_000 }),
		ep(3, 1),
		ep(1, 2),
		ep(2, 2),
		ep(1, 3)
	];
	const said = () => ({
		status: [
			episodeStatus(show[0], false),
			episodeStatus(show[1], true),
			episodeStatus({ ...show[1], lastPosition: null }, false),
			episodeStatus({ ...show[0], readAt: null }, false),
			episodeStatus(show[2], false)
		],
		heads: [
			showHeadLine({ watched: 6, here: 3 }),
			showHeadLine({ watched: 0, here: 1 }),
			showHeadLine({ watched: 1, here: 0 }),
			showHeadLine({ watched: 0 })
		],
		download: showDownloadLines(show),
		single: showDownloadLines([...show.slice(0, 3), ep(1, 2)])?.b,
		labels: [seasonLabel(2, 1, 12), seasonLabel(0, 3, 3), seasonTag(3), seasonTag(0)],
		counts: [
			episodeCount(show),
			episodeCount([ep(1, null)]),
			seriesCountLine(show),
			seriesCountLine([ep(1, null, { readAt: 1 })])
		],
		at: [watchingAt(show[1], true), watchingAt(show[1], false, false), watchingAt(show[2], true)],
		confirm: animeConfirm({
			entries: show,
			ids: [show[3].id, show[4].id],
			elsewhere: 1,
			each: 300_000_000,
			free: 2_000_000_000,
			folder: 'Anime/Lantern'
		}),
		asking: animeConfirm({
			entries: show,
			ids: [show[2].id, show[5].id],
			elsewhere: 0,
			each: null,
			free: null,
			folder: 'Anime/Lantern'
		})
	});

	it('says them in English byte for byte', () => {
		const s = said();
		expect(s.status).toEqual([
			'WATCHED',
			'14:00 LEFT',
			bytes(300_000_000),
			'DOWNLOADED',
			'NOT DOWNLOADED'
		]);
		expect(s.heads).toEqual([
			'6 WATCHED · 3 HERE',
			'NONE WATCHED · 1 HERE',
			'1 WATCHED · STREAMS · NOTHING DOWNLOADED',
			'STREAMS · NOTHING DOWNLOADED'
		]);
		expect(s.download).toEqual({ a: 'S1 · 2 of 3 here', b: 'S2, S3 STREAM · NOTHING DOWNLOADED' });
		expect(s.single).toBe('S2 STREAMS · NOTHING DOWNLOADED');
		expect(s.labels).toEqual(['SEASON 2 · EP. 1 – 12', 'OTHER · EP. 3', 'S3', 'ALL']);
		expect(s.counts).toEqual([
			'6 · 1 WATCHED',
			'1 · NONE WATCHED',
			'6 EPISODES · 3 SEASONS · 1 WATCHED',
			'1 EPISODE · 1 WATCHED'
		]);
		expect(s.at).toEqual(['S1 EP. 2 · 14:00 LEFT', 'EP. 2 · 10:00', 'S1 EP. 3']);
		expect(s.confirm).toEqual({
			title: 'DOWNLOAD 2 EPISODES?',
			lines: [
				'EP. 1 – 2 · SEASON 2 · EVERY EPISODE WITH NO FILE',
				`ABOUT ${bytes(300_000_000)} AN EPISODE · ${bytes(600_000_000)} IN ALL · FROM THE SOURCE'S BITRATE, SO ABOUT`,
				`TO ANIME/LANTERN · ${bytes(2_000_000_000)} FREE`,
				'AN EPISODE TAKES MINUTES · BEHIND 1 OTHER IN THE QUEUE'
			]
		});
		expect(s.asking.lines).toEqual([
			'EP. 3 – 1 · EVERY EPISODE WITH NO FILE',
			'THE SIZE IS ASKED OF THE SOURCE…',
			'TO ANIME/LANTERN',
			'AN EPISODE TAKES MINUTES'
		]);
	});

	it('says them in Portuguese, a season’s tag as LISTS says it', () => {
		overwriteGetLocale(() => 'pt-BR');
		const s = said();
		expect(s.status).toEqual([
			'VISTO',
			'FALTAM 14:00',
			bytes(300_000_000),
			'BAIXADO',
			'NÃO BAIXADO'
		]);
		expect(s.heads).toEqual([
			'6 VISTOS · 3 AQUI',
			'NENHUM VISTO · 1 AQUI',
			'1 VISTO · POR STREAMING · NADA BAIXADO',
			'POR STREAMING · NADA BAIXADO'
		]);
		expect(s.download).toEqual({ a: 'T1 · 2 de 3 aqui', b: 'T2, T3 POR STREAMING · NADA BAIXADO' });
		expect(s.single).toBe('T2 POR STREAMING · NADA BAIXADO');
		expect(s.labels).toEqual(['TEMPORADA 2 · EP. 1 – 12', 'OUTROS · EP. 3', 'T3', 'TODOS']);
		expect(s.counts).toEqual([
			'6 · 1 VISTO',
			'1 · NENHUM VISTO',
			'6 EPISÓDIOS · 3 TEMPORADAS · 1 VISTO',
			'1 EPISÓDIO · 1 VISTO'
		]);
		expect(s.at).toEqual(['S1 EP. 2 · FALTAM 14:00', 'EP. 2 · 10:00', 'S1 EP. 3']);
		expect(s.confirm).toEqual({
			title: 'BAIXAR 2 EPISÓDIOS?',
			lines: [
				'EP. 1 – 2 · TEMPORADA 2 · TODO EPISÓDIO SEM ARQUIVO',
				`CERCA DE ${bytes(300_000_000)} POR EPISÓDIO · ${bytes(600_000_000)} NO TOTAL · PELO BITRATE DA FONTE, ENTÃO É APROXIMADO`,
				`PARA ANIME/LANTERN · ${bytes(2_000_000_000)} LIVRES`,
				'UM EPISÓDIO LEVA MINUTOS · ATRÁS DE 1 OUTRO NA FILA'
			]
		});
		expect(s.asking.lines).toEqual([
			'EP. 3 – 1 · TODO EPISÓDIO SEM ARQUIVO',
			'A FONTE É CONSULTADA SOBRE O TAMANHO…',
			'PARA ANIME/LANTERN',
			'UM EPISÓDIO LEVA MINUTOS'
		]);
	});
});

describe('the page menu’s rows and its band, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const labelOf = (id: number) => `Ch. ${id}`;
	const auto: BookCover = { coverPage: null, hasFile: false };
	const rows = (kind: 'single' | 'book' | 'series', book: BookCover, series: SeriesCover) =>
		menuRows({ kind, entry: 3, page: 13, book, series, labelOf });
	const drawn = (r: ReturnType<typeof rows>) =>
		r.map((x) => [x.label, x.line, x.action].join(' | '));
	const said = () => {
		const book = rows('book', auto, { chosen: null, automatic: 'url' });
		const back = rows(
			'book',
			{ coverPage: 13, hasFile: false },
			{ chosen: null, automatic: 'link' }
		);
		return {
			book: drawn(book),
			back: drawn(back),
			chosen: drawn(
				rows(
					'book',
					{ coverPage: 2, hasFile: true },
					{ chosen: { entry: 7, page: 4 }, automatic: 'book' }
				)
			),
			single: drawn(
				rows('single', { coverPage: null, hasFile: true }, { chosen: null, automatic: 'none' })
			),
			autos: (['book', 'file', 'page', 'none'] as const).map(
				(automatic) => rows('series', auto, { chosen: null, automatic })[0].line
			),
			would: (['book', 'url', 'none'] as const).map(
				(automatic) => rows('series', auto, { chosen: { entry: 3, page: 13 }, automatic })[0].line
			),
			band: [
				bandFor(book[0], 13, 'Summer Afternoon'),
				bandFor(back[0], 13, 'Summer Afternoon'),
				bandFor(book[1], 13, 'Lantern')
			],
			pictures: [
				'mine:',
				'web:pics.example',
				'source:Mihon',
				'source:',
				'link:AniList',
				'files:Cbz',
				'files:',
				'epub:Book',
				'epub:',
				'first:Ch. 1',
				'first:',
				'frame:Ep. 2',
				'other'
			].map(pictureWords)
		};
	};

	it('says them in English byte for byte', () => {
		const s = said();
		expect(s.book).toEqual([
			'BOOK | NOW P. 1 · AUTOMATIC | SET AS BOOK COVER',
			'SERIES | NOW FROM THE SOURCE SITE | SET AS SERIES COVER'
		]);
		expect(s.back).toEqual([
			'BOOK | AUTOMATIC WOULD BE P. 1 | BACK TO AUTOMATIC',
			'SERIES | NOW FROM THE ANILIST LINK | SET AS SERIES COVER'
		]);
		expect(s.chosen).toEqual([
			'BOOK | NOW P. 3 · CHOSEN | SET AS BOOK COVER',
			'SERIES | NOW CH. 7 · P. 5 · CHOSEN | SET AS SERIES COVER'
		]);
		expect(s.single).toEqual(['COVER | NOW FROM THE FILES · AUTOMATIC | SET AS COVER']);
		expect(s.autos).toEqual([
			'NOW FROM THE FIRST BOOK',
			'NOW FROM THE FILES',
			'NOW P. 1 · AUTOMATIC',
			'NOW NONE YET'
		]);
		expect(s.would).toEqual([
			'AUTOMATIC WOULD BE THE FIRST BOOK’S COVER',
			'AUTOMATIC WOULD BE THE SOURCE SITE’S',
			'AUTOMATIC WOULD BE NO COVER'
		]);
		expect(s.band).toEqual([
			{ title: 'BOOK COVER · P. 14', detail: 'SUMMER AFTERNOON · WAS P. 1, AUTOMATIC' },
			{ title: 'BOOK COVER · AUTOMATIC, P. 1', detail: 'SUMMER AFTERNOON · WAS P. 14' },
			{ title: 'SERIES COVER · P. 14', detail: 'LANTERN · WAS FROM THE SOURCE SITE' }
		]);
		expect(s.pictures).toEqual([
			'A PICTURE OF YOURS',
			'A PICTURE FROM PICS.EXAMPLE',
			'MIHON’S COVER',
			'THE SOURCE’S COVER',
			'ANILIST’S COVER',
			'CBZ’S OWN COVER',
			'THE FILES’ COVER',
			'BOOK’S EPUB',
			'THE EPUB’S COVER',
			'CH. 1 · P. 1',
			'P. 1',
			'A FRAME OF EP. 2',
			'A PICTURE'
		]);
	});

	it('says them in Portuguese, a chapter’s label and a site as they are', () => {
		overwriteGetLocale(() => 'pt-BR');
		const s = said();
		expect(s.book).toEqual([
			'LIVRO | AGORA P. 1 · AUTOMÁTICA | USAR COMO CAPA DO LIVRO',
			'SÉRIE | AGORA DO SITE DA FONTE | USAR COMO CAPA DA SÉRIE'
		]);
		expect(s.back).toEqual([
			'LIVRO | A AUTOMÁTICA SERIA P. 1 | VOLTAR À AUTOMÁTICA',
			'SÉRIE | AGORA DO VÍNCULO DO ANILIST | USAR COMO CAPA DA SÉRIE'
		]);
		expect(s.chosen).toEqual([
			'LIVRO | AGORA P. 3 · ESCOLHIDA | USAR COMO CAPA DO LIVRO',
			'SÉRIE | AGORA CH. 7 · P. 5 · ESCOLHIDA | USAR COMO CAPA DA SÉRIE'
		]);
		expect(s.single).toEqual(['CAPA | AGORA DOS ARQUIVOS · AUTOMÁTICA | USAR COMO CAPA']);
		expect(s.autos).toEqual([
			'AGORA DO PRIMEIRO LIVRO',
			'AGORA DOS ARQUIVOS',
			'AGORA P. 1 · AUTOMÁTICA',
			'AGORA NENHUMA AINDA'
		]);
		expect(s.would).toEqual([
			'A AUTOMÁTICA SERIA A CAPA DO PRIMEIRO LIVRO',
			'A AUTOMÁTICA SERIA A DO SITE DA FONTE',
			'A AUTOMÁTICA SERIA NENHUMA CAPA'
		]);
		expect(s.band).toEqual([
			{ title: 'CAPA DO LIVRO · P. 14', detail: 'SUMMER AFTERNOON · ERA P. 1, AUTOMÁTICA' },
			{ title: 'CAPA DO LIVRO · AUTOMÁTICA, P. 1', detail: 'SUMMER AFTERNOON · ERA P. 14' },
			{ title: 'CAPA DA SÉRIE · P. 14', detail: 'LANTERN · ERA DO SITE DA FONTE' }
		]);
		expect(s.pictures).toEqual([
			'UMA IMAGEM SUA',
			'UMA IMAGEM DE PICS.EXAMPLE',
			'A CAPA DE MIHON',
			'A CAPA DA FONTE',
			'A CAPA DE ANILIST',
			'A CAPA PRÓPRIA DE CBZ',
			'A CAPA DOS ARQUIVOS',
			'O EPUB DE BOOK',
			'A CAPA DO EPUB',
			'CH. 1 · P. 1',
			'P. 1',
			'UM QUADRO DE EP. 2',
			'UMA IMAGEM'
		]);
	});
});

describe('a highlight’s sheet in the readers, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const NOW = new Date(2026, 10, 7, 12).getTime();
	const MADE = new Date(2026, 10, 4, 12).getTime();
	const said = () => [
		pageSheetHead('Ch. 42', { page: 13, pageEnd: null }),
		pageSheetHead('Ch. 42', { page: 14, pageEnd: 13 }),
		pageSheetHead('', { page: 0, pageEnd: null }),
		pageSheetLine({ madeAt: MADE, bytes: 1_500_000 }, NOW),
		quoteSheetHead('Ch. 3', { block: 3 }),
		quoteSheetLine(MADE, NOW),
		quoteSheetLine(MADE, NOW, 'local')
	];

	it('says it in English byte for byte', () => {
		expect(said()).toEqual([
			'HIGHLIGHT · CH. 42 · P. 14',
			'HIGHLIGHT · CH. 42 · P. 14–15',
			'HIGHLIGHT · P. 1',
			`MADE ${dayWord(MADE, NOW)} · A COPY ON THE WORKSTATION · ${sizeWord(1_500_000)}`,
			'HIGHLIGHT · CH. 3 · ¶ 4',
			`MADE ${dayWord(MADE, NOW)} · KEPT ON THE WORKSTATION`,
			`MADE ${dayWord(MADE, NOW)} · KEPT ON THIS DEVICE`
		]);
	});

	it('says it in Portuguese, the workstation’s place English, as words.ts says it', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'DESTAQUE · CH. 42 · P. 14',
			'DESTAQUE · CH. 42 · P. 14–15',
			'DESTAQUE · P. 1',
			`FEITO EM ${dayWord(MADE, NOW)} · A COPY ON THE WORKSTATION · ${sizeWord(1_500_000)}`,
			'DESTAQUE · CH. 3 · ¶ 4',
			`FEITO EM ${dayWord(MADE, NOW)} · KEPT ON THE WORKSTATION`,
			`FEITO EM ${dayWord(MADE, NOW)} · GUARDADO NESTE APARELHO`
		]);
	});
});

describe('a spread’s choices in the image reader, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const kept: KeptPage[] = [
		{ id: 7, page: 14, pageEnd: null, note: '', madeAt: 0, bytes: 0 },
		{ id: 8, page: 13, pageEnd: 14, note: '', madeAt: 0, bytes: 0 }
	];
	const said = () => [
		...spreadChoices([13, 14], true, []),
		...spreadChoices([13, 14], false, kept)
	];

	it('says them in English byte for byte, the pages and the kept ids as they were', () => {
		expect(said()).toEqual([
			{ label: 'P. 14', where: 'RIGHT', page: 13, pageEnd: null, keptId: null },
			{ label: 'P. 15', where: 'LEFT', page: 14, pageEnd: null, keptId: null },
			{ label: 'BOTH', where: 'AS ONE', page: 13, pageEnd: 14, keptId: null },
			{ label: 'P. 14', where: 'LEFT', page: 13, pageEnd: null, keptId: null },
			{ label: 'P. 15', where: 'RIGHT', page: 14, pageEnd: null, keptId: 7 },
			{ label: 'BOTH', where: 'AS ONE', page: 13, pageEnd: 14, keptId: 8 }
		]);
	});

	it('says them in Portuguese, R→L and L→R, a kept choice still carrying its id', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			{ label: 'P. 14', where: 'DIREITA', page: 13, pageEnd: null, keptId: null },
			{ label: 'P. 15', where: 'ESQUERDA', page: 14, pageEnd: null, keptId: null },
			{ label: 'AMBAS', where: 'COMO UMA SÓ', page: 13, pageEnd: 14, keptId: null },
			{ label: 'P. 14', where: 'ESQUERDA', page: 13, pageEnd: null, keptId: null },
			{ label: 'P. 15', where: 'DIREITA', page: 14, pageEnd: null, keptId: 7 },
			{ label: 'AMBAS', where: 'COMO UMA SÓ', page: 13, pageEnd: 14, keptId: 8 }
		]);
	});
});

describe('a Work’s next part in the readers, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const part = (seriesId: number, position: number, read: number): WorkPart => ({
		seriesId,
		title: `Part ${position}`,
		kind: 'manga',
		rating: 0,
		favourite: false,
		cover: null,
		position,
		addedAt: position,
		entries: 10,
		read,
		lastOpenedAt: read > 0 ? position : null,
		status: '',
		hidden: false
	});
	const said = () => {
		const anime = nextPartWords('anime');
		const novel = nextPartWords('novel');
		const film = nextPartWords('movie');
		return [
			kindVerb('manga'),
			kindVerb('anime'),
			partWords(2, 3),
			partWords(1_200, 1_201, true),
			workFoot([part(1, 1, 10), part(2, 2, 4), part(3, 3, 0)]).label,
			directionWord('scroll'),
			directionWord('ltr'),
			workPartMeta({ kind: 'manhwa', entries: 1_200, downloaded: 1_200 }, 'vertical'),
			workPartMeta({ kind: 'anime', entries: 12, downloaded: 1 }, 'rtl'),
			workPartMeta({ kind: 'novel', entries: 1, downloaded: 0 }, 'paged'),
			workPartMeta({ kind: 'movie', entries: 1, downloaded: 0 }, 'paged'),
			workPartMeta({ kind: 'movie', entries: 1, downloaded: 1 }, 'paged'),
			anime.online('Fake Source'),
			nextPartWords('manga').online('Fake Source'),
			anime.streamed,
			novel.streamed,
			nextPartWords('manga').streamed,
			anime.downloadFirst,
			novel.downloadFirst,
			nextPartWords('doujin').downloadFirst,
			film.downloadFirst
		];
	};

	it('says it in English, a count grouped and a film’s line without a unit', () => {
		expect(said()).toEqual([
			'READ',
			'WATCH',
			'PART 2 OF 3',
			'PART 1,200',
			'PART 2 OF 3',
			'SCROLLS',
			'L→R',
			'MANHWA · 1,200 CHAPTERS · ALL DOWNLOADED · SCROLLS',
			'ANIME · 12 EPISODES · 1 OF 12 DOWNLOADED · R→L',
			'NOVEL · 1 VOLUME · NOT DOWNLOADED · PAGED',
			'MOVIE · NOT DOWNLOADED · PAGED',
			'MOVIE · ALL DOWNLOADED · PAGED',
			'STREAMS FROM FAKE SOURCE',
			'READS ONLINE FROM FAKE SOURCE',
			'STREAMED VIDEO',
			'STREAMED TEXT',
			'STREAMED PAGES',
			'DOWNLOAD FIRST 10 EPISODES',
			'DOWNLOAD FIRST 10 VOLUMES',
			'DOWNLOAD FIRST 10 CHAPTERS',
			'DOWNLOAD IT'
		]);
	});

	it('says it in Portuguese, the verb fitting the messages it goes into', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'LER',
			'ASSISTIR',
			'PARTE 2 DE 3',
			'PARTE 1.200',
			'PARTE 2 DE 3',
			'ROLA',
			'E→D',
			'MANHWA · 1.200 CAPÍTULOS · TODOS BAIXADOS · ROLA',
			'ANIME · 12 EPISÓDIOS · 1 DE 12 BAIXADOS · D→E',
			'NOVEL · 1 VOLUME · NENHUM BAIXADO · PAGINADO',
			'FILME · NÃO BAIXADO · PAGINADO',
			'FILME · BAIXADO · PAGINADO',
			'POR STREAMING DE FAKE SOURCE',
			'LEITURA ONLINE DE FAKE SOURCE',
			'VÍDEO POR STREAMING',
			'TEXTO POR STREAMING',
			'PÁGINAS POR STREAMING',
			'BAIXAR OS 10 PRIMEIROS EPISÓDIOS',
			'BAIXAR OS 10 PRIMEIROS VOLUMES',
			'BAIXAR OS 10 PRIMEIROS CAPÍTULOS',
			'BAIXAR O FILME'
		]);
		// The verb is the end page's and the player's input: the sentences it
		// goes into read whole in Portuguese.
		expect(m.reader_end_verb_online({ verb: kindVerb('anime') })).toBe('ASSISTIR ONLINE →');
		expect(m.player_screen_next_in_work({ verb: kindVerb('manga') })).toBe(
			'A SEGUIR NA OBRA · LER'
		);
	});
});

describe('the engine under SOURCES NOT ANSWERING, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));
	const said = () => [
		enginePartLine('self'),
		enginePartLine('web'),
		enginePartLine('local'),
		// The band's line is another module's, swept later: it stays as it was.
		engineDownLine(true, 'web')
	];

	it('says it in English byte for byte', () => {
		expect(said()).toEqual([
			'THE WORKSTATION ANSWERED · THE PART THAT TALKS TO SOURCES DID NOT',
			'NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB',
			'NOT ANSWERING · THE EXTENSION ENGINE ON THIS DEVICE',
			'○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB'
		]);
	});

	it('says a tab’s and a phone’s in Portuguese, the workstation’s sentence English', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual([
			'THE WORKSTATION ANSWERED · THE PART THAT TALKS TO SOURCES DID NOT',
			'NÃO RESPONDE · O MOTOR DAS EXTENSÕES NESTA ABA',
			'NÃO RESPONDE · O MOTOR DAS EXTENSÕES NESTE APARELHO',
			'○ NOT ANSWERING · THE EXTENSION ENGINE IN THIS TAB'
		]);
	});
});

describe('Ranobe’s lines on LISTS and TRACKING, in Portuguese', () => {
	const NOW = Date.UTC(2026, 10, 4, 12, 0);
	const base: RanobeFacts = {
		configured: true,
		hidden: false,
		linked: true,
		edition: true,
		comic: false,
		counted: false,
		suggested: false,
		suggestionRefused: false,
		lang: 'ja',
		remote: {
			status: 'reading',
			progress: { type: 'volume', number: '5', of: 1_200 },
			rating: 8,
			favourite: false
		},
		sentAt: NOW - 12 * 60_000,
		failed: null,
		half: null
	};
	const o = { now: NOW, offline: false, ago: trackingAgo, clock: () => '09:14' };
	const run = (f: Partial<RanobeFacts>, more: Partial<typeof o> = {}) =>
		ranobeLines({ ...base, ...f }, { ...o, ...more });
	const said = (f: Partial<RanobeFacts>, more: Partial<typeof o> = {}) =>
		run(f, more)?.lines.map((l) => (l.r ? `${l.l} | ${l.r}` : l.l));
	const failed = (error: string, f: Partial<RanobeFacts> = {}) =>
		said({ failed: { unit: 'e1:volume:6', error, at: NOW }, ...f });
	const all = () => [
		said({ hidden: true }),
		said({ linked: false, suggested: true }),
		said({ linked: false }),
		said({ comic: true, counted: false }),
		said({ comic: true, counted: false, anime: true }),
		said({ edition: false }),
		said({ edition: false, suggestionRefused: true }),
		failed('RANOBE REFUSED THE TOKEN', { tokenFrom: 'saved' }),
		failed('RANOBE REFUSED THE TOKEN'),
		failed('RANOBE REFUSED IT'),
		failed('RANOBE REFUSED IT', { comic: true, counted: true }),
		failed('TSUNDOKU COULDN’T CARRY IT OUT'),
		failed('RANOBE DID NOT ANSWER'),
		failed('RANOBE DID NOT ANSWER', { remote: null }),
		said({}),
		said({ sentAt: NOW }),
		said({}, { offline: true }),
		said({ sentAt: null }),
		said({ sentAt: null, remote: null }),
		said({ half: { unit: 'e1:volume:6', read: 6, of: 1_200 } })
	];

	it('says them in English, a count grouped', () => {
		expect(all()).toEqual([
			['NOTHING SENT · HIDDEN SERIES STAY OFF RANOBE'],
			[
				'RANOBE · SUGGESTED, WAITING FOR YOUR REVIEW | NOTHING SENT YET',
				'LINKED IN THE PASS AFTER YOU APPROVE IT ON RANOBE'
			],
			['NOT ON RANOBE | NOTHING SENT · READS STAY HERE'],
			[
				'RANOBE · WAITING ON ITS CHAPTER COUNT | NOTHING SENT',
				'RANOBE DOESN’T COUNT THIS WORK’S CHAPTERS YET · READS GO ONCE IT DOES'
			],
			[
				'RANOBE · WAITING ON ITS EPISODE COUNT | NOTHING SENT',
				'RANOBE DOESN’T COUNT THIS WORK’S EPISODES YET · READS GO ONCE IT DOES'
			],
			[
				'RANOBE · WAITING ON AN EDITION | NOTHING SENT',
				'NO JAPANESE EDITION ON RANOBE · ONE IS SUGGESTED IN THE NEXT PASS'
			],
			[
				'RANOBE · WAITING ON AN EDITION | NOTHING SENT',
				'NO JAPANESE EDITION ON RANOBE · THE ONE SUGGESTED WAS REFUSED'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | RANOBE REFUSED THE TOKEN · 09:14',
				'A NEW TOKEN IN SETTINGS › CATALOGUES, THEN TRY AGAIN'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | RANOBE REFUSED THE TOKEN · 09:14',
				'A NEW RANOBE_TOKEN IN .ENV, THEN TRY AGAIN'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | RANOBE REFUSED IT · 09:14',
				'THE EDITION HAS NO VOL. 6 · TRIED AGAIN WITH THE NEXT SEND'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | RANOBE REFUSED IT · 09:14',
				'THE WORK HAS NO VOL. 6 · TRIED AGAIN WITH THE NEXT SEND'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | TSUNDOKU COULDN’T CARRY IT OUT · 09:14',
				'RANOBE REFUSED NOTHING · TRIED AGAIN WITH THE NEXT SEND'
			],
			[
				'RANOBE · VOL. 6 NOT SENT | RANOBE DID NOT ANSWER · 09:14',
				'READING · VOL. 5 OF 1,200 · 8 · AS RANOBE LAST SAID'
			],
			['RANOBE · VOL. 6 NOT SENT | RANOBE DID NOT ANSWER · 09:14', 'NOTHING ON RANOBE YET'],
			['RANOBE · READING · VOL. 5 OF 1,200 · 8 | SENT 12 MIN AGO'],
			['RANOBE · READING · VOL. 5 OF 1,200 · 8 | SENT JUST NOW'],
			['RANOBE · READING · VOL. 5 OF 1,200 · 8 | AS OF 09:14'],
			['RANOBE · READING · VOL. 5 OF 1,200 · 8 | ON YOUR LIBRARY'],
			['RANOBE · NOT IN YOUR LIBRARY YET | ADDED ON THE FIRST READ'],
			[
				'RANOBE · READING · VOL. 5 OF 1,200 · 8 | SENT 12 MIN AGO',
				'VOL. 6 · 6 OF 1,200 CHAPTERS READ HERE | SENT ONCE ALL 1,200 ARE'
			]
		]);
	});

	it('says them in Portuguese, the RANOBE lead kept and what Ranobe says as it says it', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(all()).toEqual([
			['NADA ENVIADO · SÉRIES OCULTAS FICAM FORA DO RANOBE'],
			[
				'RANOBE · SUGERIDA, À ESPERA DA SUA REVISÃO | NADA ENVIADO AINDA',
				'VINCULADA NA RODADA DEPOIS QUE VOCÊ APROVAR NO RANOBE'
			],
			['NÃO ESTÁ NO RANOBE | NADA ENVIADO · AS LEITURAS FICAM AQUI'],
			[
				'RANOBE · À ESPERA DA CONTAGEM DE CAPÍTULOS | NADA ENVIADO',
				'O RANOBE AINDA NÃO CONTA OS CAPÍTULOS DESTA OBRA · AS LEITURAS VÃO QUANDO CONTAR'
			],
			[
				'RANOBE · À ESPERA DA CONTAGEM DE EPISÓDIOS | NADA ENVIADO',
				'O RANOBE AINDA NÃO CONTA OS EPISÓDIOS DESTA OBRA · AS LEITURAS VÃO QUANDO CONTAR'
			],
			[
				'RANOBE · À ESPERA DE UMA EDIÇÃO | NADA ENVIADO',
				'NENHUMA EDIÇÃO EM JAPONÊS NO RANOBE · UMA É SUGERIDA NA PRÓXIMA RODADA'
			],
			[
				'RANOBE · À ESPERA DE UMA EDIÇÃO | NADA ENVIADO',
				'NENHUMA EDIÇÃO EM JAPONÊS NO RANOBE · A SUGERIDA FOI RECUSADA'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | RANOBE REFUSED THE TOKEN · 09:14',
				'UM TOKEN NOVO EM CONFIGURAÇÕES › CATÁLOGOS, DEPOIS TENTE DE NOVO'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | RANOBE REFUSED THE TOKEN · 09:14',
				'UM RANOBE_TOKEN NOVO NO .ENV, DEPOIS TENTE DE NOVO'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | RANOBE REFUSED IT · 09:14',
				'A EDIÇÃO NÃO TEM VOL. 6 · TENTA DE NOVO NO PRÓXIMO ENVIO'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | RANOBE REFUSED IT · 09:14',
				'A OBRA NÃO TEM VOL. 6 · TENTA DE NOVO NO PRÓXIMO ENVIO'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | TSUNDOKU COULDN’T CARRY IT OUT · 09:14',
				'O RANOBE NÃO RECUSOU NADA · TENTA DE NOVO NO PRÓXIMO ENVIO'
			],
			[
				'RANOBE · VOL. 6 NÃO ENVIADO | RANOBE DID NOT ANSWER · 09:14',
				'READING · VOL. 5 OF 1.200 · 8 · COMO O RANOBE DISSE POR ÚLTIMO'
			],
			['RANOBE · VOL. 6 NÃO ENVIADO | RANOBE DID NOT ANSWER · 09:14', 'NADA NO RANOBE AINDA'],
			['RANOBE · READING · VOL. 5 OF 1.200 · 8 | ENVIADO HÁ 12 MIN'],
			['RANOBE · READING · VOL. 5 OF 1.200 · 8 | ENVIADO AGORA'],
			['RANOBE · READING · VOL. 5 OF 1.200 · 8 | ATÉ 09:14'],
			['RANOBE · READING · VOL. 5 OF 1.200 · 8 | NA SUA BIBLIOTECA'],
			['RANOBE · AINDA NÃO ESTÁ NA SUA BIBLIOTECA | ENTRA NA PRIMEIRA LEITURA'],
			[
				'RANOBE · READING · VOL. 5 OF 1.200 · 8 | ENVIADO HÁ 12 MIN',
				'VOL. 6 · 6 DE 1.200 CAPÍTULOS LIDOS AQUI | ENVIADO QUANDO OS 1.200 FOREM'
			]
		]);
	});

	it('says what it sent as a field, the same in either language', () => {
		const sent = () => [
			run({})?.sent,
			run({}, { offline: true })?.sent,
			run({ sentAt: null })?.sent,
			run({ failed: { unit: 'e1:volume:6', error: 'RANOBE DID NOT ANSWER', at: NOW } })?.sent,
			run({ hidden: true })?.sent
		];
		expect(sent()).toEqual(['VOL. 5', null, null, null, null]);
		overwriteGetLocale(() => 'pt-BR');
		expect(sent()).toEqual(['VOL. 5', null, null, null, null]);
	});
});

describe('a ← link’s label when it steps to another screen, in Portuguese', () => {
	const said = () => [
		backLabel('back', 'Back to the series'),
		backLabel('named', 'Back to the series')
	];

	it('says Back in English, and the link’s own name while the step lands on it', () => {
		expect(said()).toEqual(['Back', 'Back to the series']);
	});

	it('says Voltar in Portuguese, said when asked and never at import', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(said()).toEqual(['Voltar', 'Back to the series']);
		overwriteGetLocale(() => 'en');
		expect(said()[0]).toBe('Back');
	});
});

describe('LOOK UP’s panel, and the words the readers and the player draw from modules, in Portuguese', () => {
	afterEach(() => overwriteGetLocale(() => 'en'));

	/** The panel's words, each branch its own (LookupPanel.svelte). */
	const panel = () => [
		m.lookup_label(),
		m.lookup_head({ context: 'CH. 1 · ¶ 2' }),
		m.lookup_not_text(),
		m.lookup_close_label(),
		m.lookup_words_failed(),
		m.lookup_reading_words(),
		m.lookup_common(),
		m.lookup_no_meanings_offline(),
		m.lookup_not_in_dictionary(),
		m.lookup_page(),
		m.lookup_select_more(),
		m.lookup_not_logged_no_candidates(),
		m.lookup_not_logged(),
		m.lookup_no_mining({ lang: ranobeLangWord('en') }),
		m.lookup_logged_here(),
		m.lookup_to_send(),
		m.lookup_logged(),
		m.lookup_logged_nth({ nth: 3, n: num(3) }),
		m.lookup_session({ n: num(12) })
	];

	it('says the panel’s words, its English byte for byte', () => {
		expect(panel()).toEqual([
			'Lookup',
			'LOOKUP · CH. 1 · ¶ 2',
			'NOT TEXT',
			'Close lookup',
			'THE WORDS DIDN’T LOAD',
			'READING THE WORDS',
			'COMMON',
			'○ NO MEANINGS OFFLINE',
			'NOT IN THE DICTIONARY',
			'PAGE ↗',
			'SELECT MORE',
			'NOT LOGGED · NO CANDIDATES',
			'NOT LOGGED',
			'NO MINING IN ENGLISH',
			'LOGGED ON THIS DEVICE',
			'TO SEND',
			'LOGGED',
			'LOGGED · 3RD LOOKUP',
			'12 THIS SESSION'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(panel()).toEqual([
			'Consulta',
			'CONSULTA · CH. 1 · ¶ 2',
			'NÃO É TEXTO',
			'Fechar a consulta',
			'AS PALAVRAS NÃO CARREGARAM',
			'LENDO AS PALAVRAS',
			'COMUM',
			'○ SEM SIGNIFICADOS OFFLINE',
			'NÃO ESTÁ NO DICIONÁRIO',
			'PÁGINA ↗',
			'SELECIONAR MAIS',
			'NÃO REGISTRADA · SEM CANDIDATOS',
			'NÃO REGISTRADA',
			'SEM MINERAÇÃO EM INGLÊS',
			'REGISTRADA NESTE DISPOSITIVO',
			'PARA ENVIAR',
			'REGISTRADA',
			'REGISTRADA · 3ª CONSULTA',
			'12 NESTA SESSÃO'
		]);
	});

	it('counts lookups as ordinals, the teens and the thousands too', () => {
		const nth = (k: number) => m.lookup_logged_nth({ nth: k, n: num(k) });
		expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111, 112, 113].map(nth)).toEqual(
			['1ST', '2ND', '3RD', '4TH', '11TH', '12TH', '13TH', '21ST', '22ND', '101ST']
				.concat(['111TH', '112TH', '113TH'])
				.map((o) => `LOGGED · ${o} LOOKUP`)
		);
		expect(nth(1000)).toBe('LOGGED · 1,000TH LOOKUP');
		overwriteGetLocale(() => 'pt-BR');
		expect([1, 2, 11, 1000].map(nth)).toEqual([
			'REGISTRADA · 1ª CONSULTA',
			'REGISTRADA · 2ª CONSULTA',
			'REGISTRADA · 11ª CONSULTA',
			'REGISTRADA · 1.000ª CONSULTA'
		]);
	});

	it('says a highlight refused on arrival, the source’s line the image reader’s own', () => {
		expect([refusedDetail('gone'), refusedDetail('source')]).toEqual([
			'ITS SERIES OR CHAPTER IS GONE',
			'THE SOURCE DID NOT SEND IT'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect([refusedDetail('gone'), refusedDetail('source')]).toEqual([
			'A SÉRIE OU O CAPÍTULO NÃO EXISTE MAIS',
			'A FONTE NÃO ENVIOU A PÁGINA'
		]);
	});

	it('says the player’s wait on a site’s check, its English the one the module held', () => {
		expect(m.reader_wait_first_call_takes()).toBe(
			'THE FIRST CALL OF THE DAY TAKES 20–45 S · THEN SECONDS'
		);
	});

	it('says a server’s qualities, the height as the stream gives it', () => {
		const line = () => [
			qualitiesLine([
				{ label: '2160p', height: 2160 },
				{ label: '720p', height: 720 }
			]),
			qualitiesLine([
				{ label: 'a', height: null },
				{ label: 'b', height: null }
			]),
			qualitiesLine([{ label: 'Auto', height: null }])
		];
		expect(line()).toEqual(['UP TO 2160P', '2 QUALITIES', 'AUTO']);
		overwriteGetLocale(() => 'pt-BR');
		expect(line()).toEqual(['ATÉ 2160P', '2 QUALIDADES', 'AUTO']);
	});

	it('says the image reader’s HIGHLIGHT cell in each state, its English pinned here', () => {
		const cell = () => [
			m.reader_image_hl_cell(),
			m.reader_menu_highlighted(),
			m.keep_keeping(),
			m.reader_image_hl_cell_offline(),
			m.clip_incognito(),
			m.reader_image_hl_cell_page({ page: num(23) })
		];
		expect(cell()).toEqual([
			'HIGHLIGHT',
			'✓ HIGHLIGHTED',
			'KEEPING…',
			'○ HIGHLIGHT',
			'INCOGNITO',
			'HIGHLIGHT P. 23'
		]);
	});

	/** A zip of one stored member at offset 0, or of none; `local: false` leaves its header out. */
	const zip = (o: { members: 0 | 1; method?: number; local?: boolean; count?: number }) => {
		const local = o.members && o.local !== false ? 30 : 0;
		const central = o.members ? 46 + 1 : 0;
		const b = new Uint8Array(local + central + 22);
		const v = new DataView(b.buffer);
		if (local) v.setUint32(0, 0x04034b50, true);
		if (central) {
			v.setUint32(local, 0x02014b50, true);
			v.setUint16(local + 10, o.method ?? 0, true);
			v.setUint16(local + 28, 1, true);
			b[local + 46] = 'x'.charCodeAt(0);
		}
		const end = local + central;
		v.setUint32(end, 0x06054b50, true);
		v.setUint16(end + 10, o.count ?? o.members, true);
		v.setUint32(end + 16, o.count === undefined ? local : 0, true);
		return b;
	};
	/** What an EPUB's broken zip says, in the order unzip.ts meets them. */
	const broken = async () => {
		const said: string[] = [];
		const fail = async (f: () => unknown) => {
			try {
				await f();
				said.push('(no error)');
			} catch (e) {
				said.push(e instanceof UnzipError || e instanceof EpubError ? e.message : String(e));
			}
		};
		await fail(() => new Zip(new Uint8Array(10)));
		await fail(() => new Zip(zip({ members: 0, count: 0xffff })));
		await fail(() => new Zip(zip({ members: 0, count: 1 })));
		await fail(() => new Zip(zip({ members: 0 })).bytesOf('OEBPS/ch1.xhtml'));
		await fail(() => new Zip(zip({ members: 1, local: false })).bytesOf('x'));
		await fail(() => new Zip(zip({ members: 1, method: 99 })).bytesOf('x'));
		await fail(() => parseContainer('<container><rootfiles/></container>'));
		return said;
	};

	it('says an EPUB’s broken zip and its missing package, its English byte for byte', async () => {
		expect(await broken()).toEqual([
			'NOT A ZIP',
			'ZIP64 IS NOT SUPPORTED',
			'CORRUPT CENTRAL DIRECTORY',
			'OEBPS/ch1.xhtml NOT FOUND',
			'CORRUPT ENTRY x',
			'UNSUPPORTED COMPRESSION IN x',
			'CONTAINER.XML NAMES NO PACKAGE'
		]);
		overwriteGetLocale(() => 'pt-BR');
		expect(await broken()).toEqual([
			'NÃO É UM ZIP',
			'ZIP64 NÃO É SUPORTADO',
			'DIRETÓRIO CENTRAL CORROMPIDO',
			'OEBPS/ch1.xhtml NÃO ENCONTRADO',
			'ENTRADA x CORROMPIDA',
			'COMPRESSÃO NÃO SUPORTADA EM x',
			'O CONTAINER.XML NÃO INDICA NENHUM PACOTE'
		]);
	});
});
