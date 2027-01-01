<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import Band from '$lib/components/chrome/Band.svelte';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { browserName, browserWords } from '$lib/web/keep';
	import { folder, refreshFolder, settling } from '$lib/web/folder-state.svelte';
	import {
		askAgain,
		copyIn,
		folderNow,
		keepCopy,
		notOpenedLine,
		openKeptFolder,
		openPickedFolder,
		pickedName,
		scanFolder,
		share,
		undoCopy
	} from '$lib/web/folder';
	import { size } from '$lib/web/folder-view';
	import { refreshUnlessLeaving } from '$lib/refresh';

	/**
	 * The screens' bands (a folder moved, a copy under way or full): off over
	 * the reader, which mounts this layer for the ask alone, since a whole load
	 * of /read/ has no navigation for the other screens' layer to hold.
	 */
	let { bands = true }: { bands?: boolean } = $props();

	/**
	 * The web edition's folder, on every screen (doc/WEB-FOLDER.md): drawn by the
	 * layout in the web edition only.
	 *
	 * - The later visit's ask lives on the first ▶ of a visit, not in a band (the
	 *   handoff's note n3): a library that only browses never sees it. Every way
	 *   into the reader is reached: a tap or a plain link and a popstate are held
	 *   by `beforeNavigate` while the ask is open; a whole load of `/read/<entry>`
	 *   (a reload, a bookmark) has no navigation to hold, so the ask opens over
	 *   the reader once the layout mounts. Which chapters are the folder's is the
	 *   server's word (`/api/folder?entry=`), never guessed; a chapter read online
	 *   from a source never asks.
	 * - RESCAN asks the same way: its confirm is the tap Chrome needs.
	 * - The folder moved, or Chrome was refused: a band over every screen.
	 * - A copy into this browser: its progress, and the share running out.
	 */

	const named = browserWords(
		typeof navigator === 'undefined' ? null : browserName(navigator.userAgent)
	);
	const browser = named.caps;

	type Ask = { to: URL; delta: number | null; whole: boolean };
	let asking = $state<Ask | null>(null);
	/** A navigation let through once, after its ask was answered. */
	let pass: string | null = null;
	let refusedPut = $state(false);
	let picker = $state<HTMLInputElement | null>(null);
	let pickThenCopy = false;
	let wrong = $state('');
	/**
	 * What the layer's own presses came to, when it was not a scan under way:
	 * a copy or a folder the library did not confirm, or a scan it refused or
	 * that was lost with the tab. A band of its own, put away with ✕.
	 */
	let said = $state('');
	let quota = $state<{ quota: number; usage: number } | null>(null);

	const f = $derived(folder.now);
	/** A later visit that has not been allowed to read the folder: the next ▶ into it asks. */
	const asks = $derived(
		!!f &&
			f.present &&
			!f.readable &&
			(f.why === 'ask' || f.why === 'refused' || f.why === 'choose')
	);

	const entryOf = (url: URL) => Number(url.pathname.split('/')[2]);

	onMount(() => {
		void refreshFolder().then(() => {
			if (page.url.pathname.startsWith('/read/')) void askOver(page.url);
		});
		void share().then((s) => (quota = s));
	});

	// Read or copied as it stands: asked again until it settles, for ten
	// minutes at most (a stuck answer stops asking, it does not loop forever).
	$effect(() => {
		if (!settling(f)) return;
		const since = Date.now();
		const timer = setInterval(() => {
			if (Date.now() - since > 600_000) clearInterval(timer);
			else void refreshFolder();
		}, 1500);
		return () => clearInterval(timer);
	});
	// A copy that finished, however its end was seen (the poll, or the answer
	// that started it, when it was quick): kept and read, once.
	$effect(() => {
		if (f?.copy?.finished && folder.copyThen) void afterCopy();
	});

	/** A whole load of a chapter in the folder, before it may be read: the ask over the reader. */
	async function askOver(url: URL) {
		if (!asks) return;
		const a = await folderNow(entryOf(url));
		if (a?.inFolder && !a.readable) asking = { to: url, delta: null, whole: true };
	}

	// What another tab did (a grant, a pick, a scan) shows on the next screen,
	// and when this one is come back to.
	afterNavigate(() => void refreshFolder());
	onMount(() => {
		const back = () => void refreshFolder();
		addEventListener('focus', back);
		return () => removeEventListener('focus', back);
	});

	beforeNavigate((nav) => {
		if (!nav.to || nav.willUnload || !nav.to.url.pathname.startsWith('/read/')) return;
		if (pass === nav.to.url.href) {
			pass = null;
			return;
		}
		if (!asks) return;
		const to = nav.to.url;
		const delta = nav.type === 'popstate' ? (nav.delta ?? null) : null;
		nav.cancel();
		void folderNow(entryOf(to)).then((a) => {
			// Not the folder's chapter (one read online), or readable by now: on it goes.
			if (!a?.inFolder || a.readable) go(to, delta);
			else asking = { to, delta, whole: false };
		});
	});

	function go(to: URL, delta: number | null) {
		pass = to.href;
		if (delta !== null) history.go(delta);
		// Read again, not from a preload: a hover over ▶ preloads the reader's data
		// while the folder could not be read yet, which would say the chapter is not there.
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the address the reader was going to, already resolved
		else void goto(to, { invalidateAll: true });
	}

	/** After the ask: on to the chapter, or, over a whole load, the reader reads again. */
	async function onward(was: Ask) {
		if (was.whole) await invalidateAll();
		else go(was.to, was.delta);
	}

	/** ALLOW AND READ →: Chrome's own question, raised by this tap. */
	async function allow() {
		const was = asking;
		asking = null;
		const r = await askAgain();
		await refreshFolder();
		if (r === 'granted' && was) await onward(was);
		else refusedPut = false;
	}

	/** CHOOSE <FOLDER> →, and the board's COPY IN INSTEAD: the folder input, this tap. */
	function choose(thenCopy: boolean) {
		pickThenCopy = thenCopy;
		wrong = '';
		picker?.click();
	}

	async function picked(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = [...(input.files ?? [])];
		input.value = '';
		// Only a folder the library already reads is chosen again here; a first one is OPEN A FOLDER's.
		if (!f?.present || files.length === 0) return;
		const r = await openPickedFolder(files, { expect: f.name });
		if (!r.opened) {
			if (r.error) wrong = m.folder_wrong_folder({ picked: pickedName(files), name: f.name });
			return;
		}
		await refreshFolder();
		if (pickThenCopy) {
			folder.copyThen = { name: f.name, way: 'copy' };
			await copyIn(f.name);
			await refreshFolder();
		}
		const was = asking;
		asking = null;
		if (was) await onward(was);
	}

	// ---- RESCAN asks the same way (n3) -------------------------------------------
	// The sidebar's and MORE's RESCAN ask first (ConfirmSheet, doc/LIBRARY.md);
	// its confirm, posting `/?/scan`, is the tap that raises Chrome's question
	// while the folder waits on it. Held, asked, then posted as it was: the
	// server says what the folder allows.
	onMount(() => {
		const held = new WeakSet<HTMLFormElement>();
		const submit = (e: SubmitEvent) => {
			const form = e.target as HTMLFormElement;
			if (!form.action.endsWith('/?/scan') || form.hasAttribute('data-rescan')) return;
			if (!folder.now?.present || (folder.now.why !== 'ask' && folder.now.why !== 'refused'))
				return;
			if (held.has(form)) {
				held.delete(form);
				return;
			}
			e.preventDefault();
			e.stopImmediatePropagation();
			const by = e.submitter;
			void askAgain()
				.then(() => refreshFolder())
				.finally(() => {
					held.add(form);
					form.requestSubmit(by instanceof HTMLButtonElement ? by : undefined);
				});
		};
		addEventListener('submit', submit, true);
		return () => removeEventListener('submit', submit, true);
	});

	/** The scan of a folder the library took: nothing said once it starts, else why not. */
	async function scanSaying() {
		const r = await scanFolder();
		said = r.started ? '' : (r.message ?? '');
	}

	// ---- copying in (doc/WEB-FOLDER.md, "Copying in") -------------------------------
	/**
	 * A copy kept as the folder, then read. One the library did not confirm is
	 * not scanned and says why; one it did take shows on the next read of the
	 * folder.
	 */
	async function keepThenScan(then: { name: string; way: 'copy' | 'files' }) {
		said = '';
		const k = await keepCopy(then.name, then.way);
		if (k.kept) await scanSaying();
		else said = notOpenedLine(k);
		if (k.kept || k.said) {
			await refreshFolder();
			await refreshUnlessLeaving();
		}
	}

	/** A copy that finished whole is the folder from now on, and is read. */
	async function afterCopy() {
		const c = folder.now?.copy;
		const then = folder.copyThen;
		if (!c || !c.finished || c.full || c.error || !then || then.name !== c.name) return;
		folder.copyThen = null;
		await keepThenScan(then);
	}

	async function keepSome() {
		const then = folder.copyThen ?? (f?.copy ? { name: f.copy.name, way: 'files' as const } : null);
		folder.copyThen = null;
		if (then) await keepThenScan(then);
	}

	/** The moved band's CHOOSE IT AGAIN: Chrome's picker, then the scan, or why not. */
	async function chooseAgain() {
		said = '';
		const r = await openKeptFolder();
		if (r.opened) await scanSaying();
		else said = notOpenedLine(r);
		await refreshFolder();
	}

	async function undoAll() {
		const name = f?.copy?.name;
		folder.copyThen = null;
		if (name) await undoCopy(name);
		await refreshFolder();
	}

	const copy = $derived(f?.copy ?? null);
	const shown = 4;
