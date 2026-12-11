<script lang="ts">
	import { leave } from '$lib/motion';
	import { lockPage } from '$lib/scroll-lock';
	import { focusScope } from '$lib/focus';
	import {
		clock,
		downloadLine,
		noteLines,
		offerMeta,
		percent,
		type UpdateView
	} from '$lib/updates';
	import { updateRun } from '$lib/update-run.svelte';
	import { appUpdater } from '$lib/app/update.svelte';
	import { m } from '$lib/paraglide/messages';

	/**
	 * A new version, told on entry (doc/UPDATES.md, "Told on entry"): on a
	 * friend's computer, over the library, once a day at most per version.
	 * UPDATE runs here, in the modal: downloading (HIDE puts it away, the
	 * library's band keeps count), installing, the tab waiting while tsundoku
	 * is away, and a failure that changed nothing. On Linux and the zip it's
	 * DOWNLOAD and three steps.
	 *
	 * `app` is the same modal for tsundoku's Android app (doc/UPDATES.md,
	 * "The Android apps"), whose bridge runs the update instead of the server.
	 */
	let {
		offer,
		onlater,
		app = false
	}: { offer: UpdateView; onlater: () => void; app?: boolean } = $props();

	const v = $derived(offer.available!);
	const run = $derived(updateRun.running ? (updateRun.view?.install ?? null) : null);
	const phase = $derived(
		app
			? appUpdater.phase
			: updateRun.failed
				? 'failed'
				: !updateRun.running
					? 'offer'
					: updateRun.awaySince !== null
						? 'away'
						: run?.phase === 'installing'
							? 'installing'
							: 'downloading'
	);
	const shown = $derived(app ? appUpdater.install : run);
	const downloading = $derived(
		shown?.phase === 'downloading' ? shown : { bytes: 0, total: v.size ?? 0 }
	);
	const why = $derived(
		(app ? (appUpdater.state?.error ?? '') : (updateRun.failed ?? '')).toUpperCase()
	);
	const update = () => (app ? appUpdater.start() : void updateRun.start(v.version));
	function hide() {
		if (app) appUpdater.hidden = true;
		else updateRun.hidden = true;
	}

	let now = $state(Date.now());
	$effect(() => {
		if (phase !== 'away') return;
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});

	/** Escape and the scrim: LATER on an offer or a failure, HIDE while downloading. */
	function dismiss() {
		if (phase === 'offer') onlater();
		else if (phase === 'failed') {
			if (app) appUpdater.reset();
			else updateRun.reset();
			onlater();
		} else if (phase === 'downloading') hide();
	}
	function keydown(e: KeyboardEvent) {
		if (e.key === 'Escape') dismiss();
	}

	// Drawn only while open: the page under its scrim holds still for as long
	// as it is, as under a Sheet (src/lib/scroll-lock.ts).
	$effect(() => lockPage());
</script>

<svelte:window onkeydown={keydown} />

<button
	type="button"
	class="scrim appear"
	aria-label={m.update_later_label()}
	onclick={dismiss}
	out:leave
></button>
<div
	class="modal pop"
	out:leave={'pop'}
	use:focusScope
	role="dialog"
	aria-modal="true"
	aria-label={phase === 'offer'
		? m.update_dialog_offer()
		: phase === 'failed'
			? m.update_dialog_failed()
			: m.update_dialog_updating()}
