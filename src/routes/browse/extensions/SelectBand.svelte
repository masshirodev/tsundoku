<script lang="ts">
	import Band, { clearBandUrl } from '$lib/components/chrome/Band.svelte';
	import { enhance } from '$app/forms';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';

	/**
	 * SELECT's band, under EXTENSIONS' tabs: one per press, what it set and how
	 * many, the rows it could not change marked on their own lines, and one
	 * UNDO. A later press replaces it.
	 *
	 * UNDO posts the facts it was given, so a mixed selection comes back mixed
	 * (`?/undoFlags`: whole, or not at all). REMOVE has none, because its sheet
	 * asked first; UPDATE's is BACK TO for every row it updated.
	 */
	let {
		base,
		flags = null,
		update = null,
		remove = null,
		back = null,
		selection = [],
		selecting = false,
		names = {}
	}: {
		/** EXTENSIONS' own resolved path: the actions post to it. */
		base: string;
		flags?: {
			flag: 'hidden' | 'addedHidden' | 'offHistory' | 'neverTracked';
			to: boolean;
			facts: { sourceId: string; previous: boolean }[];
			of: number;
			chg: number;
			miss: string[];
			gone: string[];
		} | null;
		update?: {
			done: string[];
			/** Each done package's version after the press: UNDO checks it is still there. */
			ver: string[];
			failed: string[];
			untrusted: string[];
			/** Refused: another installed extension has its sources, and `by` names that one. */
			held: string[];
			by: string[];
			of: number;
			noUpdate: number;
		} | null;
		remove?: {
			done: string[];
			stayed: string[];
			series: number;
			queued: number;
			followed: number;
		} | null;
		back?: { done: string[] } | null;
		/** What is ticked now, so UNDO lands with the same rows ticked. */
		selection?: string[];
		/**
		 * Whether SELECT is on now. The band outlives ✕ (it is the URL's), so an
		 * UNDO pressed after leaving SELECT must not land back in it.
		 */
		selecting?: boolean;
		/** The drawn rows' names, for a band that names one. */
		names?: Record<string, string>;
	} = $props();

	// The band's own URL parameters, said once: what bandQuery (select.server.ts) writes.
	const PARAMS = [
		'band',
		'flag',
		'to',
		'from',
		'of',
		'chg',
		'miss',
		'gone',
		'done',
		'ver',
		'stayed',
		'untrusted',
		'held',
		'by',
		'series',
		'queued',
		'followed',
		// ?/updateSome's rows that had no update.
		'no'
	] as const;
	const dismiss = () => clearBandUrl(PARAMS);
	// `encodeFacts`' shape (select.server.ts), said here so the client need not
	// import the server module; `|` is in neither kind of source id.
	/**
	 * UNDO's action. While selecting it carries the selection, so a no-script
	 * refusal lands still selecting; after ✕ it carries nothing, and UNDO lands
	 * on EXTENSIONS as it was left.
	 */
	const undoAction = $derived.by(() => {
		if (!selecting) return `${base}?/undoFlags`;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, never read reactively
		const p = new URLSearchParams({ select: '1' });
		for (const pkg of selection) p.append('pkg', pkg);
		p.set('/undoFlags', '');
		return `${base}?${p}`;
	});
	const factsUrl = $derived(
		(flags?.facts ?? []).map((f) => `${f.sourceId}|${f.previous ? 1 : 0}`).join(',')
	);

	const FLAG_NAMES = {
		hidden: m.ext_flag_hidden,
		addedHidden: m.ext_flag_added_hidden,
		offHistory: m.ext_flag_off_history,
		neverTracked: m.ext_flag_never_tracked
	} as const;
	const meaning = (flag: keyof typeof FLAG_NAMES, to: boolean) => {
		if (flag === 'hidden') return to ? m.ext_meaning_hidden_on() : m.ext_meaning_hidden_off();
		if (flag === 'addedHidden')
			return to ? m.ext_meaning_added_hidden_on() : m.ext_meaning_added_hidden_off();
		if (flag === 'offHistory')
			return to ? m.ext_meaning_off_history_on() : m.ext_meaning_off_history_off();
		return to ? m.ext_meaning_never_tracked_on() : m.ext_meaning_never_tracked_off();
	};

	const ext = (n: number) => m.ext_n_extensions({ count: n, n: num(n) });
	const sources = (n: number) => m.ext_sources({ count: n, n: num(n) });
	const flagsTitle = $derived(
		flags
			? // Nothing could change (every row was gone or its sources unknown):
				// do not name the switch as if it went on.
				flags.chg === 0
				? m.ext_band_not_changed()
				: flags.flag === 'hidden' && flags.to
					? m.ext_band_hidden({ what: ext(flags.chg) })
					: (flags.chg === flags.of ? m.ext_band_flag : m.ext_band_flag_of)({
							flag: FLAG_NAMES[flags.flag](),
							state: flags.to ? m.settings_on() : m.settings_off(),
							n: num(flags.chg),
							of: num(flags.of)
						})
			: ''
	);
	const flagsDetail = $derived(
		flags
			? [
					sources(flags.facts.length),
					flags.chg === 0 ? '' : meaning(flags.flag, flags.to),
					flags.gone.length
						? m.ext_band_gone({ count: flags.gone.length, n: num(flags.gone.length) })
						: '',
					flags.miss.length
						? m.ext_band_miss({ count: flags.miss.length, n: num(flags.miss.length) })
						: ''
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);
	const updateTitle = $derived(
		update
			? update.done.length === update.of
				? m.ext_band_updated({ what: ext(update.done.length) })
				: m.ext_band_updated_of({ a: num(update.done.length), b: num(update.of) })
			: ''
	);
	const updateDetail = $derived.by(() => {
		if (!update) return '';
		const named = (list: string[]) => list.map((p) => (names[p] ?? p).toUpperCase()).join(', ');
		const parts: string[] = [];
		if (update.failed.length) parts.push(m.ext_band_no_answer({ names: named(update.failed) }));
		if (update.untrusted.length)
			parts.push(m.ext_band_other_key({ names: named(update.untrusted) }));
		if (update.held.length)
			parts.push(
				`${update.held
					.map((p, i) =>
						m.ext_band_held({
							name: (names[p] ?? p).toUpperCase(),
							by: (update.by[i] || m.ext_another_extension()).toUpperCase()
						})
					)
					.join(' · ')} · ${m.ext_band_remove_that()}`
			);
		// Nothing failed: say what had no update at all, and that UNDO goes back.
		if (!parts.length)
			parts.push(m.ext_band_no_update({ count: update.noUpdate, n: num(update.noUpdate) }));
		return parts.join(' · ');
	});
	const removeTitle = $derived(remove ? m.ext_band_removed({ what: ext(remove.done.length) }) : '');
	const removeDetail = $derived(
		remove
			? [
					m.ext_band_series_stay({ count: remove.series, n: num(remove.series) }),
					remove.stayed.length
						? m.ext_band_stayed({ count: remove.stayed.length, n: num(remove.stayed.length) })
						: ''
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);
</script>

{#if flags}
	<Band title={flagsTitle} detail={flagsDetail} ondismiss={dismiss}>
		{#snippet action()}
			{#if flags.facts.length}
				<form method="POST" action={undoAction} use:enhance>
					<input type="hidden" name="flag" value={flags.flag} />
					<input type="hidden" name="to" value={flags.to ? '1' : '0'} />
					<input type="hidden" name="from" value={factsUrl} />
					{#if selecting}
						<input type="hidden" name="select" value="1" />
						{#each selection as pkg (pkg)}<input type="hidden" name="pkg" value={pkg} />{/each}
					{/if}
					<button type="submit">{m.settings_undo()}</button>
				</form>
			{/if}
		{/snippet}
	</Band>
{:else if update}
	<Band title={updateTitle} detail={updateDetail} ondismiss={dismiss}>
		{#snippet action()}
			{#if update.done.length}
				<form method="POST" action="{base}?/undoUpdate" use:enhance>
					{#each update.done as pkg, i (pkg)}<input type="hidden" name="pkg" value={pkg} /><input
							type="hidden"
							name="ver"
							value={update.ver[i] ?? ''}
						/>{/each}
					<button type="submit">{m.settings_undo()}</button>
				</form>
			{/if}
		{/snippet}
	</Band>
{:else if remove}
	<Band title={removeTitle} detail={removeDetail} ondismiss={dismiss} />
{:else if back}
	<Band
		title={m.ext_band_back({ what: ext(back.done.length) })}
		detail={m.ext_band_back_detail()}
		ondismiss={dismiss}
	/>
{/if}
