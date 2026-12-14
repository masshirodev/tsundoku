/**
 * GET STARTED (doc/ONBOARDING.md): seven steps in two parts, each ticked by
 * what is really there rather than by a press. SET UP is four, in any order;
 * FIRST READ is three, in order, and waits on an extension. Pure: the server
 * gathers the facts (server/start.ts), and this says what each step shows. The
 * words are the reader's language (doc/I18N.md), asked for when a view is
 * made, never at import.
 */

import { m } from '../paraglide/messages.js';
import { num, upper } from '../i18n/format.ts';
import type { SourceKind } from './kinds.ts';

export type StepId = 'repo' | 'ext' | 'library' | 'phone' | 'find' | 'add' | 'download';
export const STEPS: StepId[] = ['repo', 'ext', 'library', 'phone', 'find', 'add', 'download'];

export type PartId = 'setup' | 'read';
const PART_STEPS: Record<PartId, StepId[]> = {
	setup: ['repo', 'ext', 'library', 'phone'],
	read: ['find', 'add', 'download']
};
export const partOf = (id: StepId): PartId => (PART_STEPS.read.includes(id) ? 'read' : 'setup');

/**
 * The web edition's GET STARTED (doc/ONBOARDING.md, "The web edition"; the
 * handoff's note n1): part one, YOUR FILES, is one step, 03's place taken by
 * opening a folder (a computer) or one's own files (a phone or tablet); part
 * two, ALSO: SOURCES ON THE WEB · OPTIONAL, holds the repository, the
 * extension and the fetcher, find and add, folded until opened. Pairing a
 * phone and DOWNLOAD are not here: the library lives in one browser, and
 * nothing downloads yet. The count is part one's, so the optional steps
 * never read as unfinished.
 */
export const WEB_STEPS: StepId[] = ['library', 'repo', 'ext', 'find', 'add'];
const webPartOf = (id: StepId): PartId => (id === 'library' ? 'setup' : 'read');

/**
 * THIS PHONE's GET STARTED (doc/ONBOARDING.md, "This phone's own library";
 * the handoff `android-local`, board 4): the web edition inside the phone
 * app, LOCAL, has two steps where the computer has seven. A repository, then
 * an extension, in order, as one part with no head of its own. There is no
 * library folder to scan on a phone, READ ON YOUR PHONE is what this already
 * is, and FIRST READ is the library itself once a source is installed.
 */
export const LOCAL_STEPS: StepId[] = ['repo', 'ext'];

/**
 * Which tsundoku the list is for: the self-hosted server (`self`), the web
 * edition in a browser tab (`web`), or the web edition inside the phone app,
 * where it is LOCAL (`local`; src/lib/server/edition.ts says how a server
 * knows).
 */
export type Edition = 'self' | 'web' | 'local';

/**
 * - `todo`: open to be done (and SKIP).
 * - `done`: ticked by itself, with a quiet link to where it was done.
 * - `skipped`: the friend said no; UNDO brings it back.
 * - `blocked`: waits on another step (02 on 01, FIRST READ on 02). No SKIP:
 *   skipping the step it waits on is the way to say no.
 */
export type StepState = 'todo' | 'done' | 'skipped' | 'blocked';

export type StartFacts = {
	repositories: number;
	/** Extensions and novel plugins installed. */
	installed: number;
	/**
	 * Series a scan or a backup brought into the library, that the viewer may
	 * see. Not one ADD made: that's 06's, and would tick 03 for nothing.
	 */
	series: number;
	/** Servers of the reader's own (OPDS) added: either this or a folder ticks 01. */
	servers: number;
	/** Phones paired over Wi-Fi, and phones or tablets that have checked in at all. */
	phones: number;
	/** Browsing records: series opened from a source and read or watched there, not added. */
	records: number;
	/** Series ADD (or ADD AND DOWNLOAD) put in the library from a source. */
	added: number;
	/** Chapters and episodes waiting in the queue, and ones tsundoku has downloaded. */
	queued: number;
	downloaded: number;
};

