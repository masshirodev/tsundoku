<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { focusScope } from '$lib/focus';
	import { desktop } from '$lib/device.svelte';
	import { clock, copyName, sizeWord, type Highlight } from '$lib/library/highlights';
	import type { ExportFacts, ExportFailure } from '$lib/server/highlights/export';
	import { saveBlob } from '$lib/web/download';

	/**
	 * SAVE CLIP (Out.dc.html X2): two shapes of a kept clip. MKV is the clip as
	 * kept, every track; MP4 is made on the workstation when asked, with the
	 * chosen subtitle track burned into the picture, and not kept there. On a
	 * phone the MP4 goes to the share sheet where the browser has one; anywhere
	 * else it is saved as every file is (`saveBlob`): a download in a browser, and
	 * Android's "save to" sheet through the phone app's door on a paired
	 * computer's page (doc/HIGHLIGHTS.md, "The MP4").
	 */
	let { h, onclose }: { h: Highlight; onclose: () => void } = $props();

	const WHY: Record<ExportFailure | 'away' | 'gone404', string> = {
		busy: 'ANOTHER MP4 IS BEING MADE · TRY AGAIN IN A MOMENT',
		font: 'NO FONT ON THE WORKSTATION TO DRAW THE SUBTITLES',
		encoder: 'THIS WORKSTATION CAN’T MAKE H.264',
		track: 'THAT TRACK ISN’T IN THE CLIP',
		file: 'THE CLIP COULDN’T BE READ',
		disk: 'NO ROOM ON THE DISK',
		slow: 'IT TOOK TOO LONG',
		gone: 'IT WAS STOPPED',
		away: 'THE WORKSTATION ISN’T ANSWERING',
		gone404: 'THE CLIP IS GONE'
	};

	// svelte-ignore state_referenced_locally
	const api = resolve('/api/highlights/[id]/mp4', { id: String(h.id) });
	// svelte-ignore state_referenced_locally
	const mkvHref = `${resolve('/api/highlights/[id]/[file]', { id: String(h.id), file: 'copy' })}?save=1`;
	const length = $derived(h.clipIn !== null && h.clipOut !== null ? h.clipOut - h.clipIn : null);
	const head = $derived(
		['SAVE CLIP', h.entryLabel.toUpperCase(), length !== null ? clock(length) : '']
			.filter(Boolean)
			.join(' · ')
	);

	let facts = $state<ExportFacts | null>(null);
	let factsWhy = $state<string | null>(null);
	let shape = $state<'mkv' | 'mp4'>('mkv');
	let burn = $state<number | null>(null);
	let step = $state<'choosing' | 'making' | 'made' | 'failed'>('choosing');
	let percent = $state<number | null>(null);
	let why = $state<string | null>(null);
	/** A made MP4 the share sheet refused (no fresh tap): SHARE asks again. */
	let toShare = $state<File | null>(null);
	let asking: AbortController | null = null;
	let ticking: ReturnType<typeof setTimeout> | undefined;
	let alive = true;

	const mp4Name = $derived(copyName(h, 'mp4'));
	const mkvName = $derived(copyName(h, 'mkv'));

	async function readFacts() {
		try {
			const r = await fetch(api);
			if (r.status === 404) return void (factsWhy = WHY.gone404);
			if (!r.ok) return void (factsWhy = WHY.file);
			facts = (await r.json()) as ExportFacts;
			burn = facts.defaultTrack;
			shape = facts.h264 ? 'mp4' : 'mkv';
		} catch {
			factsWhy = WHY.away;
		}
	}
	onMount(() => void readFacts());

	/** MAKING THE MP4's percent, read off the workstation while the bytes are on their way. */
	function tick() {
		clearTimeout(ticking);
		ticking = setTimeout(async () => {
			if (!alive || step !== 'making') return;
			try {
				const r = await fetch(api);
				if (r.ok) {
					const f = (await r.json()) as ExportFacts;
					if (step === 'making' && f.making !== null) percent = f.making;
				}
			} catch {
				// The next tick; the export's own answer says whether it failed.
			}
			tick();
		}, 1000);
	}

	async function make() {
		asking?.abort();
		const ask = new AbortController();
		asking = ask;
		step = 'making';
		percent = null;
		why = null;
		toShare = null;
		tick();
		try {
			const r = await fetch(`${api}?burn=${burn === null ? 'none' : burn}`, {
				signal: ask.signal
			});
			if (!r.ok) {
				const body = (await r.json().catch(() => null)) as { why?: ExportFailure } | null;
				why = r.status === 404 ? WHY.gone404 : WHY[body?.why ?? 'file'];
				step = 'failed';
				return;
			}
			const file = new File([await r.blob()], mp4Name, { type: 'video/mp4' });
			if (asking !== ask) return;
			step = 'made';
			await hand(file);
		} catch {
			if (asking !== ask || !alive) return;
			why = WHY.away;
			step = 'failed';
		} finally {
			clearTimeout(ticking);
		}
	}

	/**
	 * To the share sheet off the desktop, where it takes a file (a phone, a
	 * tablet), else saved through `saveBlob`: a download in a browser, the
	 * app's door inside the phone app, whose WebView saves no download.
	 * Desktop Chrome, Edge and Safari say they can share a video file too, and
	 * there SAVE must still save it.
	 */
	async function hand(file: File) {
		if (!desktop.current && navigator.canShare?.({ files: [file] })) {
			try {
				await navigator.share({ files: [file], title: file.name });
				toShare = null;
			} catch (e) {
				// A share sheet wants a fresh tap, and the wait spent the first one;
				// dismissing it is no failure either. SHARE asks again.
				if ((e as DOMException)?.name !== 'AbortError') toShare = file;
			}
			return;
		}
		saveBlob(file, file.name);
	}

	function close() {
		// The asker going away is what stops the workstation's ffmpeg.
		asking?.abort();
		asking = null;
		onclose();
	}
	onDestroy(() => {
		alive = false;
		clearTimeout(ticking);
		asking?.abort();
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			close();
		}
	}}