</script>

<!-- The Files of a folder chosen again (Firefox, Safari): read this visit, never uploaded. -->
<input
	bind:this={picker}
	class="picker"
	type="file"
	webkitdirectory
	multiple
	tabindex="-1"
	aria-hidden="true"
	data-choose-again
	onchange={picked}
/>

<!-- Bands sit in a screen's flow: the reader, which is the page alone, has none. -->
{#if bands}
	{#if f?.present && f.why === 'moved'}
		<Band
			title={m.folder_moved_title({ name: f.name.toUpperCase() })}
			detail={m.folder_moved_detail()}
			wrap
		>
			{#snippet action()}
				<button type="button" onclick={chooseAgain}>{m.folder_choose_again()}</button>
			{/snippet}
		</Band>
	{:else if f?.present && f.why === 'refused' && !refusedPut}
		<Band
			title={m.folder_refused_title({ browser, name: f.name.toUpperCase() })}
			detail={m.folder_refused_detail()}
			wrap
			ondismiss={() => (refusedPut = true)}
		>
			{#snippet action()}
				<button
					type="button"
					onclick={async () => {
						await askAgain();
						await refreshFolder();
					}}>{m.folder_ask_again()}</button
				>
			{/snippet}
		</Band>
	{/if}

	{#if copy && copy.full}
		<Band
			title={m.folder_full_title()}
			detail={m.folder_full_detail({
				done: num(copy.done),
				total: num(copy.done + copy.notCopied.length),
				used: size(copy.bytesDone),
				quota: quota ? size(quota.quota) : '?',
				left: num(copy.notCopied.length)
			})}
			wrap
		>
			{#snippet action()}
				<span class="two">
					<button type="button" onclick={undoAll}>{m.folder_undo_all()}</button>
					<button type="button" onclick={keepSome}>{m.folder_keep_n({ n: num(copy.done) })}</button>
				</span>
			{/snippet}
		</Band>
		<section
			class="left"
			aria-label={m.folder_not_copied({
				count: copy.notCopied.length,
				n: num(copy.notCopied.length)
			})}
		>
			<div class="k">
				{m.folder_not_copied({ count: copy.notCopied.length, n: num(copy.notCopied.length) })}
			</div>
			{#each copy.notCopied.slice(0, shown) as l (l.rel)}
				<div class="row"><span>{l.rel}</span><span class="n">{size(l.size)}</span></div>
			{/each}
			{#if copy.notCopied.length > shown}
				<div class="row more">
					<span>{m.folder_more({ n: num(copy.notCopied.length - shown) })}</span>
					<span class="n">{size(copy.notCopied.slice(shown).reduce((a, l) => a + l.size, 0))}</span>
				</div>
			{/if}
			<div class="k foot">{m.folder_full_foot()}</div>
		</section>
	{:else if copy && copy.error && copy.finished}
		<Band title={m.folder_copy_failed({ why: copy.error.toUpperCase() })} ondismiss={undoAll} />
	{:else if copy && !copy.finished}
		<Band
			title={m.folder_copying({ done: num(copy.done), total: num(copy.total) })}
			detail={`${m.folder_still_to_copy({ count: copy.left.length, n: num(copy.left.length) })} · ${size(copy.bytesTotal - copy.bytesDone)}`}
		/>
	{/if}

	{#if said}
		<!-- A refusal or a write not confirmed: it reports what happened, so it has a ✕
		     (doc/BANDS.md). Its reason, after the first ·, wraps: a scan's refusal names
		     the folders it looked in, which a phone's width would cut. -->
		{@const [head, ...why] = said.split(' · ')}
		<Band title={head} detail={why.join(' · ') || undefined} wrap ondismiss={() => (said = '')} />
	{/if}
{/if}

<Sheet
	open={asking !== null}
	onclose={() => (asking = null)}
	label={f ? m.folder_ask_title({ name: f.name.toUpperCase() }) : ''}
>
	{#if f}
		<div class="ask" data-folder-ask>
			<div class="k">{m.folder_ask_title({ name: f.name.toUpperCase() })}</div>
			{#if f.way === 'pick'}
				<h2>{m.folder_ask_pick_h({ name: f.name })}</h2>
				<p>
					{m.folder_ask_pick_p({
						browser: named.first
					})}
				</p>
				<div class="k">{m.folder_ask_pick_note({ browser, size: size(f.bytes) })}</div>
				{#if wrong}<div class="k wrong" role="status">{wrong}</div>{/if}
				<div class="acts">
					<button type="button" onclick={() => (asking = null)}>{m.folder_not_now()}</button>
					<button type="button" onclick={() => choose(true)}>{m.folder_copy_instead()}</button>
					<button type="button" class="go" onclick={() => choose(false)}
						>{m.folder_choose_name({ name: f.name.toUpperCase() })}</button
					>
				</div>
			{:else}
				<h2>
					{m.folder_ask_kept_h({ browser: named.first })}
				</h2>
				<p>
					{m.folder_ask_kept_p({ browser: named.within })}
				</p>
				<div class="k">{m.folder_ask_kept_note({ browser })}</div>
				<div class="acts">
					<button type="button" onclick={() => (asking = null)}>{m.folder_not_now()}</button>
					<button type="button" class="go" onclick={allow}>{m.folder_allow_read()}</button>
				</div>
			{/if}
		</div>
	{/if}
</Sheet>

<style>
	.picker {
		display: none;
	}
	.two {
		display: flex;
		gap: 0;
		height: 100%;
	}
	.left {
		border-bottom: var(--hairline);
		padding: 8px var(--pad);
		background: var(--surface-panel);
	}
	.left .row {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		padding: 4px 0;
	}
	.left .n {
		color: var(--text-2);
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	.k.foot {
		margin-top: 6px;
	}
	.k.wrong {
		color: var(--text-1);
		margin-top: 8px;
	}
	.ask {
		padding: var(--pad);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.ask h2 {
		margin: 0;
		font-size: var(--type-title);
	}
	.ask p {
		margin: 0;
		max-width: 60ch;
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		justify-content: flex-end;
		margin-top: 8px;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		font-family: var(--font-mono);
		text-transform: uppercase;
	}
	.acts button.go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
