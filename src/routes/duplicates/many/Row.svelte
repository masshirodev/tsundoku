<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { longpress } from '$lib/actions/longpress';
	import { bookCoverSrc, pageLargeSrc } from '$lib/library/links';
	import {
		goesWith,
		pagesToLook,
		reasonOf,
		takesOver,
		type ManyRow
	} from '$lib/library/dupes-many';
	import type { ManyCopy } from '$lib/server/dupes-many';
	import { reasonSaid } from '$lib/web/dupes-many-words';
	import { choices, choose, isLeftOut, isTicked, stayOf } from '$lib/web/dupes-many.svelte';

	/**
	 * A book of the list: the copy that stays, always first, the ones that go, and
	 * why (doc/DUPLICATE-BOOKS.md, "Many at once"). The whole row is the tick's own
	 * button, stretched over it; the row's cells sit above that. What the row is
	 * stands in words on it, so none of its states rests on colour.
	 */
	let {
		row,
		open,
		onopen,
		onmenu,
		oncompare,
		onlook,
		onbroken
	}: {
		row: ManyRow<ManyCopy>;
		/** What is open under the row. */
		open: 'which' | 'larger' | null;
		onopen: (what: 'which' | 'larger' | null) => void;
		onmenu: () => void;
		oncompare: () => void;
		/** A page of this copy was drawn, or could not be. */
		onlook: (entryId: number) => void;
		onbroken: (entryId: number) => void;
	} = $props();

	const stay = $derived(stayOf(row));
	const on = $derived(isTicked(row));
	const out = $derived(isLeftOut(row));
	const goes = $derived(stay === null ? [] : goesWith(row, stay));
	/** The staying copy first; one that isn't alike with it is not in the row's answer. */
	const kept = $derived(row.copies.find((c) => c.entryId === stay) ?? null);
	const rest = $derived(kept ? goes : row.copies.slice(1));
	const first = $derived(kept ?? row.copies[0]);
	const why = $derived(reasonOf(row, stay));
	const said = $derived(reasonSaid(why));
	const over = $derived(kept ? takesOver(kept, goes) : []);
	const at = $derived(choices.get(row.id)?.look ?? 0);
	const pages = $derived(row.known ? [] : pagesToLook(row, stay, at));
	const artOf = (id: number) => row.copies.find((c) => c.entryId === id)!.art;

	const role = (c: ManyCopy) =>
		stay === null
			? m.many_a_copy()
			: c.entryId === stay
				? out
					? m.many_would_stay()
					: m.many_stays()
				: out
					? m.many_would_go()
					: m.many_goes();

	function press() {
		if (stay === null) onopen(open === 'which' ? null : 'which');
		// An unknown row unticked is one not looked at yet, not one left out.
		else choose(row.id, { ticked: on ? (row.known ? false : undefined) : true });
	}
	const swap = () => choose(row.id, { stay: stay === row.stay ? goes[0].entryId : row.stay! });
	/** Two copies swap; more are chosen between. */
	const two = $derived(row.copies.length === 2 && row.stay !== null);
	const which = (id: number) => {
		choose(row.id, { stay: id, ticked: true });
		onopen(null);
	};
	let broken = $state<Record<number, boolean>>({});
</script>

