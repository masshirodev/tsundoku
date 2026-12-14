<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import { follow } from '$lib/components/library-file/follow';
	import Fail from '$lib/components/library-file/Fail.svelte';
	import OpenLocked from '$lib/components/library-file/OpenLocked.svelte';
	import OpenPreview from '$lib/components/library-file/OpenPreview.svelte';
	import OpenProgress from '$lib/components/library-file/OpenProgress.svelte';
	import OpenResult from '$lib/components/library-file/OpenResult.svelte';
	import { refusedWords } from '$lib/components/library-file/refused';
	import { line, savedWhere, size } from '$lib/components/library-file/words';
	import { m } from '$lib/paraglide/messages';
	import type { StartView } from '$lib/library/start';
	import type { PageData } from './$types';

	/**
	 * A library file's own page (doc/LIBRARY-FILE.md): locked, its preview, the
	 * open as it runs, its result, and what stopped it. One page whose state is
	 * the row's, so ← leaves it whole.
	 */
	let {
		data,
		form,
		start
	}: {
		data: Extract<PageData, { view: `file-${string}` }>;
		form: Record<string, unknown> | null;
		start: StartView | null;
	} = $props();

	const card = $derived(
		data.view === 'file-preview'
			? data.preview.file
			: data.view === 'file-progress'
				? data.progress.file
				: data.view === 'file-result'
					? data.result.entry.file
					: { ...data.file, from: null }
	);
	const choosing = $derived(
		data.view === 'file-preview' || data.view === 'file-locked' || data.view === 'file-refused'
	);
	const title = $derived(
		data.view !== 'file-result'
			? { long: m.open_file_bar(), short: m.open_file_bar_short() }
			: data.result.entry.undone
				? { long: m.open_undone_bar(), short: m.open_undone_bar() }
				: data.result.entry.state === 'done'
					? { long: m.open_opened_bar(), short: m.open_opened_bar_short() }
					: { long: m.open_file_bar(), short: m.open_file_bar_short() }
	);

	$effect(() => {
		if (data.view !== 'file-progress') return;
		// Not once a back step has begun: a tick would cancel it (refresh.ts).
		return follow(refreshUnlessLeaving, 1000);
	});

	// A state takes the place of what had the focus, so its title takes it: never
	// its first button, which a held Enter would press.
	const state = $derived(
		data.view === 'file-result'
			? `result ${data.result.entry.state} ${data.result.entry.undone ? 'undone' : ''}`
			: data.view
	);
	let drawn = untrack(() => state);
	$effect(() => {
		if (state === drawn) return;
		drawn = state;
		void tick().then(() => {
			const to = document.querySelector<HTMLElement>('[data-state-title]');
			if (!to) return;
			to.focus({ preventScroll: true });
			scrollTo({ top: 0 });
		});
	});
	const said = $derived(
		data.view === 'file-progress'
			? m.open_opening()
			: data.view === 'file-result'
				? data.result.entry.undone
					? m.open_undone()
					: data.result.entry.state === 'done'
						? m.open_opened()
						: m.stopped_head()
				: ''
	);
</script>

<svelte:head><title>{m.open_title()} · tsundoku</title></svelte:head>

<TopBar label={m.open_title()}>
	{#snippet left()}
		{#if choosing}
			<a class="cellx back" href={resolve('/import')} use:backLink
				><span>←</span><span class="word">{m.name_back()}</span></a
			>
		{:else}
			<a class="cellx back" href={resolve('/')} use:backLink
				><span>←</span><span class="word" data-back-word>{m.name_library()}</span></a
			>
		{/if}
	{/snippet}
	{#snippet middle()}
		<div class="bar-title">
			<h1 class="t">
				<span class="long">{title.long}</span><span class="short">{title.short}</span>
			</h1>
			<div class="s">{line(card.name, size(card.bytes), savedWhere(card.from))}</div>
		</div>
	{/snippet}
	{#snippet right()}
		{#if choosing}
			<a class="cellx" href={resolve('/import')}
				><span class="long">{m.open_another()}</span><span class="short"
					>{m.open_another_short()}</span
				></a
			>
		{:else}
			<a class="cellx" href={resolve('/import/log')}
				><span class="long">{m.start_done_link_import()}</span><span class="short"
					>{m.open_band_log()}</span
				></a
			>
		{/if}
	{/snippet}
</TopBar>
<!-- The way back to GET STARTED, while 03's trip lasts (doc/ONBOARDING.md). -->
<StartTrail {start} />
<div class="said" role="status">{said}</div>

{#if data.view === 'file-preview'}
	<OpenPreview preview={data.preview} on={data.on} running={data.running} {form} />
{:else if data.view === 'file-locked'}
	<OpenLocked file={data.file} {form} />
{:else if data.view === 'file-progress'}
	<OpenProgress progress={data.progress} on={data.on} running={data.running} />
{:else if data.view === 'file-result'}
	<OpenResult result={data.result} undo={data.undo} on={data.on} />
{:else}
	{@const r = refusedWords(data.refusal ?? { reason: 'gone' }, data.file, data.on, data.version)}
	<section class="pg" aria-label={r.a}>
		<Fail a={r.a} b={r.b} c={r.c}>
			{#snippet acts()}
				<a class="btn" href={resolve('/import')}>{m.open_another()}</a>
				{#if r.how}<a class="btn" href={resolve('/help/[topic]', { topic: 'updates' })}
						>{m.refused_newer_how()}</a
					>{/if}
			{/snippet}
		</Fail>
	</section>
{/if}

<style>
	.back {
		border-right: var(--hairline);
	}
	.said {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.short {
		display: none;
	}
	@media (max-width: 599px) {
		.long,
		.back .word {
			display: none;
		}
		.short {
			display: inline;
		}
	}
</style>