export type Step = {
	id: StepId;
	n: string;
	part: PartId;
	title: string;
	optional: boolean;
	state: StepState;
	/** The meta line under the title (shown uppercase). */
	meta: string;
	/** The phone's shorter meta line, where it has one. */
	short: string;
	/** Skipped because this step was (02 with 01; 05 to 07 with 01 or 02): no UNDO of its own. */
	with: StepId | null;
};

export type Part = {
	id: PartId;
	name: string;
	/** The folded row's title, when the part is finished. */
	title: string;
	steps: Step[];
	done: number;
	skipped: number;
	finished: boolean;
	/**
	 * Finished, and folded to one row. A part gone wholly with another step's
	 * skip stays open, its rows saying why.
	 */
	folds: boolean;
	/** The part's head, right side: "2 OF 4 DONE · ANY ORDER", "AFTER 02", "3 SKIPPED WITH 02". */
	line: string;
	/** The folded row's meta: "3 done · 1 skipped · repository, extension, phone". */
	fold: string;
	foldShort: string;
};

export type StartView = {
	/** The web edition's variant (`WEB_STEPS`): its count is part one's. */
	web?: true;
	/** THIS PHONE's variant (`LOCAL_STEPS`), the web edition inside the phone app. */
	local?: true;
	/** What it was made from: the band says how many chapters were queued. */
	facts: StartFacts;
	steps: Step[];
	parts: Part[];
	/** Done, not counting skipped. */
	done: number;
	skipped: number;
	/** Every step done or skipped: the list stops appearing by itself. */
	finished: boolean;
};

const TITLES: Record<StepId, () => string> = {
	repo: m.start_title_repo,
	ext: m.start_title_ext,
	library: m.start_title_library,
	phone: m.start_title_phone,
	find: m.start_title_find,
	add: m.start_title_add,
	download: m.start_title_download
};

const nOfIn = (list: StepId[], id: StepId) => String(list.indexOf(id) + 1).padStart(2, '0');
const nOf = (id: StepId) => nOfIn(STEPS, id);

/** The skips as kept (a JSON list of step ids), whatever was there. */
export function parseSkipped(raw: string): StepId[] {
	try {
		const v = JSON.parse(raw || '[]') as unknown;
		return Array.isArray(v) ? STEPS.filter((s) => v.includes(s)) : [];
	} catch {
		return [];
	}
}

/** What ticks each step. Done wins: a later FIRST READ step ticks the ones before it. */
function doneOf(f: StartFacts): Record<StepId, boolean> {
	const download = f.queued + f.downloaded > 0;
	const add = f.added > 0 || download;
	return {
		repo: f.repositories > 0,
		ext: f.installed > 0,
		library: f.series > 0 || f.servers > 0,
		phone: f.phones > 0,
		find: f.records > 0 || add,
		add,
		download
	};
}

export function startView(f: StartFacts, skipped: StepId[], edition: Edition = 'self'): StartView {
	if (edition === 'web') return webStartView(f, skipped);
	if (edition === 'local') return localStartView(f);
	const skip = new Set(skipped);
	const done = doneOf(f);
	// A step a skipped one takes with it: 02 goes with 01, FIRST READ with 01 or 02.
	const goneWith = (id: StepId): StepId | null => {
		if (done[id]) return null;
		if (id === 'ext') return skip.has('repo') && !done.repo ? 'repo' : null;
		if (partOf(id) === 'read') {
			if (skip.has('repo') && !done.repo && !done.ext) return 'repo';
			if (skip.has('ext') && !done.ext) return 'ext';
		}
		return null;
	};
	const steps = STEPS.map((id): Step => {
		const w = goneWith(id);
		const state: StepState = done[id]
			? 'done'
			: skip.has(id) || w
				? 'skipped'
				: (id === 'ext' && !done.repo) || (partOf(id) === 'read' && !done.ext)
					? 'blocked'
					: 'todo';
		const meta = metaOf(id, state, f, w, done);
		return {
			id,
			n: nOf(id),
			part: partOf(id),
			title: TITLES[id](),
			optional: id === 'library',
			state,
			meta,
			short: state === 'todo' ? (shortOf(id) ?? meta) : meta,
			with: w
		};
	});
	const parts = (['setup', 'read'] as PartId[]).map((p) => partView(p, steps));
	const doneN = steps.filter((s) => s.state === 'done').length;
	const skippedN = steps.filter((s) => s.state === 'skipped').length;
	return {
		facts: f,
		steps,
		parts,
		done: doneN,
		skipped: skippedN,
		finished: doneN + skippedN === steps.length
	};
}

