/**
 * KEEP ON PHONE (doc/OFFLINE.md, "Kept on the phone"): the phone and tablet
 * app copies a computer's chapters into its own storage as real files, which
 * stay until they are removed there. The app does the copying, in a queue
 * that outlives the app (KeepQueue.kt, KeepService.kt); a page only asks it
 * and draws what it says, through the bridge's `keep*` calls
 * (doc/ANDROID.md, "The bridge and its guard").
 *
 * Every read here is null where there is no keeper: a browser, the TV, an
 * APK from before KEEP, or a page the bridge refuses. A screen draws nothing
 * of KEEP for null, so the computer's browser and the TV keep today's
 * ↓ CACHE and nothing of this appears.
 */
import { call, callWithin, send } from '$lib/app/bridge';
import { m } from '$lib/paraglide/messages';
import { num } from '$lib/i18n/format';
import { formatBytes } from '$lib/library/series';

/** What the app answers for one item (a chapter, a book, an episode). */
export type KeepItemState = {
	s: 'kept' | 'copying' | 'waiting' | 'paused' | 'failed';
	/** Copying: how much of it is in, 0..1. */
	p?: number;
	/** Failed: why. */
	r?: KeepReason;
	/** A kept item whose newer copy is on its way: 0..1, or -1 while it waits. */
	newer?: number;
};

export type KeepReason = 'offline' | 'gone' | 'error' | 'limit' | 'full';

/** Why the whole queue is not copying. */
export type KeepWait = 'wifi' | 'limit' | 'full' | 'offline' | 'paused' | null;

export type KeepQueue = {
	/** The batch: every item picked since the queue last emptied, and how many are in. */
	items: number;
	done: number;
	bytes: number;
	doneBytes: number;
	series: number;
	paused: boolean;
	waiting: KeepWait;
	failed: number;
	network: 'wifi' | 'data' | 'none';
};

export type KeepSeries = {
	whole: boolean;
	paused: boolean;
	kept: number;
	bytes: number;
	/** Items of this series in the queue's batch, and how many of them are in. */
	queued: number;
	done: number;
	qBytes: number;
	qDone: number;
	failed: number;
	/** Kept items the computer last said were read. */
	read: number;
	items: Record<string, KeepItemState>;
};

export type KeepMeter = {
	/** The limit in bytes; 0 is NONE. */
	limit: number;
	/** What the app always leaves free on the device. */
	reserve: number;
	/** Every byte kept, from every computer. */
	kept: number;
	/** The device's free bytes; -1 where the app cannot say. */
	free: number;
	data: KeepData;
	queue: KeepQueue;
};

export type KeepState = KeepMeter & { series: Record<string, KeepSeries> };

export type KeepListRow = {
	origin: string;
	server: string;
	id: number;
	title: string;
	kind: string;
	unit: KeepUnit;
	kept: number;
	bytes: number;
	read: number;
	queued: number;
	done: number;
	qBytes: number;
	qDone: number;
	failed: number;
	paused: boolean;
	whole: boolean;
};

export type KeepList = KeepMeter & { series: KeepListRow[] };

export type KeepUnit = 'chapter' | 'book' | 'episode';
export type KeepData = 'no' | 'chapters' | 'all';

/** The four limits SETTINGS › 09 offers, and NONE (0). */
const GB = 1_000_000_000;
export const LIMITS = [4 * GB, 8 * GB, 16 * GB, 32 * GB, 0] as const;
export const DATA_CHOICES: KeepData[] = ['no', 'chapters', 'all'];

/** A plan's item, as the computer's `/api/keep/series/<id>` answers it (src/lib/server/keep.ts). */
export type PlanItem = {
	id: number;
	entries: number[];
	label: string;
	bytes: number;
	read: boolean;
};

export type KeepPlan = { id: number; unit: KeepUnit; items: PlanItem[] };

/** A `keep` or `keepSweep` goes to the computer before it answers: a plan, or every kept series' state. */
export const KEEP_CALL_MS = 30_000;

const n = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const b = (v: unknown) => v === true;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const WAITS = new Set(['wifi', 'limit', 'full', 'offline', 'paused']);
const STATES = new Set(['kept', 'copying', 'waiting', 'paused', 'failed']);
const REASONS = new Set(['offline', 'gone', 'error', 'limit', 'full']);
const UNITS = new Set(['chapter', 'book', 'episode']);

