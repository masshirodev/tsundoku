<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import { countOf, ordered, shown, under, type BrowseEntry } from '$lib/web/cloud/browse';
	import type { FolderCount } from '$lib/web/cloud/browse';
	import type { ChosenFile, ChosenFolder, CloudKept } from '$lib/web/cloud/kept';
	import { browseList, keepChoice } from '$lib/web/cloud/page';
	import { SignInError } from '$lib/web/cloud/oauth';
	import { upperName } from '$lib/web/cloud/view';
	import { browseDetail, choosable } from '$lib/web/cloud/view';
	import { cloud } from '$lib/web/cloud/state.svelte';
	import type { CloudService } from '$lib/web/cloud/services';

	/**
	 * Dropbox's and OneDrive's own screen in tsundoku's look (handoff
	 * `web-edition-cloud`, Browse-Dropbox-Tablet, Browse-OneDrive-Phone; owner's
	 * answer 2): the service's folders in ruled rows, a check cell each, OPEN →
	 * to go in, ↑ UP to come back. A Mihon backup shows, dimmed and named, never
	 * hidden. A chosen folder is listed whole at once, so its row and the foot
	 * can say what it holds; what is chosen is kept in this browser as it
	 * changes, so a later visit shows it again.
	 *
	 * `onchange` hears what the page's foot and READ say: the folders chosen, the
	 * files chosen on their own, what they hold, and whether a folder is still
	 * being listed.
	 */
	type Browsed = {
		files: number;
		bytes: number;
		folders: number;
		loose: number;
		names: string[];
		listing: boolean;
	};
	let {
		service,
		kept,
		onchange
	}: { service: CloudService; kept: CloudKept; onchange: (b: Browsed) => void } = $props();

	type Place = { id: string | null; name: string; path: string };
	let trail = $state<Place[]>([{ id: null, name: '', path: '' }]);
	let entries = $state<BrowseEntry[] | null>(null);
	let failed = $state('');
	// The reader's choice, as kept; changed here and written back as it changes.
	// svelte-ignore state_referenced_locally
	let folders = $state<ChosenFolder[]>(kept.folders);
	// svelte-ignore state_referenced_locally
	let chosen = $state<ChosenFile[]>(kept.chosen);
	let counts = $state<Record<string, FolderCount | 'listing'>>({});

	const here = $derived(trail.at(-1)!);
	/** A chosen folder above this one: everything here is read with it. */
	const inChosen = $derived(trail.some((p) => p.id !== null && folders.some((f) => f.id === p.id)));

	onMount(() => {
		void open(null);
		for (const f of folders) void count(f.id);
	});

	function failure(e: unknown) {
		if (e instanceof SignInError) {
			cloud.asking = service;
			return;
		}
		failed = String((e as Error)?.message ?? e).toUpperCase();
	}

	async function open(id: string | null) {
		entries = null;
		failed = '';
		try {
			entries = ordered((await browseList(service, id)).filter(shown));
		} catch (e) {
			entries = [];
			failure(e);
		}
	}

	async function count(id: string) {
		counts[id] = 'listing';
		try {
			counts[id] = countOf(await browseList(service, id, true));
		} catch (e) {
			delete counts[id];
			failure(e);
		}
	}

	function go(e: BrowseEntry) {
		trail = [...trail, { id: e.id, name: e.name, path: e.path }];
		void open(e.id);
	}

	function up() {
		if (trail.length < 2) return;
		trail = trail.slice(0, -1);
		void open(here.id);
	}

	const isChosen = (e: BrowseEntry) =>
		e.folder ? folders.some((f) => f.id === e.id) : chosen.some((c) => c.id === e.id);

	async function toggle(e: BrowseEntry) {
		if (isChosen(e)) {
			folders = folders.filter((f) => f.id !== e.id);
			chosen = chosen.filter((c) => c.id !== e.id);
		} else if (e.folder) {
			// A folder chosen takes in what was chosen inside it.
			folders = [
				...folders.filter((f) => under(e.path, f.path) === null),
				{ id: e.id, path: e.path, name: e.name }
			];
			chosen = chosen.filter((c) => under(e.path, c.path) === null);
			if (!counts[e.id]) void count(e.id);
		} else {
			chosen = [...chosen, { id: e.id, path: e.path, name: e.name, size: e.size, mtime: e.mtime }];
		}
		await keepChoice(service, $state.snapshot(folders), $state.snapshot(chosen));
	}

	$effect(() => {
		let files = chosen.length;
		let bytes = chosen.reduce((n, c) => n + c.size, 0);
		let listing = false;
		for (const f of folders) {
			const c = counts[f.id];
			if (c === 'listing' || !c) listing = true;
			else {
				files += c.files;
				bytes += c.bytes;
			}
		}
		onchange({
			files,
			bytes,
			folders: folders.length,
			loose: chosen.length,
			names: [...folders.map((f) => f.name), ...chosen.map((c) => c.name)],
			listing
		});
	});

	const chosenHere = $derived(folders.length + chosen.length);
