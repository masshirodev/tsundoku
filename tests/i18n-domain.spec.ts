import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
	extractLocaleFromHeader,
	getLocale,
	locales,
	overwriteGetLocale
} from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';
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
import { dateWords, monthWord, num, upper } from '$lib/i18n/format';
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
		expect(deviceName('desktop', false)).toBe('O COMPUTADOR');
		expect(deviceName('tv', false)).toBe('A TV');
		expect(deviceWord('phone', 'Android phone · app 2026.11.05')).toBe('CELULAR · APP');
		expect(deviceWord('desktop', 'Linux desktop · Firefox')).toBe('COMPUTADOR');
		const rows = Object.fromEntries(sections().flatMap((s) => s.rows.map((r) => [r.id, r])));
		expect(scopeLabel(rows['episodes-at'], 'ESTE TABLET')).toBe('TODOS OS DISPOSITIVOS');
		expect(scopeLabel(rows['speed'], 'ESTE TABLET')).toBe('CADA EPISÓDIO');
		expect(scopeLabel(rows['zoom'], 'O COMPUTADOR')).toBe('O COMPUTADOR · POR TELA');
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
