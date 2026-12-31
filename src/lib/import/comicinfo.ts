/**
 * ComicInfo.xml as Mihon writes it into every downloaded CBZ. It is a flat
 * list of elements, so this reads elements by local name (Mihon's own ones
 * are namespaced: `ty:PublishingStatusTachiyomi`, `mh:SourceMihon`) rather
 * than bringing in an XML parser. Writer and Penciller are `_` when unknown;
 * that reads as empty.
 */
export type ComicInfo = {
	title: string;
	series: string;
	/** NaN when absent or not a number. */
	number: number;
	/**
	 * The volume the file says, as it says it: NaN when absent or not a number,
	 * and the schema's -1 or a year (a western run's start, as taggers write it)
	 * kept as written. What counts as a volume is the planner's rule
	 * (`infoVolume`, src/lib/server/import/comics.ts). `parseComicInfo` always
	 * sets it; a ComicInfo built by hand may leave it out, which reads as NaN.
	 */
	volume?: number;
	summary: string;
	writer: string;
	penciller: string;
	/** Mihon writes the chapter's scanlator here. */
	translator: string;
	genres: string[];
	/** Every URL in `Web`: Mihon puts the tracker's and the chapter's there. */
	web: string[];
	status: string;
	categories: string[];
	source: string;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescape(s: string): string {
	return s
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
		.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, e: string) => {
			if (e[0] === '#') {
				const code =
					e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
				return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
			}
			return ENTITIES[e.toLowerCase()] ?? whole;
		})
		.trim();
}

function element(xml: string, name: string): string {
	const re = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`);
	const m = re.exec(xml);
	const v = m ? unescape(m[1]) : '';
	return v === '_' ? '' : v;
}

const list = (s: string) =>
	s
		.split(',')
		.map((x) => x.trim())
		.filter((x) => x !== '');

export function parseComicInfo(xml: string): ComicInfo {
	const number = element(xml, 'Number');
	const volume = element(xml, 'Volume');
	return {
		title: element(xml, 'Title'),
		series: element(xml, 'Series'),
		number: number === '' ? NaN : Number(number),
		volume: volume === '' ? NaN : Number(volume),
		summary: element(xml, 'Summary'),
		writer: element(xml, 'Writer'),
		penciller: element(xml, 'Penciller'),
		translator: element(xml, 'Translator'),
		genres: list(element(xml, 'Genre')),
		web: element(xml, 'Web')
			.split(/\s+/)
			.filter((u) => /^https?:\/\//.test(u)),
		status: element(xml, 'PublishingStatusTachiyomi'),
		categories: list(element(xml, 'Categories')),
		source: element(xml, 'SourceMihon')
	};
}

// ---- writing ---------------------------------------------------------------------------

const xmlEscape = (s: string) =>
	s
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		// Control characters other than tab and newline aren't allowed in XML 1.0.
		// eslint-disable-next-line no-control-regex -- they are exactly what is removed
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

/**
 * ComicInfo.xml for a chapter tsundoku downloads (doc/DOWNLOADS.md), in
 * Mihon's elements, so `parseComicInfo` (and any other reader) reads it as one
 * of Mihon's. Empty fields are left out, and `Web` carries the chapter's URL,
 * which is what matches the file to its chapter in the backup.
 */
export function comicInfoXml(info: Partial<ComicInfo>): string {
	const rows: [string, string][] = [
		['Title', info.title ?? ''],
		['Series', info.series ?? ''],
		['Number', info.number === undefined || Number.isNaN(info.number) ? '' : String(info.number)],
		[
			'Volume',
			info.volume !== undefined && Number.isFinite(info.volume) ? String(info.volume) : ''
		],
		['Web', (info.web ?? []).join(' ')],
		['Summary', info.summary ?? ''],
		['Writer', info.writer ?? ''],
		['Penciller', info.penciller ?? ''],
		['Translator', info.translator ?? ''],
		['Genre', (info.genres ?? []).join(', ')],
		['ty:PublishingStatusTachiyomi', info.status ?? ''],
		['ty:Categories', (info.categories ?? []).join(', ')],
		['mh:SourceMihon', info.source ?? '']
	];
	const body = rows
		.filter(([, v]) => v !== '')
		.map(([k, v]) => `  <${k}>${xmlEscape(v)}</${k}>`)
		.join('\n');
	return (
		'<?xml version="1.0" encoding="UTF-8"?>\n' +
		'<ComicInfo xmlns:ty="http://www.w3.org/2001/XMLSchema" xmlns:mh="http://www.w3.org/2001/XMLSchema">\n' +
		body +
		'\n</ComicInfo>\n'
	);
}
