<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { pollWhileVisible, refreshUnlessLeaving } from '$lib/refresh';
	import { sizeName } from '$lib/opds/formats';
	import { m } from '$lib/paraglide/messages';
	import type { PageData } from './$types';

	/**
	 * 00 — DOWNLOADING THE FILE (doc/OPDS.md, "A book sent whole"): asked
	 * again every half second until the book is kept, then the reader opens in
	 * its place. Always dark, as the reader is.
	 */
	let { data }: { data: PageData } = $props();
	const st = $derived(data.state);
	const pct = $derived(st?.total ? Math.min(100, Math.round((st.got / st.total) * 100)) : null);
	const reader = $derived(resolve('/read/[entry]', { entry: String(data.entry) }));
	const back = $derived(resolve('/series/[id]', { id: String(data.seriesId) }));

	// Asked again while it runs and the tab is shown. Its ways out are the ←
	// link and the system's back (Esc, a phone's back), a popstate: the screen's
	// own refresh skips once either has begun (`$lib/refresh`).
	$effect(() => {
		if (st?.state === 'done') {
			void goto(reader, { replaceState: true });
			return;
		}
		if (st?.state !== 'running') return;
		return pollWhileVisible(500, refreshUnlessLeaving);
	});
</script>

<svelte:head><title>{data.title.toLowerCase()} · downloading · tsundoku</title></svelte:head>

<div class="dl">
	<header class="bar">
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above -->
		<a class="back" href={back} aria-label={m.opds_back()}>←</a>
		<div class="title"><span class="t">{data.title}</span><span class="v">{data.label}</span></div>
	</header>
	<main>
		{#if st?.state === 'too-big'}
			<div class="label">{m.opds_dl_label_failed()}</div>
			<h1>{m.opds_too_big_h({ size: data.size ?? '' })}</h1>
			<p class="mono">
				{st.free !== null
					? m.opds_too_big_free({ free: sizeName(st.free) })
					: m.opds_nothing_half()}
			</p>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved -->
			<a class="act" href={resolve('/settings') + '#servers'}>{m.opds_see_kept()}</a>
		{:else if st?.state === 'failed' || st?.state === 'cancelled' || !st}
			<div class="label">{m.opds_dl_label_failed()}</div>
			<h1>
				{st?.state === 'cancelled'
					? m.opds_dl_cancelled()
					: st?.state === 'failed'
						? m.opds_dl_failed({ server: data.server ?? '' })
						: m.opds_dl_not_started()}
			</h1>
			{#if st?.message}<p class="mono">{st.message.toUpperCase().slice(0, 160)}</p>{/if}
			<form method="POST" action="?/again" use:enhance>
				<button class="act" type="submit">{m.opds_dl_again()}</button>
			</form>
		{:else}
			<div class="label">{m.opds_dl_label()}</div>
			<h1>{data.server ? m.opds_dl_from({ server: data.server }) : m.opds_dl_from_any()}</h1>
			<div
				class="progress"
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={pct ?? undefined}
			>
				<span style:width="{pct ?? 0}%"></span>
			</div>
			<div class="nums">
				<span
					>{st.total
						? m.opds_of({ got: sizeName(st.got), total: sizeName(st.total) })
						: sizeName(st.got)}</span
				>
				{#if pct !== null}<span>{pct} %</span>{/if}
			</div>
			<p class="mono">{m.opds_dl_note()}</p>
			<form method="POST" action="?/cancel" use:enhance>
				<button class="act" type="submit">{m.opds_cancel()}</button>
			</form>
		{/if}
	</main>
</div>

<style>
	/* The reader's dark set, as ImageReader pins it: this page is the reader's doorway. */
	.dl {
		--surface-page: var(--graphite-950);
		--surface-inverse: var(--graphite-100);
		--line-1: var(--graphite-700);
		--text-1: var(--graphite-100);
		--text-2: var(--graphite-400);
		--text-inverse: var(--graphite-950);
		--on-accent: var(--graphite-950);
		--hairline: 1px solid var(--graphite-700);
		min-height: 100dvh;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
	}
	.bar {
		display: flex;
		height: var(--header-h);
		border-bottom: var(--hairline);
	}
	.back {
		width: 64px;
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 18px/1.2 var(--font-mono);
		color: var(--text-1);
		text-decoration: none;
	}
	.title {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 0 16px;
		border-left: var(--hairline);
	}
	.t {
		font: 500 16px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.v {
		font: 400 12px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	main {
		flex: 1;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 16px;
		padding: 32px var(--pad);
		max-width: 560px;
	}
	.label {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	h1 {
		margin: 0;
		font: 500 22px/1.25 var(--font-sans);
	}
	.progress {
		height: 4px;
		background: var(--line-1);
	}
	.progress span {
		display: block;
		height: 100%;
		background: var(--text-1);
	}
	.nums {
		display: flex;
		justify-content: space-between;
		font: 500 14px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.mono {
		margin: 0;
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.act {
		height: 48px;
		padding: 0 16px;
		display: inline-flex;
		align-items: center;
		border: 1px solid var(--text-1);
		background: transparent;
		color: var(--text-1);
		font: var(--type-control);
		text-decoration: none;
		cursor: pointer;
		align-self: flex-start;
	}
</style>