</script>

<div class="crumbs" data-browse-crumbs>
	<button
		type="button"
		class="up"
		disabled={trail.length < 2}
		onclick={up}
		aria-label={m.cloud_up_label()}
		data-browse-up>↑<span class="up-word">&nbsp;{m.cloud_up()}</span></button
	>
	<div class="where">
		<span class="k-ink">{upperName(service)} /&nbsp;</span>{trail
			.slice(1)
			.map((p) => p.name.toUpperCase())
			.join(' / ')}
	</div>
</div>

<SectionLabel index={1} text={m.cloud_browse_label()}>
	{#snippet right()}{m.cloud_browse_chosen({ count: chosenHere, n: num(chosenHere) })}{/snippet}
</SectionLabel>
<div class="pad">
	{#if entries === null}
		<div class="k">{m.cloud_browse_loading()}</div>
	{:else if entries.length === 0 && !failed}
		<div class="k" data-browse-empty>{m.cloud_browse_empty()}</div>
	{:else if entries.length > 0}
		<div class="rows" data-browse>
			{#each entries as e (e.id)}
				{@const can = choosable(e)}
				{@const on = inChosen || isChosen(e)}
				<div class="row" class:dim={!can} data-browse-row={e.name}>
					{#if can}
						<button
							type="button"
							class="check"
							aria-pressed={on}
							aria-label={on ? m.cloud_aria_chosen() : m.cloud_aria_choose()}
							disabled={inChosen}
							onclick={() => toggle(e)}
							data-browse-check><span class="box" class:on>{on ? '✓' : ''}</span></button
						>
					{:else}
						<div class="check"><span class="box dashed"></span></div>
					{/if}
					<div class="tx">
						<div class="a">{e.name}</div>
						<div class="k">
							{inChosen && can && !e.folder
								? m.cloud_browse_in_chosen()
								: browseDetail(e, counts[e.id])}
						</div>
					</div>
					{#if e.folder}
						<button type="button" class="cell" onclick={() => go(e)} data-browse-open
							>{m.cloud_open()}</button
						>
					{/if}
				</div>
			{/each}
		</div>
	{/if}
	{#if failed}<div class="k failed" role="status">{failed}</div>{/if}
	<div class="k note">{m.cloud_browse_note()}</div>
</div>

<style>
	/* The second bar (Browse-Dropbox-Tablet): ↑ UP and where the reader is, 52px; 48px on a phone. */
	.crumbs {
		display: flex;
		height: 52px;
		flex-shrink: 0;
		border-bottom: 1px solid var(--line-1);
	}
	.up {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-right: 1px solid var(--line-1);
		background: transparent;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.up:disabled {
		color: var(--text-2);
	}
	.where {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		white-space: nowrap;
		overflow: hidden;
	}
	.k-ink {
		color: var(--text-2);
	}
	.pad {
		padding: 0 24px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.rows {
		border: 1px solid var(--line-1);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 60px;
	}
	.row + .row {
		border-top: 1px solid var(--line-1);
	}
	.row.dim {
		opacity: 0.4;
	}
	.check {
		width: 56px;
		flex-shrink: 0;
		border: 0;
		border-right: 1px solid var(--line-1);
		background: transparent;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
	}
	.box {
		width: 22px;
		height: 22px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line-2);
		font: 500 14px/1 var(--font-mono);
	}
	.box.dashed {
		border-style: dashed;
	}
	.box.on {
		border: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
	.tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 12px 16px;
	}
	.a {
		font: 500 16px/1.35 var(--font-sans);
		color: var(--text-1);
		overflow-wrap: anywhere;
	}
	.k {
		font: 400 13px/1.4 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.note {
		font-size: 12px;
		line-height: 1.45;
	}
	.failed {
		color: var(--text-1);
	}
	.cell {
		flex-shrink: 0;
		border: 0;
		border-left: 1px solid var(--line-1);
		padding: 0 20px;
		background: transparent;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	@media (max-width: 600px) {
		/* Browse-OneDrive-Phone: a 48px bar with ↑ alone, 58px rows, a 52px check cell. */
		.crumbs {
			height: 48px;
		}
		.up {
			padding: 0 16px;
		}
		.up-word {
			display: none;
		}
		.where {
			padding: 0 14px;
		}
		.pad {
			padding: 0 16px;
			gap: 10px;
		}
		.row {
			min-height: 58px;
		}
		.check {
			width: 52px;
		}
		.tx {
			padding: 12px;
		}
		.cell {
			padding: 0 14px;
		}
	}
</style>