/** The web edition's steps (`WEB_STEPS`), each ticked as the self-hosted ones are. */
function webStartView(f: StartFacts, skipped: StepId[]): StartView {
	const skip = new Set(skipped.filter((id) => WEB_STEPS.includes(id)));
	const done = doneOf(f);
	// In order: the extension waits on a repository, find and add on an extension.
	const waitsOn = (id: StepId): StepId | null =>
		id === 'ext' ? 'repo' : id === 'find' || id === 'add' ? 'ext' : null;
	const goneWith = (id: StepId): StepId | null => {
		if (done[id]) return null;
		let w = waitsOn(id);
		while (w) {
			if (skip.has(w) && !done[w]) return w;
			w = waitsOn(w);
		}
		return null;
	};
	const steps = WEB_STEPS.map((id): Step => {
		const w = goneWith(id);
		const before = waitsOn(id);
		const state: StepState = done[id]
			? 'done'
			: skip.has(id) || w
				? 'skipped'
				: before && !done[before]
					? 'blocked'
					: 'todo';
		const n = nOfIn(WEB_STEPS, id);
		const meta =
			id === 'library'
				? state === 'done'
					? m.start_meta_done_folder({ count: f.series, n: num(f.series) })
					: state === 'skipped'
						? m.start_meta_skipped()
						: m.start_meta_todo_folder_pick()
				: state === 'skipped' && w
					? m.start_meta_skipped_with({ n: nOfIn(WEB_STEPS, w) })
					: state === 'blocked'
						? m.start_part_after({ n: nOfIn(WEB_STEPS, before!) })
						: metaOf(id, state, f, null, done);
		return {
			id,
			n,
			part: webPartOf(id),
			title: id === 'library' ? m.start_title_folder() : TITLES[id](),
			optional: false,
			state,
			meta,
			short: state === 'todo' ? (shortOf(id) ?? meta) : meta,
			with: w
		};
	});
	const own = steps.filter((s) => s.part === 'setup');
	const web = steps.filter((s) => s.part === 'read');
	const count = (list: Step[], state: StepState) => list.filter((s) => s.state === state).length;
	const parts: Part[] = [
		{
			id: 'setup',
			name: m.start_part_files(),
			title: m.start_part_files_title(),
			steps: own,
			done: count(own, 'done'),
			skipped: count(own, 'skipped'),
			finished: count(own, 'done') + count(own, 'skipped') === own.length,
			folds: false,
			line: m.start_count_phone({ done: count(own, 'done'), total: own.length }),
			fold: '',
			foldShort: ''
		},
		{
			id: 'read',
			name: m.start_part_web(),
			title: m.start_part_web_title(),
			steps: web,
			done: count(web, 'done'),
			skipped: count(web, 'skipped'),
			finished: count(web, 'done') + count(web, 'skipped') === web.length,
			// Folded by default, whatever its state: it is optional.
			folds: true,
			line: m.start_part_in_order({ done: count(web, 'done'), total: web.length }),
			fold: m.start_part_web_line({ count: web.length, n: num(web.length) }),
			foldShort: m.start_part_web_line({ count: web.length, n: num(web.length) })
		}
	];
	const doneN = count(steps, 'done');
	const skippedN = count(steps, 'skipped');
	return {
		web: true,
		facts: f,
		steps,
		parts,
		done: doneN,
		skipped: skippedN,
		finished: doneN + skippedN === steps.length
	};
}

