<script lang="ts">
	import { enhance } from '$app/forms';
	import { beforeNavigate, goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { ActionResult, BeforeNavigate, SubmitFunction } from '@sveltejs/kit';
	import { onMount, tick, untrack } from 'svelte';
	import { backLink, entryBehind } from '$lib/back';
	import Band from '$lib/components/chrome/Band.svelte';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Badge from '$lib/components/content/Badge.svelte';
	import Cover from '$lib/components/content/Cover.svelte';
	import { num } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';
	import { sheetMeta } from '$lib/library/labels';
	import {
		bookCoverSrc,
		coverSrc,
		seriesHref,
		volumeCoverSrc,
		workCoverSrc
	} from '$lib/library/links';
	import {
		AUTOMATIC,
		coverSign,
		isChosen,
		sameCover,
		type CoverChoice,
		type CoverOf
	} from '$lib/library/cover-pick';
	import { clock } from '$lib/library/tracking';
	import { changesWithSave, type Kind } from '$lib/library/kinds';
	import {
		CELL_STATUS,
		CELLS,
		editOf,
		FACTS,
		factsIn,
		foldName,
		foldText,
		newerWord,
		openedFacts,
		refusalsOf,
		same,
		sourceWord,
		statusCell,
		type Conflict,
		type Fact,
		type KindChanged,
		type Refusal,
		type SeriesFacts,
		type SeriesUndo,
		type StatusCell,
		type Told
	} from '$lib/library/series-edit';
	import { offline } from '$lib/offline.svelte';
	import { m } from '$lib/paraglide/messages';
	import { editionHere } from '$lib/web/room';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import { takenOver } from '$lib/web/takeover';
	import { noAnswer, noChange, SERVER_OUT, unsure } from '$lib/web/words';
	import KindSheet from '../../../routes/series/[id]/KindSheet.svelte';
	import type { EditView } from '../../../routes/series/[id]/edit/view.server';
	import type { WorkEditView } from '../../../routes/work/[id]/edit/view.server';
	import { keepDraft } from './draft';
	import { holdEdit, holdWork, type HeldEdit } from './held.svelte';
	import CoverPicker, { type CoverPick, type WayCell } from './CoverPicker.svelte';
	import CoverTile from './CoverTile.svelte';
	import KindGroup from './KindGroup.svelte';
	import LeaveSheet from './LeaveSheet.svelte';
	import Whose from './Whose.svelte';
	import {
		automaticWords,
		cellWord,
		coverWords,
		day,
		directionWord,
		factList,
		factWord,
		partWord,
		refusalWord,
		statusWord
	} from './words';

	/**
	 * One series' title, other names, cover, kind, synopsis and status, saved as a whole
	 * (doc/SERIES.md, "The edit page"), or a Work's name, other names and cover
	 * (doc/WORKS.md, "Its names and its cover").
	 *
	 * **What is typed is this page's own.** It is taken from the load once:
	 * the layout refreshes every screen's data (a poll, another tab's write), and
	 * none of that may move a word under the person typing it.
	 */
	type Subject = (EditView & { work: null }) | WorkEditView;
	let { view, refused }: { view: Subject; refused: Refusal[] } = $props();

	const id = untrack(() => view.series.id);
	/** A Work's page: its name, other names and cover. It has no kind, synopsis or source of its own. */
	const work = untrack(() => view.work);
	const isWork = work !== null;
	const word = (f: Fact) => factWord(f, isWork);
	/** The facts the page opened with; a conflict that is settled moves the one it was about. */
	let base = $state.raw<SeriesFacts>(untrack(() => view.facts));
	let title = $state(untrack(() => base.title));
	let names = $state.raw<string[]>(untrack(() => base.names));
	let another = $state('');
	let description = $state(untrack(() => base.description));
	let status = $state(untrack(() => base.status));
	let keep = $state.raw<Partial<Record<Told, string>>>({});
	/**
	 * USE THE SOURCE'S was pressed on the title and it wasn't typed over since. Only a show's
	 * tells it from the same words typed (`editOf`).
	 */
	let asked = $state(false);
	const show = untrack(() => view.work === null && view.show);

	// ---- the cover ---------------------------------------------------------------------

	type Shown = { choice: CoverChoice; label: string };
	const PART = untrack(() => new Map(view.cover.parts.map((p) => [p.entry, p])));
	const parts = untrack(() => view.cover.parts);
	/** What is chosen for each cover, as the page opened; a conflict that is settled moves the one it was about. */
	let covers = $state.raw<Record<string, Shown>>(
		untrack(() => ({
			series: { choice: view.cover.own.choice, label: view.cover.own.label },
			...Object.fromEntries(parts.map((p) => [p.entry, { choice: p.choice, label: p.label }]))
		}))
	);
	const coverKey = (of: CoverOf) => String(of ?? 'series');
	const coverNow = (of: CoverOf): Shown => covers[coverKey(of)];
	/** The covers picked and not saved. */
	let picks = $state.raw<Record<string, { of: CoverOf; pick: CoverPick }>>({});
	/** Which cover group 03 is about: the series' own, or one book's or volume's. */
	let target = $state<CoverOf>(null);
	let picking = $state(false);
	const { volumes } = untrack(() => view.cover);
	const picked = $derived(picks[coverKey(target)]?.pick ?? null);
	const shownCover = $derived(coverNow(target));
	const automatic = $derived(
		automaticWords(target === null ? view.cover.automatic : PART.get(target)!.automatic)
	);
	const coverApi = isWork
		? resolve('/api/works/[id]/cover', { id: String(id) })
		: resolve('/api/series/[id]/cover', { id: String(id) });
	const partName = (of: CoverOf) => (of === null ? '' : partWord(volumes, PART.get(of)?.n ?? 0));

	/** The whole picture a choice is cut from. */
	function pickOf(c: Shown): CoverPick | null {
		if (!isChosen(c.choice)) return null;
		const { picture, entry, page } = c.choice;
		const src =
			picture !== ''
				? `${coverApi}/picture/${picture}`
				: resolve('/api/entries/[id]/pages/[n]', { id: String(entry), n: String(page) });
		return { to: c.choice, src, label: c.label };
	}
	function setPick(of: CoverOf, pick: CoverPick | null) {
		const { [coverKey(of)]: _was, ...rest } = picks;
		void _was;
		// Picked back to what it is: no change.
		const same = pick !== null && sameCover(pick.to, coverNow(of).choice);
		picks = pick && !same ? { ...rest, [coverKey(of)]: { of, pick } } : rest;
	}
	function useCover(pick: CoverPick) {
		setPick(target, pick);
		closePicker();
	}
	function toAutomatic() {
		setPick(target, { to: AUTOMATIC, src: null, label: '' });
		closePicker();
	}
	function closePicker() {
		picking = false;
	}
	function closeOver() {
		closePicker();
		planning = false;
	}
	/** Which tile changes, under the picker's head. */
	const changing = $derived(
		isWork
			? m.work_cover_changing()
			: target !== null
				? m.cover_changing_part({ part: partName(target) })
				: parts.length === 0
					? m.cover_changing_series()
					: volumes
						? m.cover_changing_novel()
						: m.cover_changing_books()
	);
	const ways = $derived.by((): WayCell[] => {
		const { medium } = view.cover;
		const own: WayCell[] = [
			{ way: 'picture', name: m.cover_way_picture(), sub: m.cover_way_picture_sub() },
			{ way: 'address', name: m.cover_way_address(), sub: m.cover_way_address_sub() },
			{
				way: 'has',
				name: m.cover_way_has(),
				sub: isWork
					? m.work_cover_has_sub()
					: target !== null
						? m.cover_in_files()
						: volumes && parts.length > 0
							? m.cover_way_has_volumes()
							: m.cover_way_has_sub()
			}
		];
		if (isWork)
			own.push({
				way: 'page',
				name: m.cover_way_page(),
				sub: m.work_cover_page_sub(),
				no: true
			});
		else if (medium === 'video')
			own.push({ way: 'frame', name: m.cover_way_frame(), sub: m.cover_way_frame_sub() });
		else
			own.push({
				way: 'page',
				name: m.cover_way_page(),
				sub: medium === 'text' ? m.cover_way_page_text() : m.cover_way_page_sub(),
				no: medium === 'text'
			});
		return own;
	});
	const coverLine = (c: Shown) => coverWords(c.choice, c.label);
	/** The fact's name, each cover by whose it is: COVER, VOL. 2’S COVER. */
	const coverWhat = (of: CoverOf) =>
		of === null ? m.edit_fact_cover() : m.cover_fact_part({ part: partName(of) });

	// ---- the kind ----------------------------------------------------------------------

	/**
	 * The kind picked and not saved, with what it was then. Nothing is typed in
	 * this group, so the rest of it is the load's own, kept up to date.
	 */
	let kindPick = $state.raw<KindChanged | null>(null);
	const kinds = $derived(view.work ? null : view.kind);
	const kindNow = $derived(view.series.kind);
	/** Null once the series is that kind, whoever made it so. */
	const kindPicked = $derived(kindPick && kindPick.to !== kindNow ? kindPick : null);
	const kindSet = $derived(view.facts.kind ?? null);
	let kindRefused = $state(false);
	function pickKind(to: Kind) {
		kindRefused = false;
		kindPick = to === kindNow || kindPicked?.to === to ? null : { was: kindNow, to };
	}
	/** The kind it came with, where the one it has was set here. */
	const kindCame = $derived(kindSet?.set != null ? kindSet.source : null);
	const reads = (k: Kind) => kinds?.offers.find((o) => o.kind === k)?.reads;

	// One that moves files is changed by the plan's own button, at once: it is no part of
	// SAVE, and everything typed here stays as it is (doc/FILMS-SHOWS.md).
	let planning = $state(false);
	let planFor = $state<Kind | null>(null);
	const plans = $derived(kinds?.offers.flatMap((o) => (o.plan ? [o.plan] : [])) ?? []);
	/** `at`: the switch's claim, which its UNDO posts back (doc/UNDO.md). */
	let switched = $state.raw<{ done: string; where: string; undo: boolean; at?: number } | null>(
		null
	);
	function openPlan(to: Kind) {
		planFor = to;
		planning = true;
	}
	async function planned(result: ActionResult) {
		planning = false;
		const done = (result.type === 'success' ? result.data?.kindSwitched : undefined) as
			{ done: string; where: string; at: number } | undefined;
		switched = done ? { ...done, undo: true } : notSwitched(result);
		await refreshUnlessLeaving();
	}
	/** Why nothing moved, in the server's words. */
	const notSwitched = (result: ActionResult) =>
		// Lost with the tab that ran the server: the move may have been made, so the
		// band says it is not known, as the series screen's KIND band does.
		result.type === 'failure' && takenOver(result.data)
			? { done: unsure(editionHere(), 'change'), where: noAnswer(editionHere()), undo: false }
			: {
					done: m.edit_kind_not_switched(),
					where: String(
						(result.type === 'failure' && result.data?.message) || noChange(editionHere())
					).toUpperCase(),
					undo: false
				};
	/**
	 * The band after its UNDO: gone once the switch is taken back. A 200 that
	 * took nothing back (no record of the switch: a restart, or undone in
	 * another tab) says so instead of closing as if undone; a refusal
	 * (switched, linked or decided since) says why. Either way the UNDO goes.
	 */
	const kindUndone = (result: ActionResult) =>
		result.type !== 'success'
			? notSwitched(result)
			: result.data?.kindUndone === false
				? { done: m.edit_kind_not_switched(), where: m.undo_gone(), undo: false }
				: null;
	const seriesAction = (name: string) => `${resolve('/series/[id]', { id: String(id) })}?/${name}`;

	const opened = $derived(openedFacts(base));
	const typed = $derived({
		title,
		// A name still in its field is typed too: SAVE takes it as + ADD would.
		names: another.trim() ? [...names, another] : names,
		description,
		status,
		keep,
		asked,
		cover: Object.values(picks).map(({ of, pick }) => ({
			of,
			was: coverSign(coverNow(of).choice),
			to: pick.to
		})),
		kind: kindPicked ?? undefined
	});
	const edit = $derived(editOf(opened, typed, { show }));
	const changed = $derived(factsIn(edit));
	const problems = $derived(refusalsOf(base, edit));
	const problem = (f: Fact) => [...problems, ...refused].find((r) => r.fact === f);

	let conflicts = $state.raw<{ list: Conflict[]; now: SeriesFacts } | null>(null);
	let saving = $state(false);
	/** Why the last SAVE wrote nothing, when it is not about a field. */
	let failed = $state<'' | 'gone' | 'stale' | 'unanswered'>('');
	/** Scripts run: until then SAVE is a plain form's, and what needs a script is off. */
	let live = $state(false);
	onMount(() => void (live = true));

	const maySave = $derived(
		changed.length > 0 &&
			problems.length === 0 &&
			conflicts === null &&
			failed !== 'gone' &&
			!offline.serverOut &&
			!saving
	);

	const source = $derived(view.source?.toUpperCase() ?? null);
	const isSet = (f: Fact) =>
		f === 'cover'
			? isChosen(covers.series.choice)
			: f === 'kind'
				? kindSet?.set != null
				: // A Work's name is always the reader's: said only once it was changed here.
					isWork && f === 'title'
					? !!base.set.title
					: base.set[f] !== null;
	const whose = (f: Fact) => ({
		edited: changed.includes(f),
		set: isSet(f),
		source: f === 'names' || f === 'cover' ? null : source
	});
	const setHere = $derived(FACTS.filter((f) => isSet(f) && !changed.includes(f)).map(word));
	const cell = $derived(statusCell(status));

	/** What the source says of a fact, and whether that is newer than the words kept here. */
	const said = (f: Told) => ({ words: sourceWord(base, f), newer: newerWord(base, f) !== null });
	const titleSaid = $derived(said('title'));
	const descriptionSaid = $derived(said('description'));
	const statusSaid = $derived(said('status'));

	function useSource(f: Told) {
		const words = sourceWord(base, f);
		if (words === null) return;
		if (f === 'title') {
			title = words;
			asked = true;
		} else if (f === 'description') description = words;
		else status = words;
		const { [f]: _kept, ...rest } = keep;
		void _kept;
		keep = rest;
	}
	function keepThese(f: Told) {
		const words = newerWord(base, f);
		if (words !== null) keep = { ...keep, [f]: words };
	}
	/** A cell; the picked one pressed again goes back to what it was, since nothing here sets none. */
	function pick(c: StatusCell) {
		status = cell === c ? base.status : CELL_STATUS[c];
	}

	let anotherField = $state<HTMLInputElement | null>(null);
	function addName() {
		const name = foldName(another);
		another = '';
		if (name !== '' && name !== foldName(title) && !names.some((n) => foldName(n) === name))
			names = [...names, name];
		anotherField?.focus();
	}
	async function removeName(name: string, e: MouseEvent) {
		const row = (e.currentTarget as HTMLElement).closest('[data-name]');
		const next = row?.nextElementSibling?.matches('[data-name]')
			? row.nextElementSibling.querySelector('button')
			: null;
		names = names.filter((n) => n !== name);
		await tick();
		// Focus doesn't fall off the list with its row.
		if (next?.isConnected) next.focus();
		else anotherField?.focus();
	}
	/** Where a name came from: the source's title now, a title it had, or the reader. */
	function nameFrom(name: string): string {
		if (!base.names.includes(name)) return m.edit_name_new();
		const old = base.old.find((o) => o.name === name);
		const says = base.set.title === null ? null : base.source.title;
		const from =
			source && says === name && base.seen.title !== null
				? m.edit_from({ source })
				: old
					? m.edit_name_old()
					: m.edit_set_here();
		return old && old.at > 0 ? `${from} · ${m.edit_name_renamed({ day: day(old.at) })}` : from;
	}

	// ---- leaving -----------------------------------------------------------------------

	const screen = isWork
		? resolve('/work/[id]', { id: String(id) })
		: resolve('/series/[id]', { id: String(id) });
	type Way = Pick<BeforeNavigate, 'type' | 'delta'> & { to: URL };
	/** Where the person was going when the sheet asked, or null. */
	let way = $state.raw<Way | null>(null);
	/** Set as the page lets itself go, so its own way out isn't asked about. */
	let leaving = false;

	beforeNavigate((nav) => {
		const over = picking || planning;
		if (over && changed.length === 0 && nav.type === 'popstate' && !nav.willUnload && !leaving) {
			nav.cancel();
			closeOver();
			return;
		}
		if (leaving || changed.length === 0) {
			if (nav.to && nav.to.url.pathname !== nav.from?.url.pathname) keepDraft(null);
			return;
		}
		// A place on this page.
		if (nav.to && !nav.willUnload && nav.to.url.pathname === nav.from?.url.pathname) return;
		// Back while the picker or the plan is up closes it, and drops its pick alone.
		if (over && nav.type === 'popstate') {
			nav.cancel();
			closeOver();
			return;
		}
		nav.cancel();
		// Closing or reloading the tab, or another site: the browser asks, in its own words.
		if (nav.willUnload || !nav.to) return;
		// Back while the sheet is up closes it, as it closes every sheet.
		if (way && nav.type === 'popstate') way = null;
		else way = { type: nav.type, delta: nav.delta, to: nav.to.url };
	});

	/**
	 * HIDE AGAIN on a hidden series is not asked about: its answer takes the
	 * screen to the library, and a question in the way would leave the series
	 * drawn after the person hid it.
	 */
	function hides(e: SubmitEvent) {
		const command = (e.target as HTMLFormElement).elements.namedItem('command');
		if (!view.series.hidden || !(command instanceof HTMLInputElement) || command.value !== 'hide')
			return;
		leaving = true;
		keepDraft(null);
	}
	function stay() {
		way = null;
		// HIDE AGAIN had already hidden what it hides when its way out was asked about.
		if (page.data.reveal) void refreshUnlessLeaving();
	}

	/** To the series screen: a step back when it is behind, so back doesn't return to a page already saved. */
	function toSeries() {
		leaving = true;
		const behind = entryBehind();
		if (behind && new URL(behind.href).pathname === screen) history.back();
		else void goto(screen, { replaceState: true });
	}
	/** On to where the person was going. */
	function go(to: Way) {
		leaving = true;
		keepDraft(null);
		way = null;
		if (to.to.pathname === screen && to.type !== 'popstate') toSeries();
		else if (to.type === 'popstate' && to.delta) history.go(to.delta);
		// ← and CANCEL with nothing of the app behind open the screen in this one's place.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- an address the app was already going to
		else void goto(to.to, { replaceState: to.type === 'goto' });
	}

	$effect(() => {
		keepDraft(
			changed.length > 0 && !isWork
				? { series: id, hidden: view.series.hidden, typed: { title, names, description } }
				: null
		);
	});

	// ---- saving ------------------------------------------------------------------------

	let form = $state<HTMLFormElement | null>(null);
	let conflictBox = $state<HTMLElement | null>(null);

	type Answer =
		| { kind: 'saved'; changed: Fact[]; undo: SeriesUndo }
		| { kind: 'same' | 'gone' | 'stale' }
		| { kind: 'refused'; refusals: Refusal[] }
		| { kind: 'conflict'; conflicts: Conflict[]; now: SeriesFacts };

	const save: SubmitFunction = ({ cancel }) => {
		if (!maySave) return cancel();
		saving = true;
		failed = '';
		const to = way;
		return async ({ result, update }) => {
			saving = false;
			if (result.type === 'redirect') return update();
			const answer = 'data' in result ? (result.data as Answer | undefined) : undefined;
			if (answer?.kind === 'saved' || answer?.kind === 'same') {
				if (answer.kind === 'saved')
					hold({
						changed: answer.changed,
						undo: answer.undo,
						covers: answer.undo.cover
							? {
									what: answer.undo.cover.map((c) => coverWhat(c.of)).join(', '),
									was: answer.undo.cover
										.map((c) =>
											c.of === null
												? coverLine(coverNow(c.of))
												: `${partName(c.of)} · ${coverLine(coverNow(c.of))}`
										)
										.join(' · ')
								}
							: null,
						direction: directionChanged(answer.undo)
					});
				keepDraft(null);
				// A link hovered or touched before the save (← asking whether to leave) has its screen
				// loaded already, with the words of before. No load depends on this name: it only drops that.
				await invalidate('tsundoku:edited');
				if (to) go(to);
				else toSeries();
				return;
			}
			// Refused: the page stays, whoever asked for the save.
			way = null;
			if (answer?.kind === 'conflict') {
				conflicts = { list: answer.conflicts, now: answer.now };
				await tick();
				conflictBox?.querySelector('button')?.focus();
			} else if (answer?.kind === 'gone' || answer?.kind === 'stale') failed = answer.kind;
			else if (answer?.kind === 'refused' && answer.refusals.every((r) => r.fact === 'kind')) {
				// A chapter came since the page opened. The pick goes, the rest stays typed, and the
				// group says why once it has read the series again.
				kindPick = null;
				kindRefused = true;
				await refreshUnlessLeaving();
			} else if (answer?.kind === 'refused') failed = 'stale';
			else failed = 'unanswered';
		};
	};

	/** How it read before and reads now, where the kind that was saved reads another way. */
	function directionChanged({ kind }: SeriesUndo) {
		const [now, was] = [kind && reads(kind.now.is), kind && reads(kind.was.is)];
		return now && was && now !== was ? { now: directionWord(now), was: directionWord(was) } : null;
	}

	/** One choice of a conflict: the other device's value, or the one typed here, over it. */
	function settle(c: Conflict, theirs: boolean) {
		if (!conflicts) return;
		const { now } = conflicts;
		const f = c.fact;
		if (f === 'cover') {
			const { of, theirs: there } = c.cover!;
			covers = { ...covers, [coverKey(of)]: { choice: there, label: '' } };
			if (theirs) setPick(of, null);
			// The tile in group 00 and here is drawn from the new one.
			void refreshUnlessLeaving();
		} else if (f === 'kind') {
			kindPick = theirs ? null : { was: c.theirs as Kind, to: c.yours as Kind };
			void refreshUnlessLeaving();
		} else if (f === 'names') {
			const gone = base.names.filter((n) => !names.includes(n));
			const added = names.filter((n) => !base.names.includes(n));
			names = theirs
				? now.names
				: [
						...now.names.filter((n) => !gone.includes(n)),
						...added.filter((n) => !now.names.includes(n))
					];
			if (theirs) another = '';
			base = {
				...base,
				names: now.names,
				old: now.old,
				set: { ...base.set, names: now.set.names }
			};
		} else {
			if (theirs) {
				if (f === 'title') {
					title = now.title;
					asked = false;
				} else if (f === 'description') description = now.description;
				else status = now.status;
			}
			base = {
				...base,
				[f]: now[f],
				set: { ...base.set, [f]: now.set[f] },
				source: { ...base.source, [f]: now.source[f] },
				seen: { ...base.seen, [f]: now.seen[f] }
			};
			// A title moves the list with it; where the list isn't being edited, it is the list of now.
			if (f === 'title' && !changed.includes('names')) {
				base = { ...base, names: now.names, old: now.old };
				names = now.names;
			}
		}
		const list = conflicts.list.filter((x) => x !== c);
		conflicts = list.length > 0 ? { list, now } : null;
	}

	const valueOf = (c: Conflict, v: string) =>
		c.cover
			? coverWords(v === 'theirs' ? c.cover.theirs : c.cover.yours)
			: c.fact === 'status'
				? statusWord(v)
				: c.fact === 'kind'
					? kindName(v as Kind)
					: v.trim() || m.edit_empty();
	const conflictName = (c: Conflict) => (c.cover ? coverWhat(c.cover.of) : word(c.fact));

	const waits = $derived(
		problems.some((p) => p.why === 'blank')
			? isWork
				? m.work_waits_name()
				: m.edit_waits_title()
			: problems.length > 0
				? m.edit_waits_long()
				: m.edit_changes_detail({ count: changed.length, n: num(changed.length) })
	);
	const backWord = isWork ? m.work_edit_back() : m.edit_back();
	const backLabel = isWork ? m.work_edit_back_label() : m.edit_back_label();
	const kindWord = $derived(work ? '' : kindName(view.series.kind));
	/** The cover as it is served now: a Work's own, else its face's. */
	const servedCover = $derived(
		view.work?.cover
			? workCoverSrc(id, view.work.cover)
			: coverSrc(view.work?.face ?? id, view.series.cover)
	);
	const hold = (saved: Omit<HeldEdit, 'series'>) =>
		work
			? holdWork({ ...saved, work: id, made: work.made, reveal: page.data.reveal === true })
			: holdEdit({ ...saved, series: id });
</script>

<svelte:head
	><title>{m.edit_page_title({ title: view.series.title })} · tsundoku</title></svelte:head
>

<svelte:document onsubmitcapture={hides} />

{#snippet cells(theirs: () => void, mine: () => void)}
	<div class="under">
		<button type="button" onclick={theirs}>{m.edit_keep_theirs()}</button>
		<button type="button" onclick={mine}>{m.edit_keep_mine()}</button>
	</div>
{/snippet}

<!-- The source's own words under a field, with the way back to them; newer ones are offered (doc/SERIES.md). -->
{#snippet offer(f: Told, head: string, words: string, newer: boolean, usable: boolean)}
	<div class="row src" class:panel={newer} data-source-row={f}>
		<div class="lab wide">{m.edit_source()}</div>
		<div class="val">
			<span class="meta" class:ink={newer}>{head}</span>
			{#if words}<span class="said" class:prose={f === 'description'}>{words}</span>{/if}
			{#if keep[f] !== undefined}<span class="meta">{m.edit_kept()}</span>{/if}
		</div>
		{#if usable || (newer && keep[f] === undefined)}
			<div class="offers">
				{#if usable}
					<button type="button" disabled={!live} onclick={() => useSource(f)}
						>{newer ? m.edit_use_theirs() : m.edit_use_source()}</button
					>
				{/if}
				{#if newer && keep[f] === undefined}
					<button type="button" disabled={!live} onclick={() => keepThese(f)}
						>{m.edit_keep_these()}</button
					>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<div class="edit" data-edit-page>
	<TopBar strong label={m.edit_word()}>
		{#snippet left()}
			<a
				class="cell back"
				href={screen}
				aria-label={backLabel}
				use:backLink={{ word: backWord, label: backLabel, back: m.name_back() }}
				data-focus-mark="in"
				><span class="arrow">←</span><span class="word" data-back-word>{backWord}</span></a
			>
		{/snippet}
		{#snippet middle()}
			<div class="ttl">
				<span class="k">{m.edit_word()}</span>
				<span class="t">{view.series.title}</span>
			</div>
		{/snippet}
		{#snippet right()}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- seriesHref() resolves -->
			<a class="cell cancel" href={screen} use:backLink data-focus-mark="in">{m.edit_cancel()}</a>
			<button
				type="submit"
				form="series-edit"
				class="cell save"
				class:go={maySave}
				disabled={live && !maySave}
				data-focus-mark="in"
				>{saving ? m.edit_saving() : m.edit_save()}{#if changed.length > 0 && !saving}<span
						class="n">{num(changed.length)}</span
					>{/if}</button
			>
		{/snippet}
	</TopBar>

	<!-- The kind's own move, done or not: apart from SAVE, and from what is typed. -->
	<div aria-live="polite">
		{#if switched}
			<Band title={switched.done} detail={switched.where} ondismiss={() => (switched = null)}>
				{#snippet action()}
					{#if switched?.undo}
						<form
							method="POST"
							action={seriesAction('undoKindSwitch')}
							use:enhance={() =>
								async ({ result }) => {
									switched = kindUndone(result);
									await refreshUnlessLeaving();
								}}
						>
							<input type="hidden" name="at" value={switched.at ?? ''} />
							<button type="submit">{m.edit_undo()}</button>
						</form>
					{/if}
				{/snippet}
			</Band>
		{/if}
	</div>
	<div bind:this={conflictBox} aria-live="polite">
		{#if failed === 'gone'}
			<Band title={isWork ? m.work_gone() : m.edit_gone()} detail={m.edit_gone_detail()} wrap>
				{#snippet action()}<a href={resolve('/')}>{m.edit_gone_library()}</a>{/snippet}
			</Band>
		{:else if conflicts}
			{#each conflicts.list as c (c.cover ? `cover-${c.cover.of}` : c.fact)}
				<section class="conflict" data-conflict={c.fact}>
					<div class="what">
						<strong
							>{c.at
								? m.edit_changed_at({ fact: conflictName(c), time: clock(c.at) })
								: m.edit_changed({ fact: conflictName(c) })}</strong
						>
						<span>{m.edit_changed_detail()}</span>
					</div>
					<div class="blk">
						<div class="row low">
							<div class="lab">{m.edit_there()}</div>
							<div class="val">
								<span class="said">{valueOf(c, c.cover ? 'theirs' : c.theirs)}</span>
							</div>
						</div>
						<div class="row low">
							<div class="lab">{m.edit_here()}</div>
							<div class="val">
								<span class="said">{valueOf(c, c.cover ? 'yours' : c.yours)}</span>
							</div>
						</div>
						{@render cells(
							() => settle(c, true),
							() => settle(c, false)
						)}
					</div>
				</section>
			{/each}
		{:else if live && offline.serverOut}
			<Band title={SERVER_OUT.lists} detail={m.edit_offline_detail()} wrap />
		{:else if failed === 'unanswered'}
			<!-- Where the server is in the tab it may have saved and gone before it said so: pressed
			     again, SAVE finds it done. -->
			<Band title={noChange(editionHere())} detail={m.edit_typed_here()} wrap />
		{:else if failed === 'stale'}
			<Band title={m.edit_stale()} />
		{:else if changed.length > 0}
			<Band
				title={m.edit_changes({ count: changed.length, n: num(changed.length) })}
				detail="{factList(changed, ', ', isWork)} · {waits}"
				wrap
			/>
		{/if}
	</div>

	<form
		id="series-edit"
		method="POST"
		enctype="multipart/form-data"
		class="body"
		bind:this={form}
		use:enhance={save}
	>
		<input type="hidden" name="opened" value={JSON.stringify(opened)} />
		{#if work}<input type="hidden" name="made" value={work.made} />{/if}
		{#each names as name (name)}<input type="hidden" name="name" value={name} />{/each}
		{#each Object.entries(keep) as [f, words] (f)}<input
				type="hidden"
				name="keep-{f}"
				value={words}
			/>{/each}
		{#if asked}<input type="hidden" name="asked" value="1" />{/if}
		{#if edit.status}<input type="hidden" name="status" value={status} />{/if}
		{#if edit.cover}<input type="hidden" name="cover" value={JSON.stringify(edit.cover)} />{/if}
		{#if edit.kind}<input type="hidden" name="kind" value={JSON.stringify(edit.kind)} />{/if}

		<aside>
			<SectionLabel index={0} text={m.edit_tile()} top={18} />
			<div class="tile">
				<div class="cov">
					{#if picks.series}
						<CoverTile
							src={picks.series.pick.src}
							cut={picks.series.pick.to.cut}
							hue={view.series.hue}
						/>
						{#if view.series.hidden}<Badge tone="reveal" corner="top-left">HIDDEN</Badge>{/if}
					{:else}
						<Cover src={servedCover} hue={view.series.hue}>
							{#if view.series.hidden}<Badge tone="reveal" corner="top-left">HIDDEN</Badge>{/if}
						</Cover>
					{/if}
				</div>
				<div class="about">
					<span class="tname">{foldName(title) || view.series.title}</span>
					<span class="small tmeta"
						>{view.work ? m.work_meta({ n: num(view.work.parts) }) : sheetMeta(view.series)}</span
					>
					{#if setHere.length > 0}
						<span class="sum"
							><Whose edited={false} set source={null} /><span>{setHere.join(' · ')}</span></span
						>
					{/if}
					{#if changed.length > 0}
						<span class="sum"
							><Whose edited set={false} source={null} /><span
								>{factList(changed, ' · ', isWork)}</span
							></span
						>
					{/if}
					<span class="meta rest"
						>{isWork ? m.work_rest() : source ? m.edit_rest_source() : m.edit_rest_kept()}</span
					>
				</div>
			</div>
			<div class="whose">
				<SectionLabel text={m.edit_whose()}>
					{#snippet right()}
						<span class="small"
							>{[
								m.edit_whose_count({ n: num(setHere.length) }),
								...(changed.length > 0 ? [m.edit_whose_edited({ n: num(changed.length) })] : [])
							].join(' · ')}</span
						>
					{/snippet}
				</SectionLabel>
				<div class="blk inset">
					{#each FACTS.filter((f) => !isWork || ['title', 'names', 'cover'].includes(f)) as f (f)}
						<a class="row low" href="#edit-{f}" data-whose={f}>
							<span class="meta ink">{word(f)}</span>
							{#if f === 'names' && !whose(f).edited && !whose(f).set}
								<span class="meta">{num(names.length)}</span>
							{:else if f === 'cover' && !whose(f).edited && !whose(f).set}
								<span class="meta">{m.edit_cover_auto()}</span>
							{:else if f === 'kind' && !whose(f).edited && !whose(f).set}
								<span class="meta">{kindWord}</span>
							{:else}<Whose {...whose(f)} />{/if}
						</a>
					{/each}
				</div>
				{#if source}<p class="small note inset">{m.edit_whose_note()}</p>{/if}
			</div>
		</aside>

		<div class="main">
			<section id="edit-title">
				<SectionLabel index={1} text={word('title')} top={18}>
					{#snippet right()}<Whose {...whose('title')} />{/snippet}
				</SectionLabel>
				<div class="blk inset">
					<div class="row">
						<label class="lab" for="edit-title-field">{word('title')}</label>
						<div class="val">
							<input
								id="edit-title-field"
								name="title"
								class="field"
								class:bad={!!problem('title')}
								bind:value={title}
								oninput={() => (asked = false)}
								placeholder={isWork ? m.work_field_name() : m.edit_field_title()}
								autocomplete="off"
								aria-invalid={!!problem('title')}
								aria-describedby={problem('title') ? 'edit-title-problem' : undefined}
							/>
							{#if problem('title')}
								<span class="err" id="edit-title-problem"
									>✕ {refusalWord(problem('title')!, isWork)}</span
								>
							{/if}
						</div>
					</div>
					{#if source && titleSaid.words === null}
						<div class="row low">
							<div class="val"><span class="meta">{m.edit_not_said({ source })}</span></div>
						</div>
					{:else if source && titleSaid.words !== null && show && base.set.title !== null && !asked && same('title', title, titleSaid.words)}
						<!-- A show's name is the reader's though its source says the same: only asking gives it back. -->
						{@render offer('title', m.edit_same_title({ source }), '', false, true)}
					{:else if source && titleSaid.words !== null && same('title', title, titleSaid.words)}
						<div class="row low">
							<div class="val"><span class="meta">{m.edit_same_title({ source })}</span></div>
						</div>
					{:else if source && titleSaid.words !== null}
						{@render offer(
							'title',
							titleSaid.newer ? m.edit_other_title({ source }) : m.edit_own_title({ source }),
							titleSaid.words,
							titleSaid.newer,
							true
						)}
					{/if}
				</div>
			</section>

			<section id="edit-names">
				<SectionLabel index={2} text={m.edit_fact_names()}>
					{#snippet right()}
						{#if changed.includes('names')}<Whose edited set={false} source={null} />
						{:else}
							<span class="meta long"
								>{isWork
									? m.work_names_read({ n: num(names.length) })
									: m.edit_names_read({ n: num(names.length) })}</span
							>
							<span class="meta short">{num(names.length)}</span>
						{/if}
					{/snippet}
				</SectionLabel>
				<div class="blk inset">
					{#each names as name (name)}
						<div class="row" data-name={name}>
							<div class="val">
								<span class="name">{name}</span>
								<span class="meta">{nameFrom(name)}</span>
							</div>
							<button
								type="button"
								class="x"
								disabled={!live}
								aria-label={m.edit_name_remove({ name })}
								onclick={(e) => removeName(name, e)}>✕</button
							>
						</div>
					{/each}
					<div class="row">
						<div class="val">
							<label class="small" for="edit-name-field">{m.edit_name_label()}</label>
							<div class="fieldrow">
								<input
									id="edit-name-field"
									name="add"
									class="field"
									bind:value={another}
									bind:this={anotherField}
									placeholder={m.edit_name_hint()}
									autocomplete="off"
									onkeydown={(e) => {
										// Enter adds the name; SAVE is the bar's.
										if (e.key !== 'Enter' || e.isComposing) return;
										e.preventDefault();
										addName();
									}}
								/>
								<button type="button" disabled={!live || another.trim() === ''} onclick={addName}
									>{m.edit_name_add()}</button
								>
							</div>
							{#if problem('names')}<span class="err">✕ {refusalWord(problem('names')!)}</span>{/if}
						</div>
					</div>
				</div>
				<p class="small note inset short">
					{isWork ? m.work_names_read_line() : m.edit_names_read_line()}
				</p>
			</section>

			<section id="edit-cover">
				<SectionLabel index={3} text={m.edit_fact_cover()}>
					{#snippet right()}
						{#if picked}<span class="edited"
								>{m.edit_edited()}{#if !isChosen(shownCover.choice)}<span class="long"
										>&nbsp;· {m.cover_was_auto()}</span
									>{/if}</span
							>
						{:else if isChosen(shownCover.choice)}<Whose edited={false} set source={null} />
						{:else}<span class="meta">{m.edit_cover_auto()}</span>{/if}
					{/snippet}
				</SectionLabel>
				<div class="blk inset">
					{#if parts.length > 0}
						<div class="row which">
							<div class="val">
								<span class="small" id="cover-which">{m.cover_which()}</span>
								<div class="seg two" role="group" aria-labelledby="cover-which" data-cover-which>
									<button
										type="button"
										class:on={target === null}
										aria-pressed={target === null}
										disabled={!live}
										onclick={() => (target = null)}
										>{volumes ? m.cover_tile_novel() : m.cover_tile_series()}<span class="tiny"
											>{m.cover_in_library()}</span
										></button
									>
									<button
										type="button"
										class:on={target !== null}
										aria-pressed={target !== null}
										disabled={!live}
										onclick={() => (target ??= parts[0].entry)}
										>{volumes ? m.cover_one_volume() : m.cover_one_book()}<span class="tiny"
											>{volumes ? m.cover_own_volume() : m.cover_own_book()}</span
										></button
									>
								</div>
							</div>
						</div>
						{#if target !== null}
							<div class="row low">
								<label class="lab" for="cover-part"
									>{volumes ? m.cover_volume() : m.cover_book()}</label
								>
								<select id="cover-part" bind:value={target}>
									{#each parts as p (p.entry)}<option value={p.entry}
											>{[partWord(volumes, p.n), p.title].filter(Boolean).join(' · ')}</option
										>{/each}
								</select>
							</div>
						{/if}
					{/if}
					<div class="row">
						<div class="val side">
							<div class="now">
								{#if picked}<CoverTile src={picked.src} cut={picked.to.cut} hue={view.series.hue} />
								{:else}<Cover
										src={target === null
											? servedCover
											: volumes
												? volumeCoverSrc(
														target,
														isChosen(shownCover.choice) ? shownCover.choice : null
													)
												: bookCoverSrc(target, shownCover.choice)}
										hue={view.series.hue}
									/>{/if}
							</div>
							<div class="lines" data-cover-lines>
								{#if picked}
									<span class="meta ink"
										>{isChosen(picked.to)
											? m.edit_cover_now({
													what: coverLine({ choice: picked.to, label: picked.label })
												})
											: m.cover_w_automatic({ what: automatic })}</span
									>
									<span class="meta">{m.cover_picked()}</span>
									{#if isChosen(picked.to)}<span class="meta"
											>{m.cover_would({ what: automatic })}</span
										>{/if}
								{:else if isChosen(shownCover.choice)}
									<span class="meta ink">{m.edit_cover_now({ what: coverLine(shownCover) })}</span>
									<span class="meta">{m.cover_would({ what: automatic })}</span>
								{:else}
									<span class="meta ink"
										>{target !== null
											? m.edit_cover_now({ what: automatic })
											: view.series.cover
												? m.edit_cover_now({ what: isWork ? automatic : view.cover.line })
												: m.edit_cover_none()}</span
									>
									<span class="meta">{m.edit_cover_unpicked()}</span>
								{/if}
							</div>
						</div>
					</div>
					<div class="under">
						<button
							type="button"
							disabled={!live}
							data-cover-change
							onclick={() => (picking = true)}>{m.cover_change()}</button
						>
						<button
							type="button"
							disabled={!live || (picked ? !isChosen(picked.to) : !isChosen(shownCover.choice))}
							onclick={toAutomatic}>{m.cover_back_auto()}</button
						>
					</div>
					{#if problem('cover')}<div class="row low">
							<div class="val">
								<span class="err">✕ {refusalWord(problem('cover')!)}</span>
							</div>
						</div>{/if}
				</div>
			</section>

			{#if !view.work}
				<section id="edit-kind">
					<SectionLabel index={4} text={m.edit_fact_kind()}>
						{#snippet right()}
							{#if kindPicked}<span class="edited"
									>{m.edit_edited()}<span class="long"
										>&nbsp;· {m.edit_kind_was({ kind: kindWord })}</span
									></span
								>
							{:else}<Whose {...whose('kind')} />{/if}
						{/snippet}
					</SectionLabel>
					<div class="blk inset">
						<KindGroup
							kind={view.kind}
							now={kindNow}
							picked={kindPicked?.to ?? null}
							{live}
							onpick={pickKind}
							onplan={openPlan}
						/>
						{#if kindCame && kindPicked?.to !== kindCame}
							<div class="row src" data-source-row="kind">
								<div class="lab wide">{m.edit_source()}</div>
								<div class="val">
									<span class="meta">{m.edit_kind_came({ kind: kindName(kindCame) })}</span>
								</div>
								{#if kinds?.offers.some((o) => o.kind === kindCame && o.refused === null)}
									<div class="offers">
										<button
											type="button"
											disabled={!live}
											onclick={() =>
												changesWithSave(kindNow, kindCame)
													? pickKind(kindCame)
													: openPlan(kindCame)}>{m.edit_use_source()}</button
										>
									</div>
								{/if}
							</div>
						{/if}
						{#if kindRefused || problem('kind')}<div class="row low" aria-live="polite">
								<div class="val"><span class="err">✕ {m.edit_kind_refused()}</span></div>
							</div>{/if}
					</div>
				</section>

				<section id="edit-description">
					<SectionLabel index={5} text={m.edit_about()} />
					<div class="blk inset">
						<div class="row">
							<label class="lab top wide" for="edit-description-field"
								>{m.edit_fact_description()}</label
							>
							<div class="val">
								<div class="fieldhead">
									<label class="small narrow" for="edit-description-field"
										>{m.edit_fact_description()}</label
									>
									<Whose {...whose('description')} />
								</div>
								<textarea
									id="edit-description-field"
									name="description"
									class="field"
									class:bad={!!problem('description')}
									rows="7"
									bind:value={description}
									aria-invalid={!!problem('description')}></textarea>
								{#if problem('description')}
									<span class="err">✕ {refusalWord(problem('description')!)}</span>
								{/if}
							</div>
						</div>
						{#if source && base.set.description !== null && descriptionSaid.words === null}
							<div class="row low">
								<div class="val"><span class="meta">{m.edit_not_said({ source })}</span></div>
							</div>
						{:else if source && descriptionSaid.words !== null && foldText(description) !== foldText(descriptionSaid.words)}
							{@render offer(
								'description',
								descriptionSaid.newer
									? m.edit_other_words({ source })
									: descriptionSaid.words
										? m.edit_own_words({ source })
										: m.edit_no_words({ source }),
								descriptionSaid.words,
								descriptionSaid.newer,
								true
							)}
						{/if}
						<div class="row" id="edit-status">
							<div class="lab wide" id="edit-status-name">{m.edit_fact_status()}</div>
							<div class="val">
								<div class="fieldhead">
									<span class="small narrow">{m.edit_fact_status()}</span>
									<Whose {...whose('status')} />
								</div>
								<div class="seg" role="group" aria-labelledby="edit-status-name" data-status-cells>
									{#each CELLS as c (c)}
										<button
											type="button"
											class:on={cell === c}
											aria-pressed={cell === c}
											disabled={!live}
											onclick={() => pick(c)}>{cellWord(c)}</button
										>
									{/each}
								</div>
								{#if cell === null && status.trim()}<span class="meta">{statusWord(status)}</span
									>{/if}
								{#if problem('status')}<span class="err">✕ {refusalWord(problem('status')!)}</span
									>{/if}
							</div>
						</div>
						{#if source && base.set.status !== null && statusSaid.words === null}
							<div class="row low">
								<div class="val"><span class="meta">{m.edit_not_said({ source })}</span></div>
							</div>
						{:else if source && statusSaid.words !== null && status !== statusSaid.words && !same('status', status, statusSaid.words)}
							{@render offer(
								'status',
								statusSaid.words
									? m.edit_says_status({ source, status: statusWord(statusSaid.words) })
									: m.edit_says_no_status({ source }),
								'',
								statusSaid.newer,
								true
							)}
						{/if}
					</div>
				</section>

				<section id="edit-elsewhere">
					<SectionLabel index={6} text={m.edit_elsewhere()}>
						{#snippet right()}<span class="meta long">{m.edit_where_used()}</span>{/snippet}
					</SectionLabel>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- seriesHref() resolves -->
					<div class="blk inset links">
						<a class="row" href={seriesHref(id, null, { edit: 'tags' })}
							><span class="meta ink">{m.edit_tags_shelves()}</span><span class="meta"
								>{m.edit_tags({ count: view.counts.tags, n: num(view.counts.tags) })} · {m.edit_shelves(
									{
										count: view.counts.shelves,
										n: num(view.counts.shelves)
									}
								)} →</span
							></a
						>
						{#if view.direction}
							<a class="row" href={seriesHref(id)}
								><span class="meta ink"
									>{view.direction.label === 'LAYOUT' ? m.edit_layout() : m.edit_direction()}</span
								><span class="meta">{view.direction.value} →</span></a
							>
						{/if}
						{#if view.language || view.scanlator}
							<a class="row" href={seriesHref(id)}
								><span class="meta ink"
									>{[view.language && m.edit_language(), view.scanlator && m.edit_scanlator()]
										.filter(Boolean)
										.join(' · ')}</span
								><span class="meta"
									>{[view.language, view.scanlator.toUpperCase()].filter(Boolean).join(' · ')} →</span
								></a
							>
						{/if}
						{#if view.lists.length > 0}
							<a class="row" href={seriesHref(id)}
								><span class="meta ink">{m.edit_lists()}</span><span class="meta"
									>{view.lists.join(' · ')} →</span
								></a
							>
						{/if}
					</div>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</section>
			{/if}
		</div>
	</form>
</div>

{#if picking}
	{#key coverKey(target)}
		<CoverPicker
			api={coverApi}
			of={target}
			title={target === null ? foldName(title) || view.series.title : partName(target)}
			{changing}
			{automatic}
			{ways}
			hue={view.series.hue}
			current={picked && isChosen(picked.to) ? picked : picked ? null : pickOf(shownCover)}
			onuse={useCover}
			onauto={toAutomatic}
			onclose={closePicker}
		/>
	{/key}
{/if}

{#if plans.length > 0}
	<KindSheet
		open={planning}
		title={view.series.title}
		source={view.source ?? ''}
		kind={kindNow}
		{plans}
		pick={planFor}
		action={seriesAction('switchKind')}
		onclose={() => (planning = false)}
		ondone={planned}
	/>
{/if}

<LeaveSheet
	open={way !== null && changed.length > 0}
	facts={changed}
	work={isWork}
	saves={maySave}
	onsave={() => form?.requestSubmit()}
	ondrop={() => way && go(way)}
	onstay={stay}
/>

<style>
	.edit {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	/* ---- the bar ---- */
	.cell {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 0 20px;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
	}
	.arrow {
		font-size: 17px;
	}
	.save {
		gap: 8px;
		border-left: var(--hairline);
	}
	.save.go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.save:disabled {
		opacity: 0.38;
		cursor: default;
	}
	.n {
		font: var(--type-badge);
	}
	.cell:active:not(:disabled) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.ttl {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start !important;
		justify-content: center;
		gap: 3px;
		padding: 0 var(--pad);
	}
	.k {
		font: var(--type-label);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.t {
		max-width: 100%;
		font: 500 17px/1.25 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* ---- a change made elsewhere ---- */
	.conflict {
		padding: 10px var(--pad) 12px;
		border-bottom: var(--rule-strong);
		background: var(--surface-panel);
	}
	.what {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-bottom: 10px;
		font: var(--type-meta);
		color: var(--text-2);
	}
	.what strong {
		font: var(--type-control);
		color: var(--text-1);
	}
	.conflict .blk {
		max-width: 760px;
		background: var(--surface-page);
	}
	.conflict .said {
		max-height: 9.3em;
		overflow: hidden;
	}

	/* ---- the frame ---- */
	.body {
		display: flex;
		flex-direction: column;
		padding-bottom: 48px;
	}
	.main {
		min-width: 0;
	}
	section[id],
	[id='edit-status'] {
		scroll-margin-top: calc(var(--header-h) + var(--banner-h, 0px));
	}
	.inset {
		margin: 0 var(--pad);
	}
	.blk {
		border: var(--hairline);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-top: var(--hairline);
		color: inherit;
		text-decoration: none;
	}
	.row:first-child {
		border-top: 0;
	}
	.row.low {
		min-height: 48px;
	}
	.row.panel {
		background: var(--surface-panel);
	}
	.lab {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		width: 120px;
		padding: 0 8px 0 16px;
		border-right: var(--hairline);
		font: var(--type-label);
		letter-spacing: 0.06em;
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.lab.top {
		align-items: flex-start;
		padding-top: 24px;
	}
	.val {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 6px;
		padding: 10px 18px;
	}
	.val.side {
		flex-direction: row;
		justify-content: flex-start;
		gap: 16px;
	}
	.lines {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}
	.now {
		flex-shrink: 0;
		width: 120px;
	}
	a.row {
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 18px;
	}
	a.row .meta:last-child {
		text-align: right;
		overflow-wrap: anywhere;
	}
	a.row .ink {
		flex-shrink: 0;
		max-width: 60%;
	}
	a.row:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.meta {
		font: var(--type-meta);
		letter-spacing: normal;
		color: var(--text-2);
	}
	.meta.ink {
		font-weight: 500;
		color: var(--text-1);
	}
	.small {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.note {
		margin-top: 10px;
		margin-bottom: 0;
	}
	.name,
	.said {
		font: 400 17px/1.3 var(--font-sans);
		overflow-wrap: anywhere;
	}
	.said {
		color: var(--text-prose);
	}
	.said.prose {
		font: 400 15px/1.55 var(--font-sans);
		white-space: pre-line;
		max-height: 14em;
		overflow: hidden;
	}
	.err {
		font: 500 13px/1.35 var(--font-mono);
		color: var(--text-1);
	}

	/* ---- fields and cells ---- */
	.field {
		display: block;
		box-sizing: border-box;
		width: 100%;
		height: 48px;
		margin: 0;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: 400 17px/1.3 var(--font-sans);
		caret-color: var(--accent);
	}
	.field.bad {
		border: 2px solid var(--text-1);
	}
	textarea.field {
		height: auto;
		padding: 12px 14px;
		resize: vertical;
		font: 400 16px/1.55 var(--font-sans);
	}
	.fieldrow {
		display: flex;
	}
	.fieldrow .field {
		flex: 1;
		min-width: 0;
	}
	.fieldhead {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		min-height: 20px;
	}
	.narrow,
	.short {
		display: none;
	}
	.fieldrow button,
	.offers button,
	.under button,
	.seg button,
	.x {
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.fieldrow button {
		min-height: 48px;
		padding: 0 18px;
		border: 1px solid var(--line-2);
		border-left: 0;
		white-space: nowrap;
	}
	.x {
		flex-shrink: 0;
		width: 56px;
		border-left: var(--hairline);
	}
	.offers {
		flex-shrink: 0;
		display: flex;
	}
	.offers button {
		padding: 0 18px;
		border-left: var(--hairline);
	}
	.under {
		display: flex;
		border-top: var(--hairline);
	}
	.under button {
		flex: 1;
		min-height: 48px;
		padding: 8px 12px;
	}
	.under button + button {
		border-left: var(--hairline);
	}
	.seg {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 1px;
		max-width: 600px;
		border: var(--hairline);
		background: var(--line-1);
	}
	.seg button {
		min-height: 56px;
		padding: 6px 8px;
		background: var(--surface-page);
	}
	.seg button.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.two {
		grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
	}
	.seg .tiny {
		display: block;
		margin-top: 3px;
		letter-spacing: 0.02em;
	}
	.seg .on .tiny {
		color: inherit;
		opacity: 0.75;
	}
	.edited {
		display: inline-flex;
		align-items: center;
		height: 20px;
		padding: 0 6px;
		border: 1px solid var(--text-1);
		font: var(--type-badge);
		letter-spacing: 0.04em;
		color: var(--text-1);
		white-space: nowrap;
	}
	select {
		flex: 1;
		min-width: 0;
		padding: 0 14px;
		border: 0;
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: var(--type-control);
	}
	.tiny {
		font: 400 11px/1.25 var(--font-mono);
		color: var(--text-2);
	}
	.body button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.body button:active:not(:disabled),
	.conflict button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}

	/* ---- the tile, and what is whose ---- */
	.tile {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		margin: 0 var(--pad);
		padding: 10px 18px;
		border: var(--hairline);
	}
	.cov {
		flex-shrink: 0;
		width: 96px;
	}
	.about {
		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
	}
	.tname {
		font: 500 15px/1.3 var(--font-sans);
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		overflow: hidden;
	}
	.sum {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		font: var(--type-meta);
	}
	.tmeta,
	.whose {
		display: none;
	}

	@media (max-width: 599px) {
		.cell {
			padding: 0 14px;
		}
		.back {
			justify-content: center;
			min-width: 52px;
		}
		.cancel,
		.word,
		.long,
		.wide {
			display: none;
		}
		.narrow,
		.short {
			display: inline;
		}
		p.short {
			display: block;
		}
		.lab {
			width: 92px;
			padding: 0 6px 0 12px;
		}
		.val,
		.tile {
			padding: 10px 12px;
		}
		.fieldhead {
			justify-content: space-between;
		}
		/* The label goes over the field. */
		#edit-title .lab {
			display: none;
		}
		.cov {
			width: 72px;
		}
		.now {
			width: 96px;
		}
		a.row {
			padding: 10px 12px;
		}
		.src {
			flex-direction: column;
		}
		.offers {
			border-top: var(--hairline);
		}
		.offers button {
			flex: 1;
			min-height: 48px;
			padding: 8px 12px;
		}
		.offers button:first-child {
			border-left: 0;
		}
		/* Four words don't fit a line at 360 px: two and two, none broken. */
		.seg {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	@media (min-width: 1024px) {
		.body {
			display: grid;
			grid-template-columns: minmax(0, 1fr) 320px;
			flex: 1;
			padding-bottom: 0;
		}
		.main {
			grid-column: 1;
			grid-row: 1;
			max-width: calc(760px + 2 * var(--pad));
			padding-bottom: 48px;
		}
		aside {
			grid-column: 2;
			grid-row: 1;
			border-left: var(--hairline);
			padding-bottom: 32px;
		}
		.tile {
			display: block;
			width: 168px;
			padding: 0;
			border: 0;
		}
		.cov {
			width: 168px;
		}
		.about {
			gap: 4px;
			margin-top: 8px;
		}
		.tname {
			font: var(--type-tile);
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}
		.tmeta {
			display: block;
		}
		.sum,
		.rest {
			display: none;
		}
		.whose {
			display: block;
		}
	}
	@media (min-width: 1400px) {
		.body {
			grid-template-columns: minmax(0, 1fr) 360px;
		}
	}
</style>