function queueOf(v: unknown): KeepQueue {
	const q = obj(v);
	const net = str(q.network);
	return {
		items: n(q.items),
		done: n(q.done),
		bytes: n(q.bytes),
		doneBytes: n(q.doneBytes),
		series: n(q.series),
		paused: b(q.paused),
		waiting: WAITS.has(str(q.waiting)) ? (q.waiting as KeepWait) : null,
		failed: n(q.failed),
		network: net === 'wifi' || net === 'data' ? net : 'none'
	};
}

function meterOf(o: Record<string, unknown>): KeepMeter {
	const data = str(o.data);
	return {
		limit: n(o.limit),
		reserve: n(o.reserve),
		kept: n(o.kept),
		free: n(o.free, -1),
		data: (DATA_CHOICES as string[]).includes(data) ? (data as KeepData) : 'no',
		queue: queueOf(o.queue)
	};
}

function itemOf(v: unknown): KeepItemState | null {
	const i = obj(v);
	if (!STATES.has(str(i.s))) return null;
	const out: KeepItemState = { s: i.s as KeepItemState['s'] };
	if (typeof i.p === 'number') out.p = Math.max(0, Math.min(1, i.p));
	if (REASONS.has(str(i.r))) out.r = i.r as KeepReason;
	if (typeof i.newer === 'number') out.newer = i.newer;
	return out;
}

function seriesOf(v: unknown): KeepSeries {
	const s = obj(v);
	const items: Record<string, KeepItemState> = {};
	for (const [id, raw] of Object.entries(obj(s.items))) {
		const it = itemOf(raw);
		if (it) items[id] = it;
	}
	return {
		whole: b(s.whole),
		paused: b(s.paused),
		kept: n(s.kept),
		bytes: n(s.bytes),
		queued: n(s.queued),
		done: n(s.done),
		qBytes: n(s.qBytes),
		qDone: n(s.qDone),
		failed: n(s.failed),
		read: n(s.read),
		items
	};
}