/**
 * THIS PHONE's two steps (`LOCAL_STEPS`), ticked as the self-hosted ones are.
 * No skips: the design draws no SKIP, and a phone that wants only a
 * computer's library pairs one from the same screen. A skip kept from before
 * is the computer's setting, never this library's, so none is read.
 */
function localStartView(f: StartFacts): StartView {
	const done = doneOf(f);
	const steps = LOCAL_STEPS.map((id): Step => {
		const state: StepState = done[id] ? 'done' : id === 'ext' && !done.repo ? 'blocked' : 'todo';
		const meta = metaOf(id, state, f, null, done);
		return {
			id,
			n: nOfIn(LOCAL_STEPS, id),
			part: 'setup',
			title: TITLES[id](),
			optional: false,
			state,
			meta,
			short: meta,
			with: null
		};
	});
	const doneN = steps.filter((s) => s.state === 'done').length;
	const part: Part = {
		id: 'setup',
		name: m.start_head_local(),
		title: m.start_head_local(),
		steps,
		done: doneN,
		skipped: 0,
		finished: doneN === steps.length,
		folds: false,
		line: m.start_count_phone({ done: doneN, total: steps.length }),
		fold: '',
		foldShort: ''
	};
	return {
		local: true,
		facts: f,
		steps,
		parts: [part],
		done: doneN,
		skipped: 0,
		finished: part.finished
	};
}

function metaOf(
	id: StepId,
	state: StepState,
	f: StartFacts,
	w: StepId | null,
	done: Record<StepId, boolean>
): string {
	if (state === 'skipped')
		return w ? m.start_meta_skipped_with({ n: nOf(w) }) : m.start_meta_skipped();
	if (state === 'blocked')
		return id === 'ext' ? m.start_meta_blocked() : m.start_meta_blocked_read();
	if (state === 'done')
		return {
			repo: () => m.start_meta_done_repo({ count: f.repositories, n: num(f.repositories) }),
			ext: () => m.start_meta_done_ext({ count: f.installed, n: num(f.installed) }),
			library: () =>
				f.series === 0 && f.servers > 0
					? m.opds_start_meta_done({ count: f.servers, n: num(f.servers) })
					: m.start_meta_done_library({ count: f.series, n: num(f.series) }),
			phone: m.start_meta_done_phone,
			find: () =>
				f.records > 0
					? m.start_meta_done_find({ count: f.records, n: num(f.records) })
					: m.start_meta_done_with({ n: nOf(done.download && !f.added ? 'download' : 'add') }),
			add: () =>
				f.added > 0
					? m.start_meta_done_add({ count: f.added, n: num(f.added) })
					: m.start_meta_done_with({ n: nOf('download') }),
			download: () =>
				f.queued > 0
					? m.start_meta_done_queued({ count: f.queued, n: num(f.queued) })
					: m.start_meta_done_downloaded({ count: f.downloaded, n: num(f.downloaded) })
		}[id]();
	return {
		repo: m.start_meta_todo_repo,
		ext: m.start_meta_todo_ext,
		library: m.start_meta_todo_library,
		phone: m.start_meta_todo_phone,
		find: m.start_meta_todo_find,
		add: m.start_meta_todo_add,
		download: m.start_meta_todo_download
	}[id]();
}

/**
 * The import that ticked 03, as GET STARTED's done row names it
 * (`DONE · MIHON BACKUP · 382 SERIES` with IMPORT LOG →): the last import
 * that came in, counted as the viewer may see it. Null when no import has
 * brought a series the viewer can see, so a step ticked by a scan alone keeps
 * the scan's line.
 */
export type StartImport = { id: number; app: string; series: number };

const APP_NAMES: Record<string, string> = {
	mihon: 'Mihon',
	aniyomi: 'Aniyomi',
	lnreader: 'LNReader'
};

/** 03's done line when an import brought series in, else null (the step's own line stands). */
export function importDoneLine(imp: StartImport | null): string | null {
	if (!imp || imp.series <= 0) return null;
	// A library file is never a backup, so its line is its own.
	if (imp.app === 'tsundoku')
		return m.start_meta_done_file({ count: imp.series, n: num(imp.series) });
	const app = APP_NAMES[imp.app] ?? (imp.app || '?');
	return m.start_meta_done_import({ app, count: imp.series, n: num(imp.series) });
}

