<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { m } from '$lib/paraglide/messages';
	import { browserName } from '$lib/web/keep';
	import {
		copyIn,
		notOpenedLine,
		openKeptFolder,
		openPickedFolder,
		scanFolder,
		share,
		wayHere,
		type Opened,
		type WayHere
	} from '$lib/web/folder';
	import { folder, refreshFolder } from '$lib/web/folder-state.svelte';
	import { size } from '$lib/web/folder-view';

	/**
	 * GET STARTED's 01 in the web edition (doc/ONBOARDING.md, "The web
	 * edition"; handoff `web-edition-folder`, Start-Desktop, Main, Start-Phone):
	 * what a folder can hold, that nothing is uploaded, and the one press that
	 * opens it. Which press is the browser's (`wayHere`): Chrome and Edge keep
	 * the folder, Firefox and Safari read it this visit, a phone or tablet
	 * picks files and copies them in. `add` is SETTINGS' ADD: more files into
	 * the same copy.
	 *
	 * `onsaid` hears every line a press draws, and '' when a press starts:
	 * SETTINGS' compact press goes with its row once a folder the library took
	 * is read again, so SETTINGS draws the line under its folder rows.
	 */
	let {
		add = false,
		compact = false,
		onsaid
	}: { add?: boolean; compact?: boolean; onsaid?: (line: string) => void } = $props();

	let way = $state<WayHere>('kept');
	// The browser's name in capitals (CHROME), or none when it is not one we name.
	let browser = $state<string | null>('CHROME');
	let host = $state('');
	let quota = $state<{ quota: number; usage: number } | null>(null);
	let busy = $state(false);
	let failed = $state('');
	let input = $state<HTMLInputElement | null>(null);
	let files = $state<HTMLInputElement | null>(null);

	onMount(() => {
		way = wayHere(window as unknown as Parameters<typeof wayHere>[0]);
		browser = browserName(navigator.userAgent);
		host = location.host.toUpperCase();
		void share().then((s) => (quota = s));
	});

	// In a sentence, a brand is cased as one (Chrome); a browser we cannot name
	// is the language's own words, where Portuguese already puts the article.
	const brand = $derived(browser && browser.charAt(0) + browser.slice(1).toLowerCase());
	const named = $derived(brand ?? m.folder_browser_unknown());
	const namedFirst = $derived(brand ?? m.folder_browser_unknown_first());

	function say(line: string) {
		failed = line;
		onsaid?.(line);
	}

	/**
	 * The folder is read: the scan starts and the library shows it under way.
	 * A scan refused, or lost with the tab, says the library's words or the
	 * not-done line (`scanFolder`); one that started says nothing.
	 */
	async function scan() {
		const r = await scanFolder();
		if (!r.started && r.message) say(r.message);
		await refreshFolder();
		await invalidateAll();
	}

	/**
	 * Read, then scanned; or why not, and no scan. A choice nobody confirmed
	 * may have landed, so the library is asked again, which shows one that did.
	 */
	async function opened(r: Opened) {
		if (r.opened) return scan();
		say(notOpenedLine(r));
		if (r.said) await refreshFolder();
	}

	async function open() {
		say('');
		if (way === 'pick') return input?.click();
		if (way === 'files') return files?.click();
		busy = true;
		try {
			await opened(await openKeptFolder());
		} finally {
			busy = false;
		}
	}

	async function picked(e: Event) {
		const el = e.currentTarget as HTMLInputElement;
		const list = [...(el.files ?? [])];
		el.value = '';
		if (list.length === 0) return;
		busy = true;
		try {
			await opened(await openPickedFolder(list));
		} finally {
			busy = false;
		}
	}

	/** A phone's or tablet's files: copied in, then read (FolderLayer finishes the copy). */
	async function chosen(e: Event) {
		const el = e.currentTarget as HTMLInputElement;
		const list = [...(el.files ?? [])];
		el.value = '';
		if (list.length === 0) return;
		const name = folder.now?.present && folder.now.way === 'files' ? folder.now.name : 'Files';
		folder.copyThen = { name, way: 'files' };
		const r = await copyIn(name, { files: list, add });
		if (!r.ok) failed = m.folder_failed({ why: (r.error ?? '').toUpperCase() });
		await refreshFolder();
	}

	const shareLine = $derived(
		!quota
			? m.folder_share_unknown()
			: quota.usage > 0
				? m.folder_share_used({ used: size(quota.usage), quota: size(quota.quota) })
				: m.folder_share_none({ quota: size(quota.quota) })
	);
