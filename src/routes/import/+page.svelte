<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { backLink } from '$lib/back';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import StartTrail from '$lib/components/start/StartTrail.svelte';
	import Fail from '$lib/components/library-file/Fail.svelte';
	import { refusedWords } from '$lib/components/library-file/refused';
	import { refusalLines, sizeWords } from '$lib/import/backup-preview';
	import type { Refusal } from '$lib/library-file/refusal';
	import { m } from '$lib/paraglide/messages';

	/**
	 * OPEN A FILE, the one pick screen for a library file and a phone app's backup,
	 * told apart by what is inside (doc/LIBRARY-FILE.md, "The way in"). The file goes to the server in pieces
	 * (doc/IMPORT-BACKUP.md, "The upload"); the last piece answers what it is, and one
	 * it reads opens its preview. Nothing is written to the library
	 * here: a file that is neither is refused with what it was taken for.
	 */
	let { data } = $props();

	type Pick =
		| { kind: 'idle' }
		| { kind: 'uploading'; name: string; size: number; sent: number }
		| { kind: 'reading'; name: string; size: number }
		| { kind: 'refused'; a: string; b: string; c: string; how?: true };
	let pick = $state<Pick>({ kind: 'idle' });
	let input = $state<HTMLInputElement>();
	let over = $state(false);
	/**
	 * A computer's picker offers the endings it reads. A phone's greys out a file
	 * whose ending it has no type for, as it has none for `.tsundoku`, so there it
	 * is left to what is inside.
	 */
	let accept = $state<string | undefined>(undefined);
	onMount(() => {
		if (matchMedia('(pointer: fine)').matches) accept = '.tsundoku,.tachibk,.proto.gz,.gz,.zip';
	});
	let token = '';
	let cancelled = false;

	/** Where the file is chosen: the log says FROM THIS DESKTOP or FROM A PHONE. */
	function origin(): 'desktop' | 'tablet' | 'phone' {
		if (matchMedia('(max-width: 599px)').matches) return 'phone';
		if (matchMedia('(min-width: 1024px) and (pointer: fine)').matches) return 'desktop';
		return 'tablet';
	}

	async function send(file: File) {
		cancelled = false;
		token = '';
		let offset = 0;
		pick = { kind: 'uploading', name: file.name, size: file.size, sent: 0 };
		const from = origin();
		for (;;) {
			const piece = file.slice(offset, offset + data.chunk);
			if (offset + piece.size >= file.size)
				pick = { kind: 'reading', name: file.name, size: file.size };
			const q = new URLSearchParams({
				name: file.name,
				size: String(file.size),
				offset: String(offset),
				from,
				token
			});
			let a:
				| { state: 'more'; token: string; written: number }
				| { state: 'read'; id: number }
				| { state: 'refused'; reason: string; refusal?: Refusal | { reason: 'no-room' } };
			try {
				const res = await fetch(`/import/upload?${q}`, {
					method: 'POST',
					headers: { 'content-type': 'application/octet-stream' },
					body: piece
				});
				// 403 is a refusal with its sentence (the TV's); any other failure is not.
				if (!res.ok && res.status !== 403) throw new Error(String(res.status));
				a = await res.json();
			} catch {
				a = {
					state: 'refused',
					reason: `${file.name.toUpperCase()} · THE UPLOAD STOPPED · CHOOSE THE FILE AGAIN`
				};
			}
			if (cancelled) return;
			if (a.state === 'more') {
				token = a.token;
				offset = a.written;
				pick = { kind: 'uploading', name: file.name, size: file.size, sent: offset };
				continue;
			}
			if (a.state === 'read') {
				await goto(resolve('/import/[id]', { id: String(a.id) }));
				return;
			}
			pick = {
				kind: 'refused',
				...(a.refusal
					? refusedWords(
							a.refusal,
							{ name: file.name, bytes: file.size },
							data.edition,
							data.version
						)
					: / NOT A LIBRARY FILE /.test(a.reason)
						? refusedWords(
								{ reason: 'neither' },
								{ name: file.name, bytes: file.size },
								data.edition,
								data.version
							)
						: { ...refusalLines(a.reason), c: '' })
			};
			return;
		}
	}

	async function cancel() {
		cancelled = true;
		if (token) await fetch(`/import/upload?token=${token}`, { method: 'DELETE' });
		token = '';
		pick = { kind: 'idle' };
	}

	function chosen() {
		const f = input?.files?.[0];
		if (f) void send(f);
		if (input) input.value = '';
	}

	function dropped(e: DragEvent) {
		e.preventDefault();
		over = false;
		const f = e.dataTransfer?.files?.[0];
		if (f) void send(f);
	}

	const pct = (p: { sent: number; size: number }) =>
		p.size > 0 ? Math.floor((p.sent / p.size) * 100) : 0;