const shortOf = (id: StepId): string | null =>
	({
		find: m.start_meta_short_find,
		add: m.start_meta_short_add,
		download: m.start_meta_short_download
	})[id as 'find' | 'add' | 'download']?.() ?? null;

const FOLD_NAMES: Record<StepId, () => string> = {
	repo: m.start_fold_repo,
	ext: m.start_fold_ext,
	library: m.start_fold_library,
	phone: m.start_fold_phone,
	find: m.start_fold_find,
	add: m.start_fold_add,
	download: m.start_fold_download
};

function partView(id: PartId, all: Step[]): Part {
	const steps = all.filter((s) => s.part === id);
	const done = steps.filter((s) => s.state === 'done').length;
	const skipped = steps.filter((s) => s.state === 'skipped').length;
	const total = steps.length;
	const c = { done, total, skipped };
	let line: string;
	const gone = steps.find((s) => s.with)?.with ?? null;
	if (id === 'read' && steps.every((s) => s.state === 'blocked'))
		line = m.start_part_after({ n: nOf('ext') });
	else if (gone && steps.every((s) => s.with === gone))
		line = m.start_part_skipped_with({ count: total, n: nOf(gone) });
	else if (skipped) line = m.start_count_skipped(c);
	else line = id === 'setup' ? m.start_part_any(c) : m.start_part_in_order(c);
	const counts = [
		done ? m.start_fold_done({ count: done, n: num(done) }) : '',
		skipped ? m.start_fold_skipped({ count: skipped, n: num(skipped) }) : ''
	].filter(Boolean);
	const names = steps.filter((s) => s.state === 'done').map((s) => FOLD_NAMES[s.id]());
	return {
		id,
		name: id === 'setup' ? m.start_part_setup() : m.start_part_read(),
		title: id === 'setup' ? m.start_part_setup_title() : m.start_part_read_title(),
		steps,
		done,
		skipped,
		finished: done + skipped === total,
		folds: done + skipped === total && steps.some((s) => !s.with),
		line,
		fold: [...counts, names.join(', ')].filter(Boolean).join(' · '),
		foldShort: counts.join(' · ')
	};
}

/**
 * The step that opens by itself. FIRST READ's first step to do comes ahead
 * of SET UP's: once a source is installed, reading is what tsundoku was
 * installed for. Otherwise the first step still to do.
 */
export function firstOpen(v: StartView): StepId | null {
	// The web edition's own files come first; part two waits, folded.
	if (v.web) return v.steps.find((s) => s.part === 'setup' && s.state === 'todo')?.id ?? null;
	const read = v.steps.find((s) => s.part === 'read' && s.state === 'todo');
	return (read ?? v.steps.find((s) => s.state === 'todo'))?.id ?? null;
}

/** SKIP and UNDO, as the kept list. What a skip takes with it is `with`, worked out, never kept. */
export function withSkip(skipped: StepId[], id: StepId, on: boolean): StepId[] {
	const s = new Set(skipped);
	if (on) s.add(id);
	else s.delete(id);
	return STEPS.filter((x) => s.has(x));
}

/** The head's count: "2 OF 7 DONE", with skips said when there are some. */
export function countLine(v: StartView, phone = false): string {
	// The web edition counts part one: `0 OF 1`, optional steps never unfinished.
	// THIS PHONE's two steps say `0 OF 2` wherever they are.
	if (v.local) return m.start_count_phone({ done: v.done, total: v.steps.length });
	if (v.web) return m.start_count_phone({ done: v.parts[0].done, total: v.parts[0].steps.length });
	const c = { done: v.done, total: v.steps.length, skipped: v.skipped };
	if (phone) return v.skipped ? m.start_count_phone_skipped(c) : m.start_count_phone(c);
	return v.skipped ? m.start_count_skipped(c) : m.start_count(c);
}