</script>

<input
	bind:this={input}
	class="hidden"
	type="file"
	webkitdirectory
	multiple
	tabindex="-1"
	aria-hidden="true"
	data-open-folder-input
	onchange={picked}
/>
<input
	bind:this={files}
	class="hidden"
	type="file"
	multiple
	accept=".cbz,.zip,.cbr,.rar,.cb7,.7z,.cbt,.epub,.pdf"
	tabindex="-1"
	aria-hidden="true"
	data-open-files
	onchange={chosen}
/>

{#if add}
	<button type="button" class="link" onclick={open} disabled={busy}>{m.folder_add()}</button>
{:else if compact}
	<!-- SETTINGS' FOLDER row with no folder: the same press, alone. -->
	<button type="button" class="link" onclick={open} disabled={busy} data-open-folder={way}
		>{busy ? m.folder_reading() : way === 'files' ? m.folder_open_files() : m.folder_open()}</button
	>
	{#if failed}<span class="k failed" role="status">{failed}</span>{/if}
{:else}
	<div class="open" data-open-folder={way}>
		<p>
			{way === 'files'
				? m.folder_open_p_files()
				: way === 'pick'
					? m.folder_open_p_pick({ browser: named })
					: m.folder_open_p_kept({ browser: namedFirst })}
		</p>
		<div class="k">{way === 'files' ? m.folder_holds_files() : m.folder_holds()}</div>
		<ul class="holds">
			{#if way === 'files'}
				<li><span>{m.folder_holds_cbz()}</span><span class="k">{m.folder_holds_read()}</span></li>
				<li>
					<span>{m.folder_holds_epub_files()}</span><span class="k">{m.folder_holds_read()}</span>
				</li>
			{:else}
				<li><span>{m.folder_holds_plain()}</span><span class="k">{m.folder_holds_read()}</span></li>
				<li><span>{m.folder_holds_mihon()}</span><span class="k">{m.folder_holds_read()}</span></li>
				<li>
					<span>{m.folder_holds_hentoid()}</span><span class="k">{m.folder_holds_read()}</span>
				</li>
				<li><span>{m.folder_holds_epub()}</span><span class="k">{m.folder_holds_read()}</span></li>
			{/if}
		</ul>
		<button type="button" class="go" onclick={open} disabled={busy}
			>{busy
				? m.folder_reading()
				: way === 'files'
					? m.folder_open_files()
					: m.folder_open()}</button
		>
		<div class="k">
			{way === 'files'
				? shareLine
				: way === 'kept'
					? m.folder_open_note_kept({ browser: browser ?? named, host })
					: m.folder_open_note_pick()}
		</div>
		{#if way === 'files'}<div class="k">{m.folder_whole_folder({ host })}</div>{/if}
		{#if failed}<div class="k failed" role="status">{failed}</div>{/if}
	</div>
{/if}

<style>
	.hidden {
		display: none;
	}
	.open {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 0;
	}
	.open p {
		margin: 0;
		max-width: 62ch;
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	.failed {
		color: var(--text-1);
	}
	/* Inside GET STARTED's step: a block, framed, with a hairline between rows. */
	.holds {
		list-style: none;
		margin: 0;
		padding: 0;
		border: var(--hairline);
	}
	.holds li {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 6px 12px;
	}
	.holds li + li {
		border-top: var(--hairline);
	}
	.go {
		align-self: flex-start;
		min-height: var(--hit-min);
		padding: 0 18px;
		border: 0;
		background: var(--accent);
		color: var(--on-accent);
		font-family: var(--font-mono);
		text-transform: uppercase;
		letter-spacing: var(--tracking-label);
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--text-1);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
