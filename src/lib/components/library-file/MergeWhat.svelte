<script lang="ts">
	import { num, upper } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { Example, MergePreview } from '$lib/server/library-file/opened';
	import Pick from './Pick.svelte';

	/**
	 * What opening does to the series already here (boards C5, P4, T4): an example of
	 * each thing that happens, then where the two libraries differ, which stays this
	 * one's unless ticked. The rules are library-file/merge.ts', as the write's are.
	 */
	let {
		merge,
		total,
		no,
		ratings = $bindable(false),
		settings = $bindable(false)
	}: {
		merge: MergePreview;
		total: number;
		/** The sections' numbers: what changes, and where they differ. */
		no: [string, string];
		ratings?: boolean;
		settings?: boolean;
	} = $props();

	const label = (l: string | null) => (l === null ? '—' : upper(l));
	const cells = (e: Example): { here: string; file: string; tag: string; look: string } => {
		if (e.what === 'rating')
			return {
				here: m.merge_rated({ n: num(e.here) }),
				file: m.merge_rated({ n: num(e.file) }),
				tag: ratings
					? m.merge_tag_rating_takes({ n: num(e.file) })
					: m.merge_tag_rating({ n: num(e.here) }),
				look: ratings ? 'acc' : ''
			};
		if (e.what === 'shelf')
			return {
				here: upper(e.here.join(' · ')) || '—',
				file: upper(e.file.join(' · ')),
				tag: m.merge_tag_shelf({ name: upper(e.to.join(', ')) }),
				look: ''
			};
		return {
			here: e.what === 'new' ? '—' : label(e.here),
			file: label(e.file),
			tag:
				e.what === 'new'
					? m.merge_new()
					: e.what === 'stays'
						? m.merge_tag_stays({ label: label(e.here) })
						: e.after === e.here
							? m.merge_tag_place()
							: m.merge_tag_moves({ label: label(e.after) }),
			look: e.what === 'new' ? 'inv' : e.what === 'moves' ? 'acc' : ''
		};
	};
	const differ = $derived(
		merge.ratings.differ + merge.ratings.taken > 0 ||
			merge.shelves.names.length > 0 ||
			merge.favourites > 0 ||
			merge.settings > 0
	);
</script>

{#if merge.examples.length > 0}
	<div class="lab">
		<span>{no[0]} — {m.merge_change()}</span><span class="r wide"
			>{m.merge_change_of({ n: num(merge.examples.length), total: num(total) })}</span
		>
	</div>
	<div class="mt" role="table" aria-label={m.merge_change()}>
		<div class="row" role="row">
			<div class="hd" role="columnheader">{m.merge_col_series()}</div>
			<div class="hd side" role="columnheader">{m.merge_col_here()}</div>
			<div class="hd side" role="columnheader">{m.merge_col_file()}</div>
			<div class="hd" role="columnheader">{m.merge_col_what()}</div>
		</div>
		{#each merge.examples as e (`${e.what} ${e.title}`)}
			{@const c = cells(e)}
			<div class="row" role="row">
				<div class="t" role="cell">{e.title}</div>
				<div class="side" role="cell">{c.here}</div>
				<div class="side" role="cell">{c.file}</div>
				<div role="cell"><span class="tag {c.look}">{c.tag}</span></div>
			</div>
		{/each}
	</div>
{/if}

{#if differ}
	<div class="lab">
		<span>{no[1]} — {m.merge_differ()}</span><span class="r wide">{m.merge_differ_meta()}</span>
	</div>
	<div class="blk" data-differ>
		{#if merge.ratings.differ + merge.ratings.taken > 0}
			<div class="pick">
				<div class="to" aria-hidden="true">{m.merge_ratings_take()}</div>
				<Pick
					as="switch"
					name={m.merge_ratings({ count: merge.ratings.differ, n: num(merge.ratings.differ) })}
					meta={m.merge_ratings_meta({ n: num(merge.ratings.taken) })}
					on={ratings}
					onpress={() => (ratings = !ratings)}
				/>
			</div>
		{/if}
		{#if merge.shelves.names.length > 0}
			<div class="r">
				<div class="tx">
					<div class="a">
						{m.merge_shelves({
							count: merge.shelves.names.length,
							n: num(merge.shelves.names.length),
							names: merge.shelves.names.join(', ')
						})}
					</div>
					<div class="b">{m.merge_shelves_meta({ n: num(merge.shelves.series) })}</div>
				</div>
				<div class="cl">{m.merge_always()}</div>
			</div>
		{/if}
		{#if merge.favourites > 0}
			<div class="r">
				<div class="tx">
					<div class="a">
						{m.merge_favourites({ count: merge.favourites, n: num(merge.favourites) })}
					</div>
					<div class="b">{m.merge_favourites_meta()}</div>
				</div>
				<div class="cl">{m.merge_always()}</div>
			</div>
		{/if}
		{#if merge.settings > 0}
			<div class="pick">
				<div class="to" aria-hidden="true">{m.merge_settings_take()}</div>
				<Pick
					as="switch"
					name={m.merge_settings({ count: merge.settings, n: num(merge.settings) })}
					meta={m.merge_settings_meta()}
					on={settings}
					onpress={() => (settings = !settings)}
				/>
			</div>
		{/if}
	</div>
{/if}

<style>
	.mt {
		border: var(--hairline);
	}
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 140px 170px 280px;
	}
	.row + .row {
		border-top: var(--hairline);
	}
	.row > div {
		display: flex;
		align-items: center;
		min-width: 0;
		padding: 12px 16px;
		font: 400 14px/1.35 var(--font-mono);
		overflow-wrap: anywhere;
	}
	.row > .hd {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.row > .t {
		font: 500 15px/1.3 var(--font-sans);
	}
	.tag {
		padding: 3px 7px;
		border: 1px solid var(--line-2);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.tag.acc {
		border-color: var(--accent);
		color: var(--accent);
	}
	.tag.inv {
		background: var(--surface-inverse);
		border-color: var(--surface-inverse);
		color: var(--text-inverse);
	}
	/* What the switch does, beside it as the board draws it: the row's own name says
	   what differs. */
	.pick {
		position: relative;
	}
	.to {
		position: absolute;
		right: 112px;
		top: 0;
		bottom: 0;
		display: flex;
		align-items: center;
		font: 400 12px/1.5 var(--font-mono);
		pointer-events: none;
	}
	/* Twice itself, to come before the import screens' own `.r .tx`. */
	.pick.pick :global(.r .tx) {
		padding-right: 190px;
	}
	@media (max-width: 1099px) {
		.row {
			grid-template-columns: minmax(0, 1fr) 110px 120px 210px;
		}
	}
	@media (max-width: 599px) {
		.row {
			grid-template-columns: minmax(0, 1fr) minmax(0, 170px);
		}
		.row > div {
			padding: 10px 12px;
		}
		.row > .side {
			display: none;
		}
		/* The heading's whole width: its line beside it is the table's and the switch's to say. */
		.lab .r.wide {
			display: none;
		}
		.to {
			position: static;
			padding: 10px 12px 0;
		}
		.pick.pick :global(.r .tx) {
			padding-right: 12px;
		}
	}
</style>