/>

<div class="scrim" role="presentation" onclick={close}></div>
<div class="save rise" role="dialog" aria-label="Save clip" aria-modal="true" use:focusScope>
	<div class="sh">
		<span class="lbl">{head}</span>
		<button type="button" class="cell x" aria-label="Close" data-focus-mark="in" onclick={close}
			>✕</button
		>
	</div>
	{#if factsWhy}
		<p class="said">{factsWhy}</p>
	{:else if !facts}
		<p class="said">READING THE CLIP…</p>
	{:else}
		<div class="box" role="radiogroup" aria-label="Shape">
			<button
				type="button"
				class="opt"
				role="radio"
				aria-checked={shape === 'mkv'}
				data-focus-mark="in"
				data-focus-start=""
				disabled={step === 'making'}
				onclick={() => (shape = 'mkv')}
			>
				<span class="rd" class:on={shape === 'mkv'}></span>
				<span class="txt">
					<span class="lbl i">MKV · SUBTITLES AS TRACKS</span>
					<span class="prose"
						>The clip as kept. Every track; a player turns them on and off. {sizeWord(
							facts.mkvBytes
						)}.</span
					>
				</span>
			</button>
			<button
				type="button"
				class="opt"
				role="radio"
				aria-checked={shape === 'mp4'}
				data-focus-mark="in"
				disabled={!facts.h264 || step === 'making'}
				onclick={() => (shape = 'mp4')}
			>
				<span class="rd" class:on={shape === 'mp4'}></span>
				<span class="txt">
					<span class="lbl i">MP4 · SUBTITLES BURNED IN</span>
					{#if facts.h264}
						<span class="prose"
							>For sending to someone: plays anywhere, a phone's chat included. About {sizeWord(
								facts.mkvBytes
							)}.</span
						>
					{:else}
						<span class="prose"
							>Not on this workstation: its ffmpeg has no H.264 encoder, and an MP4 that is not
							H.264 does not play anywhere.</span
						>
					{/if}
				</span>
			</button>
			{#if shape === 'mp4'}
				<div class="opt burn">
					<span class="lbl bl">BURN IN</span>
					<div class="chips" role="radiogroup" aria-label="Burn in">
						{#each facts.tracks as t (t.index)}
							<button
								type="button"
								class="chip"
								class:on={burn === t.index}
								role="radio"
								aria-checked={burn === t.index}
								aria-label={t.picture ? `${t.lang}: IN PICTURES, CAN'T BURN` : t.lang}
								title={t.picture ? 'A track of pictures: it stays in the MKV' : t.title || t.lang}
								data-focus-mark="in"
								disabled={t.picture || step === 'making'}
								onclick={() => (burn = t.index)}>{t.lang}{t.picture ? ' · PICTURES' : ''}</button
							>
						{/each}
						<button
							type="button"
							class="chip"
							class:on={burn === null}
							role="radio"
							aria-checked={burn === null}
							data-focus-mark="in"
							disabled={step === 'making'}
							onclick={() => (burn = null)}>NONE</button
						>
					</div>
				</div>
			{/if}
		</div>
		<div class="go">
			{#if shape === 'mkv'}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- built from resolve() -->
				<a class="btn ink" href={mkvHref} download data-focus-mark="in"
					>SAVE {mkvName.toUpperCase()}</a
				>
			{:else if step === 'making'}
				<p class="said" role="status">MAKING THE MP4{percent !== null ? ` · ${percent}%` : ''}</p>
			{:else if toShare}
				<button
					type="button"
					class="btn ink"
					data-focus-mark="in"
					onclick={() => toShare && void hand(toShare)}>SHARE {mp4Name.toUpperCase()}</button
				>
			{:else}
				{#if step === 'failed'}
					<p class="said" role="status">THE MP4 WASN'T MADE · {why}</p>
				{:else if step === 'made'}
					<p class="said" role="status">SAVED · {mp4Name.toUpperCase()}</p>
				{/if}
				<button type="button" class="btn ink" data-focus-mark="in" onclick={() => void make()}
					>{step === 'failed' ? 'TRY AGAIN' : `SAVE ${mp4Name.toUpperCase()}`}</button
				>
			{/if}
		</div>
		{#if shape === 'mp4'}
			<!-- The line is cut in the library's look of the day (doc/HIGHLIGHTS.md, "The MP4"). -->
			{#if burn !== null}<div class="meta">BURNED IN AT {facts.look}</div>{/if}
			<div class="meta">MP4 IS MADE ON THE WORKSTATION · UP TO A FEW MINUTES</div>
		{/if}
	{/if}
</div>

<style>
	/* X2's sheet, its literals as designed; colours are tokens. */
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		background: var(--scrim);
	}
	/* On a failed save's stack, as every sheet is (doc/WAITING.md, "The stack
	   covers nothing"); the scrim stays the whole screen, under the stack. */
	.save {
		position: fixed;
		z-index: 31;
		left: 0;
		right: 0;
		bottom: var(--save-band-h, 0px);
		margin: 0 auto;
		max-width: 560px;
		max-height: calc(90dvh - var(--save-band-h, 0px));
		overflow-y: auto;
		overscroll-behavior: contain;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
		border-top: var(--rule-strong);
	}
	/* Past its 560px the sheet floats over the scrim, centred, touching
	   neither side of the screen: its sides are drawn. Its foot is the
	   screen's bottom edge, or a failed save's stack while one is up. */
	@media (min-width: 561px) {
		.save {
			border-left: var(--hairline);
			border-right: var(--hairline);
		}
	}
	.sh {
		display: flex;
		align-items: stretch;
		height: 56px;
		flex-shrink: 0;
		border-bottom: var(--hairline);
	}
	.sh .lbl {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 16px;
	}
	.lbl {
		font: 500 12px/14.4px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.lbl.i {
		color: var(--text-1);
	}
	.x {
		min-width: 56px;
		border: 0;
		border-left: var(--hairline);
		background: transparent;
		color: var(--text-1);
		font: 500 16px var(--font-mono);
		cursor: pointer;
	}
	.box {
		margin: 16px 16px 0;
		border: var(--hairline);
	}
	.opt {
		display: flex;
		gap: 14px;
		width: 100%;
		padding: 14px 16px;
		border: 0;
		border-bottom: var(--hairline);
		background: transparent;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}
	.opt:last-child {
		border-bottom: 0;
	}
	.opt:disabled {
		cursor: default;
	}
	.opt:disabled .txt {
		opacity: 0.55;
	}
	.burn {
		cursor: default;
	}
	.rd {
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		margin-top: 1px;
		border: 1px solid var(--text-1);
		border-radius: 50%;
		box-sizing: border-box;
	}
	.rd.on {
		background: radial-gradient(circle, var(--text-1) 0 3px, transparent 3.5px);
	}
	.txt {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.prose {
		font: 400 14px/1.45 var(--font-sans);
		color: var(--text-prose);
	}
	.bl {
		width: 96px;
		flex-shrink: 0;
		padding-top: 12px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		min-height: 40px;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		background: transparent;
		color: var(--text-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		cursor: pointer;
	}
	.chip.on {
		background: var(--surface-inverse);
		color: var(--text-inverse);
		border-color: var(--surface-inverse);
	}
	.chip:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.go {
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		min-height: 52px;
		padding: 0 16px;
		box-sizing: border-box;
		border: 0;
		background: var(--surface-inverse);
		color: var(--text-inverse);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		text-decoration: none;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.said {
		margin: 0;
		padding: 0 16px;
		font: 500 12px/1.5 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-1);
	}
	.go .said {
		padding: 0;
	}
	.sh + .said {
		padding: 20px 16px;
	}
	.meta {
		padding: 0 16px 16px;
		font: 400 12px/15.6px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
</style>