{#snippet copy(c: ManyCopy, stays: boolean)}
	<div class="cp" class:go={!stays}>
		<div class="cv" class:ring={stays && stay !== null && !out}>
			<img src={bookCoverSrc(c.entryId, c.art.coverPage)} alt="" loading="lazy" />
			{#if c.hidden}<span class="hid">{m.many_hidden()}</span>{/if}
		</div>
		<div class="t">
			<div class="f">
				<b>{role(c)}</b> · {(c.site || '—').toUpperCase()} ·
				<span class="nb"
					>{num(c.pages)} P ·
					{#if c.language}{c.language.toUpperCase()}{:else}<span class="u">{m.many_unknown()}</span
						>{/if}</span
				>
			</div>
			<div class="n">{c.title}</div>
		</div>
	</div>
{/snippet}

{#snippet look(large: boolean)}
	{#each pages as p (p.entryId)}
		<div class="pgx">
			{#if p.page === null || broken[p.entryId]}
				<div class="im none">
					<span>{m.many_no_page()}</span><span>{m.many_no_page_run()}</span>
				</div>
			{:else}
				<div class="im" class:large>
					<img
						src={pageLargeSrc(artOf(p.entryId), p.page - 1)}
						alt=""
						loading="lazy"
						onload={() => onlook(p.entryId)}
						onerror={() => {
							broken[p.entryId] = true;
							onbroken(p.entryId);
						}}
					/>
				</div>
			{/if}
			<div class="pc">
				<b
					>{stay === null
						? m.many_a_copy()
						: p.entryId === stay
							? m.many_stays()
							: m.many_goes()}</b
				>{#if p.page !== null}<span>{m.many_page({ n: num(p.page) })}</span>{/if}
			</div>
		</div>
	{/each}
{/snippet}

<div class="row" class:on class:out class:lk={!row.known} data-row={row.id}>
	<div class="tk">
		<!-- `fill`: a pressed button that sinks is scaled, and becomes the frame its stretched
		     area is measured from. The press would then end outside it, and tick nothing. -->
		<button
			type="button"
			data-press="fill"
			class="box"
			role="checkbox"
			aria-checked={on}
			aria-label={m.many_tick_name({ title: first.title })}
			data-focus-mark="in"
			onclick={press}
			use:longpress={onmenu}>{on ? '✓' : ''}</button
		>
	</div>
	<div class="who">
		{@render copy(first, true)}
		<div class="gos">
			{#each rest as c (c.entryId)}{@render copy(c, stay === null)}{/each}
		</div>
	</div>
	<div class="why">
		{#if out}<b>{m.many_left_out()}</b><span>{said.head}</span>
		{:else}<b>{said.head}</b>{#if said.detail}<span>{said.detail}</span>{/if}{/if}
		<span>{m.many_match({ matched: num(why.matched), most: num(why.most) })}</span>
		{#if over.length}<span class="tk2">{m.many_takes_over({ what: over.join(' · ') })}</span>{/if}
	</div>
	{#if !row.known}
		<div class="pgs" style:--n={pages.length}>{@render look(false)}</div>
	{/if}
	<div class="acts">
		{#if !row.known}
			<button
				type="button"
				class="quick"
				onclick={() => choose(row.id, { ticked: out ? undefined : false })}
				>{out ? m.many_put_back() : m.many_leave_out()}</button
			>
			<button type="button" class="quick" onclick={() => choose(row.id, { look: at + 1 })}
				>{m.many_other_page()}</button
			>
			<button type="button" onclick={() => onopen(open === 'larger' ? null : 'larger')}
				>{open === 'larger' ? m.many_smaller() : m.many_larger()}</button
			>
		{/if}
		{#if two}
			<button type="button" onclick={swap}
				>{stay === row.stay ? m.many_keep_other() : m.many_back_to_pick()}</button
			>
		{:else}
			<button type="button" onclick={() => onopen(open === 'which' ? null : 'which')}
				>{open === 'which' ? m.many_close() : m.many_choose()}</button
			>
		{/if}
		<button type="button" onclick={oncompare}>{m.many_compare()}</button>
	</div>
	<button type="button" class="change" onclick={onmenu}>{m.many_change()}</button>
</div>
{#if open === 'which'}
	<div class="open" role="radiogroup" aria-label={m.many_which({ n: num(row.copies.length) })}>
		<div class="lab">
			<div>{m.many_which({ n: num(row.copies.length) })}</div>
			<div>{m.many_others_go()}</div>
		</div>
		{#each row.copies as c (c.entryId)}
			<button
				type="button"
				class="opt"
				role="radio"
				aria-checked={stay === c.entryId}
				data-focus-mark="in"
				onclick={() => which(c.entryId)}
			>
				<span class="rad"></span>
				<span class="cv"
					><img src={bookCoverSrc(c.entryId, c.art.coverPage)} alt="" loading="lazy" /></span
				>
				<span class="t">
					<span class="n">{c.title}</span>
					<span class="f"
						>{[
							(c.site || '—').toUpperCase(),
							c.language ? c.language.toUpperCase() : m.many_unknown(),
							`${num(c.pages)} P`,
							`${c.width} × ${c.height}`,
							...(c.entryId === row.stay ? [m.many_the_pick()] : [])
						].join(' · ')}</span
					>
				</span>
			</button>
		{/each}
	</div>
{:else if open === 'larger'}
	<div class="open big" style:--n={pages.length}>{@render look(true)}</div>
{/if}

<style>
	.row {
		display: grid;
		grid-template-columns: 64px minmax(0, 1fr) 268px 148px;
		min-height: 96px;
		border-bottom: var(--hairline);
		background: var(--surface-page);
		position: relative;
		isolation: isolate;
	}
	.row.lk {
		grid-template-columns: 64px minmax(0, 1fr) 624px 148px;
	}
	.tk {
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
	}
	button {
		font: inherit;
		color: inherit;
		background: none;
		border: 0;
		border-radius: 0;
		padding: 0;
		cursor: pointer;
	}
	.box {
		width: 26px;
		height: 26px;
		border: 2px solid var(--text-2);
		font: 500 16px/1 var(--font-mono);
		/* The list's bars stay over it, top and bottom. */
		scroll-margin: 190px 0 120px;
	}
	/* The whole row is this button's, over its covers and titles, under its cells. */
	.box::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
	}
	.box:focus-visible {
		box-shadow: none;
	}
	/* The ring is a layer of its own, over the cells. It takes no press, and the box's
	   stretched area must keep taking them: a press gives the box its focus halfway. */
	.row:has(.box:focus-visible)::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 3;
		box-shadow: var(--focus-ring-in);
		pointer-events: none;
	}
	.on .box {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.who {
		min-width: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
	}
	.lk .who {
		grid-template-columns: minmax(0, 1fr);
		align-content: center;
	}
	.cp {
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 10px 12px;
	}
	.gos {
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
	}
	.gos .cp + .cp {
		padding-top: 0;
	}
	.t {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		text-align: left;
	}
	.f {
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.f b,
	.pc b {
		font-weight: 500;
		letter-spacing: var(--tracking-label);
		color: var(--text-1);
	}
	.u {
		font-weight: 500;
		color: var(--text-1);
	}
	.nb {
		white-space: nowrap;
	}
	.n {
		font: 500 15px/1.3 var(--font-sans);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.go .n,
	.out .n {
		font-weight: 400;
		color: var(--text-2);
	}
	.cv {
		position: relative;
		flex: none;
		width: 44px;
		height: 64px;
		background: var(--surface-panel);
	}
	.cv img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.cv.ring {
		box-shadow: var(--select-ring);
	}
	.hid {
		position: absolute;
		left: 0;
		top: 0;
		padding: 2px 4px;
		background: var(--reveal);
		color: var(--on-reveal);
		font: 500 10px/1 var(--font-mono);
	}
	.out {
		background: var(--surface-panel);
	}
	.out .cv {
		opacity: 0.5;
	}
	.why {
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		padding: 10px 12px;
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.why b {
		font-weight: 500;
		color: var(--text-1);
	}
	.why .tk2 {
		font-weight: 500;
		color: var(--accent);
	}
	/* The unknown row's reason goes under its copies, its pages beside both. */
	.lk .why {
		grid-column: 2;
		grid-row: 2;
		justify-content: flex-start;
		padding-top: 0;
	}
	.lk .tk {
		grid-row: 1 / span 2;
	}
	.lk .pgs {
		grid-column: 3;
		grid-row: 1 / span 2;
	}
	.lk .acts {
		grid-column: 4;
		grid-row: 1 / span 2;
	}
	.pgs {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		align-items: center;
		padding: 0 6px;
		border-left: var(--hairline);
	}
	.pgx {
		min-width: 0;
		padding: 10px 6px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.im {
		border: var(--hairline);
		background: var(--surface-panel);
		aspect-ratio: 4 / 3;
		overflow: hidden;
	}
	.im img {
		display: block;
		width: 100%;
		height: 100%;
		/* The same place of both pages, so the same speech sits at the same height. */
		object-fit: cover;
		object-position: 50% 18%;
	}
	.im.large {
		aspect-ratio: auto;
	}
	.im.large img {
		height: auto;
	}
	.im.none {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 10px;
		text-align: center;
		font: 400 12px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.pc {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font: 400 12px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.acts {
		position: relative;
		z-index: 2;
		display: flex;
		flex-direction: column;
		border-left: var(--hairline);
		font: 500 12px/1.2 var(--font-mono);
		background: inherit;
	}
	.acts button {
		flex: 1;
		min-height: 44px;
		padding: 0 10px;
	}
	.acts button + button {
		border-top: var(--hairline);
	}
	.acts button:active,
	.change:active,
	.opt:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.change {
		display: none;
		position: relative;
		z-index: 2;
		min-height: 44px;
		border-left: var(--hairline);
		border-top: var(--hairline);
		font: 500 12px/1.2 var(--font-mono);
	}
	.open {
		border-bottom: var(--hairline);
		background: var(--surface-panel);
	}
	.open.big {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		padding: 6px calc(var(--pad) - 6px);
	}
	.lab {
		display: flex;
		justify-content: space-between;
		gap: 16px;
		padding: 18px var(--pad) 12px;
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	.opt {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 14px;
		min-height: 88px;
		padding: 12px var(--pad);
		border-top: var(--hairline);
	}
	.rad {
		flex: none;
		width: 22px;
		height: 22px;
		border: 2px solid var(--text-2);
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.opt[aria-checked='true'] .rad {
		border-color: var(--accent);
	}
	.opt[aria-checked='true'] .rad::after {
		content: '';
		width: 10px;
		height: 10px;
		background: var(--accent);
	}
	/* The tablet upright, or a narrow window: the reason and the cells on lines of their own. */
	@media (max-width: 1199px) {
		.row,
		.row.lk {
			grid-template-columns: 60px minmax(0, 1fr) minmax(0, 1fr);
		}
		.row .tk {
			grid-row: 1 / span 4;
		}
		.row .who {
			grid-column: 2 / span 2;
			grid-row: 1;
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
		.row .why {
			grid-column: 2;
			grid-row: 2;
			padding: 4px 12px 12px;
		}
		.row .acts {
			grid-column: 3;
			grid-row: 2;
			flex-direction: row;
			border-top: var(--hairline);
		}
		.row.lk .why,
		.row.lk .pgs,
		.row.lk .acts {
			grid-column: 2 / span 2;
			border-left: 0;
		}
		.row.lk .pgs {
			grid-row: 3;
		}
		.row.lk .acts {
			grid-row: 4;
		}
		.acts button + button {
			border-top: 0;
			border-left: var(--hairline);
		}
	}
	/* The phone: stacked, one cell for the changes. */
	@media (max-width: 599px) {
		.row,
		.row.lk {
			grid-template-columns: 48px minmax(0, 1fr) 84px;
		}
		.row .tk {
			align-items: flex-start;
			padding-top: 22px;
		}
		.row .who {
			grid-template-columns: minmax(0, 1fr);
		}
		.cp,
		.gos .cp + .cp {
			gap: 10px;
			padding: 10px 12px 4px 10px;
		}
		.cv {
			width: 36px;
			height: 52px;
		}
		.n {
			font-size: 14px;
		}
		.row .why,
		.row.lk .why {
			grid-column: 2;
			padding: 4px 6px 10px 10px;
		}
		.row .acts,
		.acts button:not(.quick) {
			display: none;
		}
		/* Looking at page after page, the two that are pressed most stay out. */
		.row.lk .acts {
			display: flex;
		}
		.change {
			display: block;
			grid-column: 3;
			grid-row: 2;
		}
		.pgs {
			padding: 0 4px;
		}
		.pgx {
			padding: 4px 4px 8px;
		}
	}
	/* The TV: the reason under the copies; HOLD OK is what changes a row. */
	@media (pointer: none) and (min-width: 900px) {
		.row,
		.row.lk {
			grid-template-columns: 56px minmax(0, 1fr);
		}
		.row .tk {
			grid-row: 1 / span 3;
		}
		.row .who,
		.row .why,
		.row.lk .why,
		.row.lk .pgs {
			grid-column: 2;
		}
		.row .who {
			grid-row: 1;
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
		.row .why {
			grid-row: 2;
			padding: 0 12px 10px;
			font-size: 15px;
		}
		.row.lk .pgs {
			grid-row: 3;
			border-left: 0;
		}
		.row .acts,
		.change {
			display: none;
		}
		.f,
		.pc,
		.im.none {
			font-size: 15px;
		}
		.n {
			font-size: 17px;
		}
		.lab {
			font-size: 15px;
		}
		.nb {
			white-space: normal;
		}
	}
</style>
