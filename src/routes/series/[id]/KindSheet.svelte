<script lang="ts">
	import { enhance } from '$app/forms';
	import type { ActionResult } from '@sveltejs/kit';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import type { KindSwitchPlan } from '$lib/server/kind-switch';
	import { catalogueName, catalogueOf } from '$lib/library/catalogues';
	import { KINDS, kindUnit, type Kind } from '$lib/library/kinds';
	import { editionHere } from '$lib/web/room';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { kindName } from '$lib/i18n/kinds';

	/**
	 * The kind switch's sheet. Only the kinds the source serves; picking one
	 * says, before anything happens, where each file goes, what changes and
	 * what stays, and the button names the move. A refusal sits on the kind it
	 * refuses, with its reason, not in an error after the tap; a file still
	 * downloading allows the pick and not the move, and nothing queues it for
	 * later. The move itself is `switchKind` (src/lib/server/kind-switch.ts).
	 *
	 * The measurements are the design's own (a 438px sheet, two 194px kinds,
	 * 48px path rows with a 72px label), not a ladder.
	 */
	let {
		open,
		title,
		source,
		kind,
		plans,
		pick = null,
		action = '?/switchKind',
		onclose,
		ondone
	}: {
		open: boolean;
		title: string;
		/** The source's name: `MOVIES MOD SERVES MOVIES AND SHOWS`. */
		source: string;
		kind: Kind;
		plans: KindSwitchPlan[];
		/** The kind already picked where it was opened from (the edit page's KIND group). */
		pick?: Kind | null;
		/** The series screen's own action, named in full from another page. */
		action?: string;
		onclose: () => void;
		ondone: (result: ActionResult) => void | Promise<void>;
	} = $props();

	// Functions, so each word is read in the language of the moment it is drawn.
	const MAKE: Partial<Record<Kind, () => string>> = {
		anime: m.series_kind_make_anime,
		movie: m.series_kind_make_movie,
		show: m.series_kind_make_show
	};
	const MANY: Partial<Record<Kind, () => string>> = {
		anime: m.series_kind_many_anime,
		movie: m.series_kind_many_movie,
		show: m.series_kind_many_show
	};
	/** Beside a kind of another catalogue, whose it is comes first. */
	const about = (to: Kind) =>
		kindUnit(to).short === ''
			? m.series_kind_one_entry()
			: catalogueOf(to) === catalogueOf(kind)
				? m.series_kind_episodes()
				: m.series_kind_catalogue_episodes({
						catalogue: catalogueName(catalogueOf(to)).toUpperCase()
					});
	const serves = $derived(
		KINDS.filter((k) => k === kind || plans.some((p) => p.to === k)).map(
			(k) => MANY[k]?.() ?? kindName(k)
		)
	);
	/** Few paths are read one by one; of many, two say how they go, and the rest go the same way. */
	const shown = (n: number) => (n > 3 ? 2 : n);
	let picked = $state<Kind | null>(null);
	let busy = $state(false);
	// Opened from the series screen, nothing is picked: the sheet says what a pick does first.
	$effect(() => {
		if (open) picked = pick;
	});
	const plan = $derived(plans.find((p) => p.to === picked) ?? null);
	const filesWord = (n: number) => m.series_kind_files({ count: n, n: num(n) });
	const button = $derived(
		!plan
			? null
			: plan.refused
				? { a: m.series_kind_nothing_to_change(), b: '', dim: true }
				: plan.busy || !plan.here
					? {
							a: MAKE[plan.to]?.() ?? '',
							b: plan.here ? m.series_kind_after_download() : m.series_kind_not_yet_here(),
							dim: true
						}
					: {
							a: MAKE[plan.to]?.() ?? '',
							b: plan.files.length
								? m.series_kind_move_files({ files: filesWord(plan.files.length) })
								: m.series_kind_nothing_to_move(),
							dim: false
						}
	);
</script>

