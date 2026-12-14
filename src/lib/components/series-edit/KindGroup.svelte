<script lang="ts">
	import { num } from '$lib/i18n/format';
	import { kindLabel } from '$lib/library/labels';
	import { catalogueName, catalogueOf } from '$lib/library/catalogues';
	import { changesWithSave, kindFacts, type Kind } from '$lib/library/kinds';
	import { m } from '$lib/paraglide/messages';
	import type { EditView } from '../../../routes/series/[id]/edit/view.server';
	import { directionWord, filesWord, kindWhy } from './words';

	/**
	 * Group 04 of the edit page (doc/KINDS.md, "What may become what"; handoff
	 * edit-series, kind/): every kind there is, each saying in a few words what it
	 * does or why this series can't be one, and in a sentence once it is picked,
	 * focused or pressed. One that can't be is dimmed and still answers.
	 */
	let {
		kind,
		now,
		picked,
		live,
		onpick,
		onplan
	}: {
		kind: EditView['kind'];
		now: Kind;
		/** Picked here and not saved. */
		picked: Kind | null;
		live: boolean;
		onpick: (to: Kind) => void;
		/** One that moves files is the plan's to change, not SAVE's. */
		onplan: (to: Kind) => void;
	} = $props();

	type Offer = EditView['kind']['offers'][number];
	/** The cell last focused or pressed, whose sentence is said. */
	let looked = $state<Kind | null>(null);
	const can = (o: Offer) =>
		o.refused === null && (changesWithSave(now, o.kind) || o.plan !== null || o.kind === now);

	function sub(o: Offer): string {
		if (o.change === 'now') return m.edit_kind_now();
		if (o.refused) {
			const n = num(o.refused.n);
			return {
				chapters: () => m.edit_kind_n_chapters({ n }),
				books: () => m.edit_kind_n_books({ n }),
				episodes: () => m.edit_kind_n_episodes({ n }),
				followed: m.edit_kind_followed,
				grouped: () => m.edit_kind_n_grouped({ n }),
				folders: m.edit_kind_own_folders,
				none: m.edit_kind_none
			}[o.refused.why]();
		}
		if (o.change === 'light') return directionWord(o.reads);
		if (o.change === 'entries')
			return kindFacts(o.kind).grouping === 'books'
				? m.edit_kind_as_books()
				: m.edit_kind_as_chapters();
		if (o.change === 'files')
			return m.edit_kind_moves({ catalogue: catalogueName(catalogueOf(o.kind)).toUpperCase() });
		return filesWord(now);
	}

	const said = $derived.by((): { head: string; detail: string; prose: boolean } | null => {
		const o = kind.offers.find((x) => x.kind === (looked === now ? picked : (looked ?? picked)));
		const from = kindLabel(now);
		if (!o)
			return kind.offers.some((x) => x.plan)
				? { head: m.edit_kind_video_head(), detail: m.edit_kind_video_detail(), prose: false }
				: null;
		const to = kindLabel(o.kind);
		if (!can(o)) return { ...kindWhy(now, o), prose: true };
		if (o.plan)
			return {
				head: m.edit_kind_moves_head({ from, to }),
				detail: m.edit_kind_moves_detail(),
				prose: false
			};
		const books = kindFacts(o.kind).grouping === 'books';
		const light = o.change === 'light';
		const was = kind.offers.find((x) => x.kind === now)!.reads;
		const direction = kind.ownDirection
			? m.edit_kind_direction_stays({ direction: directionWord(o.reads) })
			: o.reads !== was
				? m.edit_kind_direction_becomes({ direction: directionWord(o.reads) })
				: '';
		return {
			head: light
				? m.edit_kind_light({ from, to })
				: books
					? m.edit_kind_to_book({ from, to })
					: m.edit_kind_to_chapter({ from, to }),
			detail: [
				light ? m.edit_kind_light_detail() : books ? m.edit_kind_no_move() : m.edit_kind_can_move(),
				books && kind.lists ? m.edit_kind_no_lists() : '',
				direction,
				picked === o.kind ? m.edit_kind_save_writes() : ''
			]
				.filter(Boolean)
				.join(' · '),
			prose: false
		};
	});

	function press(o: Offer) {
		looked = o.kind;
		if (!can(o)) return;
		if (o.plan) onplan(o.kind);
		else onpick(o.kind);
	}
</script>

<div class="kinds" role="group" aria-label={m.edit_fact_kind()} data-kinds>
	{#each kind.offers as o (o.kind)}
		<button
			type="button"
			class:now={o.kind === now}
			class:on={o.kind === picked}
			class:no={!can(o)}
			aria-pressed={o.kind === (picked ?? now)}
			aria-disabled={!can(o)}
			disabled={!live}
			data-kind={o.kind}
			onfocus={() => (looked = o.kind)}
			onblur={() => (looked = null)}
			onclick={() => press(o)}
		>
			<span class="kw">{kindLabel(o.kind)}</span><span class="s">{sub(o)}</span>
		</button>
	{/each}
</div>
<div class="why" aria-live="polite" data-kind-why hidden={!said}>
	{#if said}
		<span class="head">{said.head}</span>
		<span class:prose={said.prose}>{said.detail}</span>
	{/if}
</div>

<style>
	.kinds {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: 1px;
		background: var(--line-1);
	}
	button {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		min-height: 56px;
		min-width: 0;
		padding: 6px 8px;
		border: 0;
		border-radius: 0;
		background: var(--surface-page);
		color: var(--text-1);
		font: var(--type-control);
		letter-spacing: 0.04em;
		text-align: center;
		cursor: pointer;
	}
	.s {
		font: 400 11px/1.25 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.now {
		box-shadow: inset 0 -3px 0 var(--accent);
	}
	.on,
	button:active:not(:disabled, .no) {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.on .s,
	button:active:not(:disabled, .no) .s {
		color: inherit;
		opacity: 0.75;
	}
	.no {
		cursor: default;
	}
	.no .kw {
		opacity: 0.4;
	}
	.why {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 12px 18px;
		border-top: var(--hairline);
		font: var(--type-meta);
		letter-spacing: normal;
		color: var(--text-2);
	}
	.why[hidden] {
		display: none;
	}
	.head {
		font-weight: 500;
		color: var(--text-1);
	}
	.prose {
		font: 400 15px/1.55 var(--font-sans);
		color: var(--text-prose);
	}
	@media (max-width: 599px) {
		.kinds {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
		/* Seven kinds in two rows of four: the eighth place is the page's. */
		.kinds::after {
			content: '';
			background: var(--surface-page);
		}
		button {
			padding: 6px 4px;
		}
		.why {
			padding: 12px;
		}
	}
</style>