>
	{#if phase === 'offer'}
		<div class="m-head">
			<span class="k">{m.update_head_new()}</span><span class="k"
				>{m.update_head_running({ version: offer.current })}</span
			>
		</div>
		<div class="m-body">
			<h2 class="m-ver">tsundoku <span class="m">{v.version}</span></h2>
			<div class="m-meta">{offerMeta(offer)}</div>
			{#if noteLines(v.notes).length}
				{#if offer.how === 'install'}<div class="k notes-k">{m.update_whats_new()}</div>{/if}
				<div class="notes">
					{#each noteLines(v.notes) as line, i (i)}<div>{line}</div>{/each}
				</div>
			{/if}
			{#if offer.how === 'install'}
				<p class="m-say">{app ? m.update_app_say() : m.update_say_install()}</p>
			{:else}
				<div class="steps-n">
					<div><span>1</span><span>{m.update_step_1()}</span></div>
					<div><span>2</span><span>{m.update_step_2()}</span></div>
					<div><span>3</span><span>{m.update_step_3()}</span></div>
				</div>
			{/if}
		</div>
		<div class="m-foot">
			<button type="button" onclick={onlater}>{m.update_later()}</button>
			{#if offer.how === 'install'}
				<button type="button" class="up" data-focus-start onclick={update}
					>{m.update_update()}</button
				>
			{:else if offer.download}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the release host, not a route -->
				<a class="up" href={offer.download}>{m.update_download()}</a>
			{/if}
		</div>
		<div class="m-note">
			{m.update_note_lead()}
			{m.name_settings()} › {m.name_devices_section()} › {m.name_updates_section()}
		</div>
	{:else if phase === 'failed'}
		<div class="m-head">
			<span class="k">{m.update_head_failed()}</span><span class="k">{v.version}</span>
		</div>
		<div class="m-body">
			<h2 class="m-ver">{m.update_failed_title()}</h2>
			<div class="m-meta why">{why}</div>
			<p class="m-say">{m.update_failed_say({ version: offer.current })}</p>
		</div>
		<div class="m-foot">
			<button type="button" onclick={dismiss}>{m.update_later()}</button>
			<button type="button" class="up" onclick={update}>{m.update_try_again()}</button>
		</div>
	{:else}
		<div class="m-head">
			<span class="k">{m.update_head_updating()}</span><span class="k"
				>{offer.current} → {v.version}</span
			>
		</div>
		<div class="m-body">
			{#if phase === 'downloading'}
				<h2 class="m-ver">{m.update_downloading()}</h2>
				<div class="prog"><i style:width="{percent(downloading) * 100}%"></i></div>
				<div class="m-meta">{downloadLine(downloading)}</div>
				<p class="m-say">{m.update_downloading_say()}</p>
			{:else if phase === 'installing'}
				<h2 class="m-ver">{m.update_installing()}</h2>
				<div class="prog"><i style:width="100%"></i></div>
				<div class="m-meta">
					{app ? m.update_app_installing_meta() : m.update_installing_meta()}
				</div>
				<p class="m-say">{app ? m.update_app_installing_say() : m.update_installing_say()}</p>
			{:else}
				<h2 class="m-ver">{m.update_opening()}</h2>
				<div class="prog wait"></div>
				<div class="m-meta">
					{m.update_waiting({
						version: v.version,
						time: clock(now - (updateRun.awaySince ?? now))
					})}
				</div>
				<p class="m-say">{m.update_opening_say()}</p>
			{/if}
		</div>
		{#if phase === 'downloading'}
			<div class="m-foot one">
				<button type="button" onclick={hide}>{m.update_hide()}</button>
			</div>
		{/if}
	{/if}
</div>

<style>
	/* The design's modal, transcribed;
	   colours are tokens. Centred, as a modal isn't anchored to anything. */
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		border: 0;
		padding: 0;
		background: var(--scrim);
		cursor: default;
	}
	.modal {
		position: fixed;
		z-index: 31;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		width: min(600px, calc(100vw - 32px));
		max-height: calc(100dvh - 32px);
		overflow-y: auto;
		/* Its own scroll ends at its edge rather than passing to the page. */
		overscroll-behavior: contain;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		/* A panel anchored to no edge of the screen: framed on all four sides. */
		border: var(--hairline);
		border-top: var(--rule-strong);
		color: var(--text-1);
	}
	.k {
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.m-head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		height: 52px;
		flex-shrink: 0;
		padding: 0 24px;
		border-bottom: var(--hairline);
	}
	.m-body {
		display: flex;
		flex-direction: column;
		gap: 18px;
		padding: 24px 24px 22px;
	}
	.m-ver {
		margin: 0;
		font: 500 26px/1.2 var(--font-sans);
	}
	.m-ver .m {
		font: 500 26px/1.2 var(--font-mono);
		letter-spacing: 0.01em;
	}
	.m-meta {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.m-meta.why {
		color: var(--text-1);
	}
	.notes-k {
		margin-top: 6px;
	}
	.notes {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.notes > div {
		padding: 11px 0;
		border-bottom: var(--hairline);
		font: 400 16px/1.45 var(--font-sans);
		color: var(--text-prose);
	}
	.m-say {
		margin: 0;
		font: 400 14px/1.5 var(--font-sans);
		color: var(--text-2);
		text-wrap: pretty;
	}
	.steps-n {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.steps-n > div {
		display: flex;
		gap: 16px;
		padding: 12px 0;
		border-bottom: var(--hairline);
		font: 400 15px/1.45 var(--font-sans);
		color: var(--text-prose);
	}
	.steps-n > div span:first-child {
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		padding-top: 2px;
	}
	.m-foot {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		border-top: var(--hairline);
	}
	.m-foot.one {
		grid-template-columns: minmax(0, 1fr);
	}
	.m-foot > * {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 60px;
		border: 0;
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		cursor: pointer;
	}
	.m-foot > * + * {
		border-left: var(--hairline);
	}
	.m-foot .up {
		background: var(--accent);
		color: var(--on-accent);
	}
	.m-note {
		padding: 12px 24px 14px;
		border-top: var(--hairline);
		font: 400 12px/1.45 var(--font-mono);
		color: var(--text-2);
	}
	.prog {
		height: 4px;
		background: var(--line-2);
	}
	.prog i {
		display: block;
		height: 4px;
		background: var(--accent);
	}
	.prog.wait {
		background: repeating-linear-gradient(90deg, var(--line-2) 0 10px, transparent 10px 16px);
	}
</style>