/** SET UP finished first, FIRST READ still open: the list's head turns to it. */
export function readLeads(v: StartView): boolean {
	// The web edition's part two is optional: the head stays YOUR FILES'.
	// THIS PHONE's list has no FIRST READ part at all.
	if (v.web || v.local) return false;
	const [setup, read] = v.parts;
	return setup.finished && !read.finished;
}

// ---- what FIRST READ's open steps show ----

export type FirstReadSource = {
	id: string;
	label: string;
	/** The source family's kind: `SOURCE_KINDS` in the registry (doc/KINDS.md). */
	kind: SourceKind;
	lang: string;
};

/** What FIRST READ's open steps show beside their words. */
export type FirstReadExtras = {
	/** 05: the sources to search, or browse one. */
	sources: FirstReadSource[];
	/** 06: the last browsing record, whose preview OPEN → starts the trip on. */
	record: {
		previewId: string;
		title: string;
		source: string;
		anime: boolean;
		/** Where it stands: the entry ▶ CONTINUE opens, and of how many. */
		at: number;
		total: number;
		/** ▶ CONTINUE's line: the entry's label, and the page for a chapter left partway. */
		label: string;
		page: number | null;
	} | null;
	/** 07: the series 06 added, or the library's most recent. */
	pick: {
		id: number;
		title: string;
		anime: boolean;
		total: number;
		downloaded: number;
		/** Unread, with no file: what FIRST 10 and ALL take. */
		missing: number;
	} | null;
};

// ---- the way back -----------------------------------------------------------------

/** FIRST READ's screens: the search, a source's BROWSE, the preview, the series, DOWNLOADS. */
const READ_PATHS = ['/downloads/search', '/browse', '/downloads/source/', '/series/', '/downloads'];

export type TrailDef = {
	/** The screens a trip lasts across, by path prefix. */
	paths: string[];
	/** Screens the trip goes on through without a band (the reader shows nothing else). */
	through?: string[];
	/** Paths under `paths` that aren't the trip's. */
	not?: string[];
	href: string;
	doing: () => string;
};

/**
 * The way back: where each step sends
 * the friend, and what the band on that screen says. Only the steps whose
 * work is on another screen.
 */
export const TRAIL: Partial<Record<StepId, TrailDef>> = {
	repo: {
		paths: ['/browse/extensions'],
		href: '/browse/extensions?tab=repos',
		doing: m.start_ticks_repo
	},
	ext: {
		paths: ['/browse/extensions'],
		href: '/browse/extensions?tab=available',
		doing: m.start_ticks_ext
	},
	// 03's OPEN A FILE → and IMPORT A BACKUP →: the pick screen and the file's own page
	// (`/import/<id>`: its preview, its progress, its result, where the step
	// ticks). Uploading posts to `/import/upload` and lands on `/import/<id>`,
	// so the trip lasts across it. IMPORT LOG is not the trip's screen and
	// draws no band, but a look at it from the result does not end the trip.
	library: {
		paths: ['/import'],
		not: ['/import/log'],
		through: ['/import/log'],
		href: '/import',
		doing: m.start_ticks_scan
	},
	phone: {
		paths: ['/settings'],
		href: '/settings#s-devices',
		doing: m.start_ticks_phone
	},
	find: {
		paths: READ_PATHS,
		through: ['/read/'],
		not: ['/browse/extensions'],
		href: '/downloads/search',
		doing: m.start_doing_find
	},
	add: {
		paths: READ_PATHS,
		through: ['/read/'],
		not: ['/browse/extensions'],
		href: '/downloads/search',
		doing: m.start_doing_add
	},
	download: {
		paths: READ_PATHS,
		through: ['/read/'],
		not: ['/browse/extensions'],
		href: '/downloads',
		doing: m.start_doing_download
	}
};

const under = (path: string, prefixes: string[] | undefined) =>
	!!prefixes?.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));

/** Whether a trip for this step shows its band on this path. */
export function trailHere(id: StepId, path: string): boolean {
	const t = TRAIL[id];
	return !!t && under(path, t.paths) && !under(path, t.not);
}