<Sheet {open} {onclose} label={m.series_kind_label({ title })}>
	<div class="head sheet-head">
		<div class="who">
			<span class="h">{m.series_kind_head({ title: title.toUpperCase() })}</span>
			<span class="s"
				>{m.series_kind_serves({
					source: source.toUpperCase() || m.series_kind_its_source(),
					kinds:
						serves.length > 1
							? m.series_kind_and({ a: serves.slice(0, -1).join(', '), b: serves.at(-1) ?? '' })
							: serves.join('')
				})}</span
			>
		</div>
		<button type="button" class="cancel" onclick={onclose}>{m.series_kind_cancel()}</button>
	</div>
	<div class="body">
		<div class="lab"><span>01 — {m.series_kind_it_is()}</span></div>
		<div class="kinds" class:many={plans.length > 1} style:--n={plans.length + 1}>
			<div class="k now">
				<span class="kw">{kindName(kind)}</span>
				<span class="kn">{m.series_kind_now()}</span>
			</div>
			{#each plans as p (p.to)}
				<button
					type="button"
					class="k"
					class:on={picked === p.to}
					aria-pressed={picked === p.to}
					onclick={() => (picked = picked === p.to ? null : p.to)}
				>
					<span class="kw">{kindName(p.to)}</span>
					<span class="kn">{p.refused ?? about(p.to)}</span>
				</button>
			{/each}
		</div>

		{#if plan?.why?.why === 'grouped'}
			<p class="why">
				{m.series_kind_why_grouped()}
			</p>
		{:else if plan?.why?.why === 'folders'}
			<p class="why">
				{m.series_kind_why_folders()}
			</p>
		{:else if plan?.refused}
			<p class="why">
				{m.series_kind_why_movie()}
			</p>
		{:else if plan}
			{#if !plan.here}
				<p class="why">
					{editionHere() === 'local'
						? m.series_kind_not_here_phone()
						: m.series_kind_not_here_browser()}
				</p>
			{:else if plan.busy}
				<p class="why">
					{plan.files.length > 1
						? m.series_kind_busy_a({ busy: plan.busy })
						: m.series_kind_busy_the({ busy: plan.busy })}<br />{m.series_kind_busy_then()}
				</p>
			{/if}
			<div class="lab">
				<span
					>02 — {plan.files.length === 1
						? m.series_kind_file_moves()
						: m.series_kind_files_move()}</span
				><span>{filesWord(plan.files.length)}</span>
			</div>
			{#if plan.files.length}
				<div class="paths">
					{#each plan.files.slice(0, shown(plan.files.length)) as f, i (i)}
						<div class="pr" class:first={i === 0}>
							<span class="pl">{m.series_kind_from()}</span>
							<span class="pv"><span>{f.from.name}</span><span class="mu">{f.from.dir}</span></span>
						</div>
						<div class="pr">
							<span class="pl">{m.series_kind_to()}</span>
							<span class="pv"><span>{f.to.name}</span><span class="mu">{f.to.dir}</span></span>
						</div>
					{/each}
				</div>
			{:else}
				<p class="words">
					{m.series_kind_nothing_here({ folder: plan.folder.to.toUpperCase() })}
				</p>
			{/if}
			<div class="lab"><span>03 — {m.series_kind_what_changes()}</span></div>
			<p class="words">
				{[
					...plan.changes,
					...(plan.files.length > shown(plan.files.length)
						? [
								m.series_kind_more_files({
									count: plan.files.length - shown(plan.files.length),
									n: num(plan.files.length - shown(plan.files.length))
								})
							]
						: [])
				].join(' · ')}
			</p>
			<div class="lab"><span>04 — {m.series_kind_what_stays()}</span></div>
			<p class="words">{plan.stays.join(' · ')}</p>
		{/if}
	</div>
	{#if button}
		<form
			method="POST"
			{action}
			class="foot"
			use:enhance={() => {
				busy = true;
				return async ({ result }) => {
					busy = false;
					await ondone(result);
				};
			}}
		>
			<input type="hidden" name="kind" value={plan?.to} />
			<button type="submit" class="go" class:dim={button.dim} disabled={button.dim || busy}>
				<span>{button.a}</span>{#if button.b}<span class="gb">{button.b}</span>{/if}
			</button>
		</form>
	{/if}
</Sheet>

<style>
	.head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: 1px solid var(--line-1);
	}
	.who {
		display: flex;
		flex: 1;
		min-width: 0;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 0 24px;
	}
	.h {
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.s {
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.cancel {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: 1px solid var(--line-1);
		background: none;
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.body {
		display: flex;
		flex-direction: column;
		padding-bottom: 20px;
		overflow-y: auto;
	}
	.lab {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 20px 24px 10px;
		font: var(--type-label);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.kinds {
		display: grid;
		/* The kinds' own width, 194px each, never the sheet's. */
		grid-template-columns: repeat(var(--n), 194px);
		width: max-content;
		margin: 0 24px;
		border: 1px solid var(--line-1);
	}
	/* Three don't fit at that width: they share the sheet's. */
	.kinds.many {
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		width: auto;
	}
	.k {
		text-align: center;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-height: 56px;
		padding: 6px 8px;
		border: 0;
		border-right: 1px solid var(--line-1);
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.k:last-child {
		border-right: 0;
	}
	.k.now {
		cursor: default;
	}
	.k.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.kn {
		font: 400 11px var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.k.on .kn {
		color: inherit;
		opacity: 0.7;
	}
	.paths {
		display: flex;
		flex-direction: column;
		margin: 0 24px;
		border: 1px solid var(--line-1);
	}
	.pr {
		display: flex;
		align-items: stretch;
		min-height: 48px;
		border-top: 1px solid var(--line-1);
	}
	.pr.first {
		border-top: 0;
	}
	.pl {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		width: 72px;
		padding-left: 14px;
		border-right: 1px solid var(--line-1);
		font: 500 11px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.pv {
		display: flex;
		flex: 1;
		min-width: 0;
		flex-direction: column;
		justify-content: center;
		padding: 8px 12px;
		font: 400 12px/1.45 var(--font-mono);
		overflow-wrap: anywhere;
	}
	.mu {
		color: var(--text-2);
	}
	.words,
	.why {
		margin: 0;
		padding: 0 24px;
		font: 400 12px/1.6 var(--font-mono);
		color: var(--text-2);
	}
	.why {
		padding-top: 14px;
		color: var(--text-1);
	}
	.foot {
		flex-shrink: 0;
		border-top: 1px solid var(--line-1);
	}
	.go {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		min-height: 63px;
		padding: 0 24px;
		border: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.go.dim {
		opacity: 0.4;
		cursor: default;
	}
	.gb {
		font: 400 12px var(--font-mono);
	}
</style>