</script>

<svelte:head><title>{m.open_title()} · tsundoku</title></svelte:head>

<TopBar label={m.open_title()}>
	{#snippet left()}
		<a class="cellx back" href={resolve('/')} use:backLink
			><span>←</span><span class="word" data-back-word>LIBRARY</span></a
		>
	{/snippet}
	{#snippet middle()}
		<div class="bar-title">
			<h1 class="t">{m.open_bar()}</h1>
			<div class="s">TSUNDOKU · MIHON</div>
		</div>
	{/snippet}
</TopBar>
<!-- The way back to GET STARTED, while 03's trip lasts (doc/ONBOARDING.md). -->
<StartTrail start={data.start} />

{#if data.tv}
	<!-- The TV never imports: the server refuses, and says so here. -->
	<section class="pg" aria-label="Not on a TV">
		<div class="drop" role="alert">
			<div class="r ruled">
				<div class="tx">
					<div class="am">{data.tv.split(' · ')[0]}</div>
					<div class="b">{data.tv.split(' · ').slice(1).join(' · ')}</div>
				</div>
			</div>
		</div>
	</section>
{:else}
	<section class="pg" aria-label="Pick a file">
		<div class="k">
			<span class="wide">00 — {m.pick_choose_what()}</span><span class="narrow"
				>00 — {m.pick_choose()}</span
			>
		</div>
		<h2 class="h1">
			<span class="wide">{m.pick_head()}</span><span class="narrow">{m.pick_head_short()}</span>
		</h2>
		<p class="lede">{m.pick_lede()}</p>

		<input
			bind:this={input}
			type="file"
			class="file"
			{accept}
			aria-label="The backup file"
			onchange={chosen}
			tabindex="-1"
		/>

		{#if pick.kind === 'idle'}
			<div
				class="drop"
				class:over
				role="group"
				aria-label={m.pick_drop()}
				ondragover={(e) => {
					e.preventDefault();
					over = true;
				}}
				ondragleave={() => (over = false)}
				ondrop={dropped}
			>
				<div class="big wide">{m.pick_drop()}</div>
				<button type="button" class="btn primary lg" onclick={() => input?.click()}>
					<span class="wide">{m.pick_go()}</span><span class="narrow">{m.pick_go_short()}</span>
				</button>
				<div class="sm wide">{m.pick_takes({ file: '.tsundoku', backup: '.tachibk' })}</div>
			</div>
			<div class="note narrow">
				OPENS THE PHONE'S OWN FILE PICKER · {data.edition === 'local'
					? 'THE FILE STAYS ON THIS PHONE, WHERE THE LIBRARY IS'
					: data.edition === 'web'
						? 'THE FILE STAYS IN THIS BROWSER, WHERE THE LIBRARY IS'
						: 'THE FILE GOES TO YOUR COMPUTER, WHERE THE LIBRARY IS'}
			</div>
		{:else if pick.kind === 'uploading'}
			<div class="drop has" role="status">
				<div class="r">
					<div class="tx">
						<div class="am">{pick.name}</div>
						<div class="b">{sizeWords(pick.size)} · UPLOADING · {pct(pick)}%</div>
					</div>
					<button type="button" class="ac q" onclick={cancel}>CANCEL</button>
				</div>
				<div class="prog"><i style:width="{pct(pick)}%"></i></div>
			</div>
		{:else if pick.kind === 'reading'}
			<div class="drop has" role="status">
				<div class="r">
					<div class="tx">
						<div class="am">READING · {pick.name}</div>
						<div class="b">{sizeWords(pick.size)} · NOTHING IS WRITTEN WHILE IT READS</div>
					</div>
				</div>
				<div class="prog wait"></div>
			</div>
		{:else}
			<div class="refused">
				<Fail a={pick.a} b={pick.b} c={pick.c}>
					{#snippet acts()}
						<button type="button" class="btn" onclick={() => input?.click()}
							>{m.open_another()}</button
						>
						{#if pick.kind === 'refused' && pick.how}<a
								class="btn"
								href={resolve('/help/[topic]', { topic: 'updates' })}>{m.refused_newer_how()}</a
							>{/if}
					{/snippet}
				</Fail>
			</div>
		{/if}

		<div class="lab">
			<span>01 — WHERE EACH ONE IS MADE</span><span class="r wide"
				>[CHECK] AGAINST CURRENT BUILDS</span
			>
		</div>
		<div class="blk">
			<div class="r">
				<div class="tx">
					<div class="a">{m.pick_where_file()}</div>
					<div class="b">{m.pick_where_file_meta()}</div>
				</div>
				<div class="cl wide">{m.pick_where_file_what()}</div>
			</div>
			<div class="r">
				<div class="tx">
					<div class="a">Mihon</div>
					<div class="b">MORE › SETTINGS › DATA AND STORAGE › CREATE BACKUP</div>
				</div>
				<div class="cl wide">MANGA, MANHWA</div>
			</div>
			<div class="r later">
				<div class="tx">
					<div class="a">Aniyomi</div>
					<div class="b">MORE › SETTINGS › DATA AND STORAGE › CREATE BACKUP</div>
				</div>
				<div class="cl">NOT YET</div>
			</div>
			<div class="r later">
				<div class="tx">
					<div class="a">LNReader</div>
					<div class="b">MORE › SETTINGS › BACKUP › CREATE BACKUP</div>
				</div>
				<div class="cl">NOT YET</div>
			</div>
		</div>
		<div class="note narrow">[CHECK] MENU PATHS AGAINST CURRENT BUILDS</div>
		<div class="note">
			ANIYOMI AND LNREADER BACKUPS ARE NOT READ YET: THEIR IMPORTERS ARE STILL BEING BUILT
		</div>

		<div class="two wide" class:alone={data.edition === 'local'}>
			<!-- Inside the app the file is on this device already, and nothing pairs with a browser's library. -->
			{#if data.edition !== 'local'}
				<div>
					<div class="k">THE FILE IS ON THE PHONE?</div>
					{#if data.edition === 'web'}
						<p class="prose">
							Copy the file to this computer, then choose it here. tsundoku opened in the phone's
							browser reads it too, into a library of that browser's own.
						</p>
					{:else}
						<p class="prose">
							Open tsundoku on the phone and choose it there, from Downloads. No cable, no folder.
						</p>
						<a class="go" href="{resolve('/settings')}#s-devices"
							>PAIR A PHONE · SETTINGS › 08 — DEVICES →</a
						>
					{/if}
				</div>
			{/if}
			<div>
				<div class="k">NOTHING IS WRITTEN YET</div>
				<p class="prose">
					The next screen says what the file holds and which sources it needs. Only its own button,
					OPEN or IMPORT, changes the library.
				</p>
			</div>
		</div>
	</section>
{/if}

<style>
	.back {
		border-right: var(--hairline);
	}
	.h1 {
		margin: 10px 0 0;
		font: 500 34px/1.2 var(--font-sans);
	}
	.file {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
		pointer-events: none;
	}
	.drop {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 18px;
		min-height: 240px;
		margin-top: 28px;
		padding: 32px;
		border: 1px dashed var(--line-2);
	}
	.drop.over {
		border-color: var(--accent);
	}
	.drop .big {
		font: 500 22px/1.3 var(--font-sans);
	}
	.drop .sm {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.drop.has {
		border: 1px solid var(--text-1);
		align-items: stretch;
		justify-content: flex-start;
		min-height: 0;
		padding: 0;
		gap: 0;
	}
	.refused {
		margin-top: 28px;
	}
	.later .tx {
		opacity: 0.55;
	}
	/* Two ruled cells: 1px gap on the hairline colour. */
	.two {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1px;
		margin-top: 28px;
		border: var(--hairline);
		background: var(--line-1);
	}
	.two > div {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 20px;
		background: var(--surface-page);
	}
	.two.alone {
		grid-template-columns: minmax(0, 1fr);
	}
	.two .k {
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.two .prose {
		font-size: 15px;
		line-height: 1.55;
	}
	/* PAIR A PHONE is a cell standing alone in its ruled box: four sides and
	   the house's hit height, not accent text. */
	.go {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
	}
	.go:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.narrow {
		display: none;
	}
	@media (max-width: 599px) {
		.wide {
			display: none;
		}
		.narrow {
			display: revert;
		}
		.h1 {
			font-size: 26px;
		}
		.back .word {
			display: none;
		}
		.drop:not(.has) {
			min-height: 0;
			padding: 0;
			border: 0;
			margin-top: 24px;
		}
		.drop:not(.has) .btn {
			width: 100%;
		}
	}
</style>