/** Whether a trip for this step lasts onto this path (its screens, and the reader). */
export function trailLasts(id: StepId, path: string): boolean {
	return trailHere(id, path) || under(path, TRAIL[id]?.through);
}

/** What the band says once the step it was opened for ticks. */
export function trailDone(v: StartView, id: StepId): { a: string; b: string } {
	const s = v.steps.find((x) => x.id === id)!;
	const word = {
		repo: m.start_done_word_repo,
		ext: m.start_done_word_ext,
		library: m.start_done_word_library,
		phone: m.start_done_word_phone,
		find: m.start_done_word_find,
		add: m.start_done_word_add,
		download: m.start_done_word_download
	}[id]();
	return { a: m.start_trail_done({ n: s.n, word }), b: stillOpen(v) };
}

function stillOpen(v: StartView): string {
	const next = v.steps.find((x) => x.state === 'todo');
	return next
		? m.start_trail_still_open({ n: next.n, title: upper(next.title) })
		: m.start_trail_all_done();
}

export type ReadTrail = {
	/** `arrive`: nothing ticked yet on this trip; `ticked`: one did, another is next; `done`: FIRST READ is finished. */
	mode: 'arrive' | 'ticked' | 'done';
	a: string;
	b: string;
	/** The phone's band: "06 OF 07". */
	short: string;
	/** The control the next step means, ringed in accent on its screen. */
	ring: 'add' | 'download' | null;
	/** The step that ticked on this trip, if one did. */
	ticked: StepId | null;
};

/**
 * FIRST READ's band: one band for the whole part,
 * moving on as each step ticks. `before` is which of its steps were done
 * when the trip began, so a tick on this trip is told apart from one done
 * long ago. `prefix` is what the screen adds ahead of the next step (the
 * series just added: "140 CHAPTERS · NONE DOWNLOADED").
 */
export function readTrail(v: StartView, before: StepId[], prefix = ''): ReadTrail {
	const f = v.facts;
	const read = v.parts[1];
	const total = String(v.steps.length).padStart(2, '0');
	const ticked =
		[...read.steps].reverse().find((s) => s.state === 'done' && !before.includes(s.id))?.id ?? null;
	const next = read.steps.find((s) => s.state === 'todo') ?? null;
	const ring = next?.id === 'add' ? 'add' : next?.id === 'download' ? 'download' : null;
	const tickedWord = (id: StepId) =>
		id === 'download'
			? f.queued > 0
				? m.start_done_word_queued({ count: f.queued, n: num(f.queued) })
				: m.start_done_word_downloaded({ count: f.downloaded, n: num(f.downloaded) })
			: id === 'add'
				? m.start_done_word_add()
				: m.start_done_word_find();
	const lead = (s: string) => (prefix ? `${prefix} · ${s}` : s);
	if (read.finished) {
		const last = ticked ?? [...read.steps].reverse().find((s) => s.state === 'done')?.id ?? null;
		const a = last
			? m.start_trail_done({ n: nOf(last), word: tickedWord(last) })
			: m.start_trail_all_done();
		return {
			mode: 'done',
			a: m.start_trail_part_done({ a }),
			b: stillOpen(v),
			short: m.start_trail_short({ n: last ? nOf(last) : nOf('download'), total }),
			ring: null,
			ticked: last
		};
	}
	const n = next ? next.n : nOf('find');
	if (ticked && next)
		return {
			mode: 'ticked',
			a: m.start_trail_done({ n: nOf(ticked), word: tickedWord(ticked) }),
			b: lead(m.start_trail_now({ n, total, doing: nowDoing(next.id) })),
			short: m.start_trail_short({ n, total }),
			ring,
			ticked
		};
	return {
		mode: 'arrive',
		a: m.start_trail_read_step({ n, total, title: upper(next ? next.title : '') }),
		b: lead(next ? TRAIL[next.id]!.doing() : ''),
		short: m.start_trail_short({ n, total }),
		ring,
		ticked: null
	};
}

const nowDoing = (id: StepId) =>
	id === 'download' ? m.start_now_download() : (TRAIL[id]?.doing() ?? '');