function parseJson(answer: string | null): Record<string, unknown> | null {
	if (!answer) return null;
	try {
		const v: unknown = JSON.parse(answer);
		return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** `keepState`'s answer, or null for none (no keeper, refused, not JSON). */
export function parseKeepState(answer: string | null): KeepState | null {
	const o = parseJson(answer);
	if (!o) return null;
	const series: Record<string, KeepSeries> = {};
	for (const [id, s] of Object.entries(obj(o.series))) series[id] = seriesOf(s);
	return { ...meterOf(o), series };
}

/** `keepList`'s answer, largest first, or null. */
export function parseKeepList(answer: string | null): KeepList | null {
	const o = parseJson(answer);
	if (!o) return null;
	const rows: KeepListRow[] = [];
	for (const raw of Array.isArray(o.series) ? o.series : []) {
		const r = obj(raw);
		const id = n(r.id, -1);
		if (id <= 0 || !str(r.origin)) continue;
		const s = seriesOf(r);
		rows.push({
			origin: str(r.origin),
			server: str(r.server),
			id,
			title: str(r.title),
			kind: str(r.kind),
			unit: UNITS.has(str(r.unit)) ? (r.unit as KeepUnit) : 'chapter',
			kept: s.kept,
			bytes: s.bytes,
			read: s.read,
			queued: s.queued,
			done: s.done,
			qBytes: s.qBytes,
			qDone: s.qDone,
			failed: s.failed,
			paused: s.paused,
			whole: s.whole
		});
	}
	rows.sort((x, y) => y.bytes - x.bytes || x.title.localeCompare(y.title));
	return { ...meterOf(o), series: rows };
}

// ---- the calls ------------------------------------------------------------------------

const here = () => (typeof location === 'undefined' ? '' : location.origin);

/** What this computer's series keep on the phone; null where nothing keeps. */
export async function readKeepState(origin = here()): Promise<KeepState | null> {
	return parseKeepState(await call('keepState', origin));
}

/** Everything kept, every computer's: ON THIS PHONE. */
export async function readKeepList(): Promise<KeepList | null> {
	return parseKeepList(await call('keepList'));
}

/**
 * KEEP: these items, or the series whole (`all`: what the computer
 * downloads later is copied as it arrives). True once the app has queued
 * them; false where it could not read the series' plan or refused.
 */
export async function keepItems(seriesId: number, which: number[] | 'all'): Promise<boolean> {
	const arg = which === 'all' ? 'all' : JSON.stringify(which);
	return (await callWithin(KEEP_CALL_MS, 'keep', here(), String(seriesId), arg)) === '1';
}

/** REMOVE FROM PHONE: these items, the series' read ones, or all of it. Works offline. */
export async function unkeepItems(
	seriesId: number,
	which: number[] | 'all' | 'read',
	origin = here()
): Promise<boolean> {
	const arg = typeof which === 'string' ? which : JSON.stringify(which);
	return (await call('unkeep', origin, String(seriesId), arg)) === '1';
}

/** SETTINGS › 09's REMOVE ALL: everything, from every computer. */
export async function unkeepEverything(): Promise<boolean> {
	return (await call('unkeep', '', '', 'all')) === '1';
}

export type KeepAction = 'pause' | 'resume' | 'retry' | 'data' | 'stop';

/** PAUSE, RESUME, TRY AGAIN, COPY NOW ON DATA, STOP AND REMOVE: one series, or with none, all. */
export function keepControl(action: KeepAction, seriesId?: number, origin = here()): void {
	send('keepControl', action, seriesId ? origin : '', seriesId ? String(seriesId) : '');
}

export async function readKeepSettings(): Promise<{ limit: number; data: KeepData } | null> {
	const o = parseJson(await call('keepSettings'));
	if (!o) return null;
	const data = str(o.data);
	return {
		limit: n(o.limit),
		data: (DATA_CHOICES as string[]).includes(data) ? (data as KeepData) : 'no'
	};
}

export function setKeepLimit(bytes: number): void {
	send('keepSet', 'limit', String(bytes));
}

export function setKeepData(data: KeepData): void {
	send('keepSet', 'data', data);
}

/**
 * Ask the app to let go of what the computer now hides: `origin` "" asks
 * every computer it knows. `deep` also reads the plans of what stays (the
 * new chapters of a series kept whole, a newer copy), a request a series,
 * so the page after every screen asks the shallow one: one request a
 * computer. Answers how many series went, or -1 for no answer.
 */
export async function keepSweep(origin = here(), deep = false): Promise<number> {
	const said = await callWithin(KEEP_CALL_MS, 'keepSweep', origin, deep ? 'deep' : '');
	// "" is a refusal (the TV, a page the guard turned away), not a sweep that let go of none.
	const count = said === null || said === '' ? NaN : Number(said);
	return Number.isFinite(count) ? count : -1;
}

/** This computer's plan for a series: each item's size before anything is pressed. */
export async function readPlan(
	seriesId: number,
	fetcher: typeof fetch = fetch
): Promise<KeepPlan | null> {
	try {
		const res = await fetcher(`/api/keep/series/${seriesId}`, { credentials: 'same-origin' });
		if (!res.ok) return null;
		const p = obj(await res.json());
		const items: PlanItem[] = [];
		for (const raw of Array.isArray(p.items) ? p.items : []) {
			const i = obj(raw);
			const id = n(i.id, -1);
			if (id <= 0) continue;
			items.push({
				id,
				entries: Array.isArray(i.entries) ? i.entries.filter((e) => typeof e === 'number') : [id],
				label: str(i.label),
				bytes: n(i.bytes, -1),
				read: b(i.read)
			});
		}
		return {
			id: n(p.id),
			unit: UNITS.has(str(p.unit)) ? (p.unit as KeepUnit) : 'chapter',
			items
		};
	} catch {
		return null;
	}
}

// ---- what the screens say -------------------------------------------------------------

/** The size of some items, or "" where any of them is unknown. */
export function sizeOf(items: PlanItem[]): string {
	if (!items.length) return '';
	let total = 0;
	for (const i of items) {
		if (i.bytes < 0) return '';
		total += i.bytes;
	}
	return formatBytes(total);
}

/** Room left under the limit, -1 for NONE (only the phone's free space binds then). */
export function roomLeft(meter: KeepMeter): number {
	const byFree = meter.free < 0 ? Infinity : Math.max(0, meter.free - meter.reserve);
	const byLimit = meter.limit > 0 ? Math.max(0, meter.limit - meter.kept) : Infinity;
	const room = Math.min(byFree, byLimit);
	return room === Infinity ? -1 : room;
}

/** The items, in order, that fit in [room] bytes (all of them for -1); an unknown size counts as none. */
export function thatFit<T extends { bytes: number }>(items: T[], room: number): T[] {
	if (room < 0) return items;
	const out: T[] = [];
	let used = 0;
	for (const i of items) {
		const size = Math.max(0, i.bytes);
		if (used + size > room) break;
		used += size;
		out.push(i);
	}
	return out;
}

/** "this phone" or "this tablet", in the words that read it: PHONE or TABLET. */
export const deviceWord = (tablet: boolean) => (tablet ? m.keep_tablet() : m.keep_phone());

/** The line under SELECT's bar: 66 MB · 9.4 GB LEFT UNDER 16 GB. */
export function selectLine(adds: PlanItem[], meter: KeepMeter): string {
	const size = sizeOf(adds);
	if (!size) return '';
	const room = roomLeft(meter);
	const after = room < 0 ? -1 : room - adds.reduce((t, i) => t + Math.max(0, i.bytes), 0);
	if (after < 0 && room >= 0) return m.keep_select_over({ size });
	if (room < 0 || meter.limit === 0) return m.keep_select_adds({ size });
	return m.keep_select_left({
		size,
		left: formatBytes(Math.max(0, after)) || '0 B',
		limit: formatBytes(meter.limit)
	});
}

/** The words for an item's reason, in the row's meta. */
export function reasonWords(r: KeepReason | undefined, tablet: boolean): string {
	switch (r) {
		case 'offline':
			return m.keep_why_offline();
		case 'gone':
			return m.keep_why_gone();
		case 'limit':
			return m.keep_why_limit();
		case 'full':
			return tablet ? m.keep_why_full_tablet() : m.keep_why_full_phone();
		default:
			return m.keep_why_error();
	}
}

/** The queue's band, or null with nothing to say: ↓ KEEPING 3 SERIES · 14 OF 40, and why it waits. */
export function queueBand(
	meter: KeepMeter
): { title: string; detail: string; bar: number | null; wait: KeepWait } | null {
	const q = meter.queue;
	const left = q.items - q.done;
	if (left <= 0 && q.failed <= 0) return null;
	const bytesLeft = formatBytes(Math.max(0, q.bytes - q.doneBytes)) || '0 B';
	const bar = q.items > 0 ? q.done / q.items : 0;
	const net =
		q.network === 'wifi' ? m.keep_on_wifi() : q.network === 'data' ? m.keep_on_data() : '';
	if (left <= 0)
		return {
			title: m.keep_band_failed({ n: num(q.failed) }),
			detail: m.keep_band_failed_detail(),
			bar: null,
			wait: null
		};
	switch (q.waiting) {
		case 'paused':
			return {
				title: m.keep_band_paused({ n: num(left) }),
				detail: m.keep_band_paused_detail({ size: bytesLeft }),
				bar,
				wait: 'paused'
			};
		case 'wifi':
			return {
				title: m.keep_band_wifi({ n: num(left) }),
				detail: m.keep_band_wifi_detail({ size: bytesLeft }),
				bar: null,
				wait: 'wifi'
			};
		case 'limit':
			return {
				title: m.keep_band_limit({ limit: formatBytes(meter.limit), n: num(left) }),
				detail: m.keep_band_room(),
				bar: null,
				wait: 'limit'
			};
		case 'full':
			return {
				title: m.keep_band_full({ n: num(left) }),
				detail: m.keep_band_room(),
				bar: null,
				wait: 'full'
			};
		case 'offline':
			return {
				title: m.keep_band_offline({ n: num(left) }),
				detail: m.keep_band_offline_detail(),
				bar,
				wait: 'offline'
			};
		default:
			return {
				title: m.keep_band_keeping({
					series: num(q.series),
					done: num(q.done),
					items: num(q.items)
				}),
				detail: [
					m.keep_band_bytes({
						done: formatBytes(q.doneBytes) || '0 B',
						of: formatBytes(q.bytes) || '0 B'
					}),
					net
				]
					.filter(Boolean)
					.join(' · '),
				bar,
				wait: null
			};
	}
}

/** "24 CH.", "2 EP.", "1 BOOK": what a kept series holds, by its unit. */
export function unitCount(count: number, unit: KeepUnit): string {
	const n = num(count);
	if (unit === 'episode') return m.keep_n_ep({ n });
	if (unit === 'book') return count === 1 ? m.keep_n_book({ n }) : m.keep_n_books({ n });
	return m.keep_n_ch({ n });
}
