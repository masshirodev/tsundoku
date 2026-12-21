<script lang="ts">
	import { onMount } from 'svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { browserName, browserWords } from '$lib/web/keep';
	import { copyIn, share } from '$lib/web/folder';
	import { folder, refreshFolder } from '$lib/web/folder-state.svelte';
	import { copyFits, doneLine, size } from '$lib/web/folder-view';
	import NotReadSheet from './NotReadSheet.svelte';

	/**
	 * The scan of the folder, ended (handoff `web-edition-folder`, Done-Desktop,
	 * Err-NotRead-Desktop, FF-Choice-Desktop), in place of the library's IMPORT
	 * FINISHED in the web edition: `✓ 212 SERIES · 3 FILES NOT READ` with SHOW
	 * THE 3 →. A folder read this visit only (Firefox, Safari) then asks how to
	 * open it next time: READ FROM THE FOLDER, the default, or COPY IT IN,
	 * offered with its size against the browser's share and only when it fits
	 * (the owner's decision 1). The choice is remembered for that folder.
	 */
	let { ondismiss }: { ondismiss: () => void } = $props();

	const CHOSEN_KEY = 'tsundoku.folder.chosen';
	const f = $derived(folder.now);
	let listing = $state(false);
	let brand = $state<string | null>(null);
	const named = $derived(browserWords(brand));
	const browser = $derived(named.caps);
	let quota = $state<{ quota: number; usage: number } | null>(null);
	let chosen = $state<string | null>(null);

	onMount(() => {
		brand = browserName(navigator.userAgent);
		try {
			chosen = localStorage.getItem(CHOSEN_KEY);
		} catch {
			chosen = null;
		}
		void share().then((s) => (quota = s));
		// The scan's own record lands with its end: read it as the band draws.
		void refreshFolder();
	});

	const choosing = $derived(
		!!f && f.present && f.way === 'pick' && f.readable && chosen !== f.name
	);
	const fits = $derived(!!f && copyFits(f.bytes, quota));

	function remember(name: string) {
		chosen = name;
		try {
			localStorage.setItem(CHOSEN_KEY, name);
		} catch {
			// Storage refused: the choice is asked again next scan.
		}
	}

	async function copy() {
		if (!f) return;
		remember(f.name);
		folder.copyThen = { name: f.name, way: 'copy' };
		await copyIn(f.name);
		await refreshFolder();
	}
</script>

{#snippet show()}
	<button type="button" onclick={() => (listing = true)}
		>{m.folder_show_not_read({ n: num(f?.notRead.length ?? 0) })}</button
	>
{/snippet}

{#if f?.present}
	<Band
		title={doneLine(f)}
		detail={m.folder_done_files({ count: f.files, n: num(f.files), name: f.name.toUpperCase() })}
		action={f.notRead.length > 0 ? show : undefined}
		{ondismiss}
	/>
	{#if choosing}
		<section
			class="choice"
			data-folder-choice
			aria-label={m.folder_choice_title({ name: f.name.toUpperCase() })}
		>
			<div class="k">{m.folder_choice_detail({ browser })}</div>
			<div class="k h">{m.folder_choice_title({ name: f.name.toUpperCase() })}</div>
			<div class="ways">
				<div class="way">
					<div class="t">{m.folder_read_from()}</div>
					<p>{m.folder_read_from_p()}</p>
					<div class="k">{m.folder_read_from_meta()}</div>
					<button type="button" class="go" onclick={() => remember(f.name)}
						>{m.folder_read_from()}</button
					>
				</div>
				<div class="way">
					<div class="t">{m.folder_copy_into({ browser })}</div>
					<p>
						{m.folder_copy_into_p({ browser: named.within })}
					</p>
					{#if fits && quota}
						<div class="k">
							{m.folder_copy_meta({
								size: size(f.bytes),
								browser,
								quota: size(quota.quota),
								free: size(quota.quota - quota.usage - f.bytes)
							})}
						</div>
						<button type="button" onclick={copy}>{m.folder_copy_in({ size: size(f.bytes) })}</button
						>
					{:else if quota}
						<div class="k">
							{m.folder_copy_no_fit({ size: size(f.bytes), quota: size(quota.quota) })}
						</div>
					{:else}
						<div class="k">{m.folder_share_unmeasured()}</div>
					{/if}
				</div>
			</div>
			<div class="k">{m.folder_choice_foot()}</div>
		</section>
	{/if}
	<NotReadSheet open={listing} name={f.name} list={f.notRead} onclose={() => (listing = false)} />
{/if}

<style>
	.choice {
		padding: 12px var(--pad);
		border-bottom: var(--hairline);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.ways {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
		gap: 12px;
	}
	.way {
		border: var(--hairline);
		padding: 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.way p {
		margin: 0;
	}
	.t {
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: var(--tracking-label);
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	.k.h {
		color: var(--text-1);
	}
	button {
		align-self: flex-start;
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		font-family: var(--font-mono);
		text-transform: uppercase;
	}
	button.go {
		background: var(--accent);
		color: var(--on-accent);
		border: 0;
	}
</style>
