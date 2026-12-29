<script lang="ts">
	import { enhance } from '$app/forms';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { parseTag, type SeriesEntry, type SeriesPage, type SeriesTag } from '$lib/library/series';
	import { count } from '$lib/library/labels';
	import { m } from '$lib/paraglide/messages';
	import type { Shelf } from '$lib/library/types';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { navigating, page } from '$app/state';
	import { resolve } from '$app/paths';
	import {
		formSave,
		formSaveOrUndo,
		saveKeys,
		saves,
		shelvesShown,
		stillShown,
		tagText as tagWords,
		tagsShown,
		type ShownTag
	} from '$lib/saves.svelte';

	/**
	 * SHELVES & TAGS: one sheet for both. Shelves are toggles in the user's
	 * order. Tags are typed as `namespace:value`, and suggestions come from
	 * existing tags so imports do not multiply spellings.
	 *
	 * A SHELVES row is the band's chip of the same shelf (doc/OFFLINE.md,
	 * "Saves on it"): `shelf:<series>:<shelf>`, posted to the same address. On
	 * the self-hosted app one that got no answer waits on the device, drawn
	 * dashed, and a chip and a row of one shelf replace each other. + NEW
	 * SHELF never waits.
	 *
	 * A TAG added or taken off with nobody answering waits too, one item per
	 * tag (`tag:<series>:<tag>`, a book's `book-tag:<series>:<entry>:<tag>`):
	 * an add waiting is drawn, dashed, and a removal waiting leaves the tag
	 * out. Taking off a tag drawn only because its add waits (or adding back
	 * one whose removal waits) undoes the waiting item, and sends nothing
	 * (`formSaveOrUndo`). A typed text the action would refuse never waits.
	 */
	let {
		open,
		series,
		shelves,
		tagMessage,
		book = null,
		naming: startNaming = false,
		onclose
	}: {
		open: boolean;
		series: SeriesPage;
		shelves: Shelf[];
		tagMessage?: string;
		/**
		 * Opened by the ADDED band's + NEW SHELF: the new shelf's
		 * name field is open at once, as the sheet's own + NEW SHELF opens it.
		 */
		naming?: boolean;
		/**
		 * One book of a series of books: its own tags, nothing else (shelves
		 * belong to the series). doc/BOOKS.md, "Every book keeps its own".
		 */
		book?: SeriesEntry | null;
		onclose: () => void;
	} = $props();
	/** The tags the workstation has, for the series or the book. */
	const stored = $derived(book ? book.tags : series.tags);
	/** As drawn: less a removal waiting on the device, with an add waiting marked. */
	const tags = $derived(tagsShown(series.id, book?.id ?? null, stored));

	type Suggestion = SeriesTag & { count: number; onThis: boolean };

	const collections = $derived(shelves.filter((s) => s.kind === 'collection'));
	/** The shelves drawn on: the stored ones, with each waiting on the device over them. */
	const shownOn = $derived(shelvesShown(series.id, series.collections));
	const onCount = $derived(collections.filter((c) => shownOn.has(Number(c.key.slice(2)))).length);

	/**
	 * A SHELVES row: settled before `update`, which would put the error page
	 * up for a POST nobody answered; one that waits skips it, and the row draws
	 * the waiting state from the device.
	 */
	const shelved =
		(collection: string): SubmitFunction =>
		({ formData, controller }) => {
			const fields = { collection, on: formData.get('on') === '1' ? '1' : '0' };
			const url = `${resolve('/series/[id]', { id: String(series.id) })}?/shelf`;
			const asked = {
				hidden: series.hidden,
				reveal: page.data.reveal === true,
				incognito: page.data.incognito === true
			};
			const settle = formSave(saveKeys.shelf(series.id, collection), controller);
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				if ((await settle(result, url, fields, asked)) === 'queued') return;
				// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
				if (!shown()) return;
				await settled(update);
			};
		};

	let naming = $state(false);
	// Each opening starts as the way it was opened asks: the band's + NEW SHELF
	// with the name field open.
	$effect(() => {
		if (open) naming = startNaming;
	});
	let newShelf = $state('');
	let tagText = $state('');
	let suggestions = $state<Suggestion[]>([]);

	const grouped = $derived.by(() => {
		const by: Record<string, ShownTag[]> = {};
		for (const t of tags) (by[t.namespace] ??= []).push(t);
		return Object.entries(by);
	});

	// Suggestions follow the typing a beat behind it.
	let timer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const text = tagText;
		clearTimeout(timer);
		if (!parseTag(text)) {
			suggestions = [];
			return;
		}
		// An answer that lands after the text moved on (or after Enter cleared
		// it) is for words no longer in the field: dropped, or it would draw
		// the old list under the new text.
		let current = true;
		timer = setTimeout(async () => {
			const res = await fetch(
				`/api/series/${series.id}/tags?q=${encodeURIComponent(text)}${book ? `&entry=${book.id}` : ''}`
			);
			const found: Suggestion[] = res.ok ? await res.json() : [];
			if (current) suggestions = found;
		}, 150);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	});

	/**
	 * Enter adds what was typed. Left to the browser it would submit through
	 * the form's first submit button, which is the first suggestion once the
	 * list is drawn: a tag never typed, or, when that one is ✓ ON THIS and so
	 * disabled, nothing at all.
	 */
	function enterAdds(e: KeyboardEvent) {
		if (e.key !== 'Enter' || e.isComposing) return;
		e.preventDefault();
		(e.currentTarget as HTMLInputElement).form?.requestSubmit();
	}

	async function settled(update: (o: { reset: boolean }) => Promise<void>) {
		await update({ reset: false });
		tagText = '';
		newShelf = '';
		naming = false;
	}
	const reset: SubmitFunction =
		() =>
		({ update }) =>
			settled(update);

	const sameTag = (a: SeriesTag, b: SeriesTag) =>
		a.namespace === b.namespace && a.value === b.value;
	const tagKey = (t: SeriesTag) =>
		book ? saveKeys.bookTag(series.id, book.id, t) : saveKeys.tag(series.id, t);
	const tagFacts = () => ({
		hidden: series.hidden,
		reveal: page.data.reveal === true,
		incognito: page.data.incognito === true
	});
	const tagUrl = (action: string) =>
		`${resolve('/series/[id]', { id: String(series.id) })}?/${book ? `book${action[0].toUpperCase()}${action.slice(1)}` : action}`;

	/**
	 * An add: settled before `update`, which would put the error page up for a
	 * POST nobody answered. Its item posts one field, `pick`, the tag as the
	 * action stores it (it takes `pick` before what was typed), so the key
	 * names the tag that will be stored. A typed text `parseTag` refuses gets
	 * the action's own message online, and keeps its failure offline.
	 */
	const tagged: SubmitFunction = ({ formData, controller }) => {
		const tag = parseTag(String(formData.get('pick') ?? formData.get('tag') ?? ''));
		if (!tag) return ({ update }) => settled(update);
		const key = tagKey(tag);
		const fields: Record<string, string> = book
			? { entry: String(book.id), pick: tagWords(tag) }
			: { pick: tagWords(tag) };
		const waiting = saves.waitingValue(key);
		// Added back while its removal waits, and stored: nothing is left to send.
		const undoes = !!waiting && !('pick' in waiting) && stored.some((t) => sameTag(t, tag));
		const settle = formSaveOrUndo(key, undoes, controller);
		const facts = tagFacts();
		const shown = stillShown(navigating);
		return async ({ result, update }) => {
			const r = await settle(result, tagUrl('tag'), fields, facts);
			if (r === 'queued' || r === 'undone') {
				tagText = '';
				return;
			}
			// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
			if (!shown()) return;
			await settled(update);
		};
	};

	/** A tag's ✕: as an add, and taking off one drawn only because its add waits sends nothing. */
	const untagged =
		(tag: SeriesTag): SubmitFunction =>
		({ controller }) => {
			const key = tagKey(tag);
			const fields: Record<string, string> = {
				...(book ? { entry: String(book.id) } : {}),
				namespace: tag.namespace,
				value: tag.value
			};
			const waiting = saves.waitingValue(key);
			const undoes = !!waiting && 'pick' in waiting && !stored.some((t) => sameTag(t, tag));
			const settle = formSaveOrUndo(key, undoes, controller);
			const facts = tagFacts();
			const shown = stillShown(navigating);
			return async ({ result, update }) => {
				const r = await settle(result, tagUrl('untag'), fields, facts);
				if (r === 'queued' || r === 'undone') return;
				// Answered after the reader left (up to ANSWER_MS late): nothing of this screen's runs.
				if (!shown()) return;
				await settled(update);
			};
		};
</script>

<Sheet {open} {onclose} label={book ? m.series_tags_book_label() : m.series_tags_label()}>
	<div class="head sheet-head">
		<div class="h-title">
			{book
				? m.series_tags_book_title({ title: (book.title || book.label).toUpperCase() })
				: m.series_tags_title()}
		</div>
		<button type="button" class="done" onclick={onclose}>{m.series_tags_done()}</button>
	</div>
	{#if !book}
		<div class="label">
			<span>{m.series_tags_shelves()}</span><span
				>{m.series_tags_on_shelves({ n: count(onCount) })}</span
			>
		</div>
		<ul class="shelves">
			{#each collections as c (c.key)}
				{@const on = shownOn.has(Number(c.key.slice(2)))}
				<li>
					<form method="POST" action="?/shelf" use:enhance={shelved(c.key.slice(2))}>
						<input type="hidden" name="collection" value={c.key.slice(2)} />
						<input type="hidden" name="on" value={on ? '0' : '1'} />
						<button
							type="submit"
							class="shelf"
							class:waits={saves.waiting.has(saveKeys.shelf(series.id, c.key.slice(2)))}
							role="checkbox"
							aria-checked={on}
						>
							<span class="box" class:on>{on ? '✓' : ''}</span>
							<span class="name">{c.name}</span>
							<span class="n">{count(c.count)}</span>
						</button>
					</form>
				</li>
			{/each}
			<li>
				{#if naming}
					<form method="POST" action="?/shelf" use:enhance={reset} class="new">
						<!-- svelte-ignore a11y_autofocus -->
						<input
							name="name"
							bind:value={newShelf}
							placeholder={m.series_tags_shelf_name()}
							aria-label={m.series_tags_new_shelf_name()}
							autofocus
						/>
						<button type="submit" disabled={newShelf.trim() === ''}>{m.series_tags_add()}</button>
					</form>
				{:else}
					<button type="button" class="shelf add" onclick={() => (naming = true)}
						>{m.series_tags_new_shelf()}</button
					>
				{/if}
			</li>
		</ul>
	{/if}

	<div class="label tags-label">
		<span>{m.series_tags_tags()}</span><span>{count(tags.length)}</span>
	</div>
	<form method="POST" action={book ? '?/bookTag' : '?/tag'} use:enhance={tagged} class="tag-form">
		{#if book}<input type="hidden" name="entry" value={book.id} />{/if}
		<label class="field">
			<span aria-hidden="true">/</span>
			<input
				name="tag"
				bind:value={tagText}
				onkeydown={enterAdds}
				placeholder={m.series_tags_placeholder()}
				aria-label={m.series_tags_add_label()}
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
			/>
		</label>
		{#if suggestions.length > 0}
			<ul class="sugg">
				{#each suggestions as s (s.namespace + ':' + s.value)}
					<li>
						<!-- Spelled as typed (`tagWords`): a bare tag has no `:` before it, which
						     `parseTag` would read as an empty namespace and refuse. -->
						<button type="submit" name="pick" value={tagWords(s)} disabled={s.onThis}>
							<span class="dim">{s.namespace || 'tag'}</span>
							<span class="v">{s.value}</span>
							<span class="dim">{s.onThis ? m.series_tags_on_this() : count(s.count)}</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
		{#if tagMessage}<div class="msg">{tagMessage}</div>{/if}
	</form>

	<div class="tag-groups">
		{#each grouped as [ns, values] (ns)}
			<div class="group">
				<div class="ns">{ns || 'tag'}</div>
				<div class="vals">
					{#each values as t (t.value)}
						<form
							method="POST"
							action={book ? '?/bookUntag' : '?/untag'}
							use:enhance={untagged(t)}
							class="chip"
							class:waits={t.waits}
						>
							{#if book}<input type="hidden" name="entry" value={book.id} />{/if}
							<input type="hidden" name="namespace" value={ns} />
							<input type="hidden" name="value" value={t.value} />
							<span>{t.value}</span>
							<button type="submit" aria-label={m.series_tags_remove({ tag: tagWords(t) })}
								>✕</button
							>
						</form>
					{/each}
				</div>
			</div>
		{/each}
	</div>
</Sheet>

<style>
	.head {
		flex-shrink: 0;
		display: flex;
		align-items: stretch;
		height: 64px;
		border-bottom: var(--hairline);
	}
	.h-title {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 24px;
		font: 500 15px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.done {
		padding: 0 28px;
		border: 0;
		border-radius: 0;
		background: var(--accent);
		color: var(--on-accent);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.label {
		display: flex;
		justify-content: space-between;
		padding: 18px 24px 10px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
		letter-spacing: var(--tracking-label);
	}
	.tags-label {
		padding-top: 22px;
	}
	.shelves {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: var(--hairline);
	}
	.shelf {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 16px;
		height: 56px;
		padding: 0 24px;
		border: 0;
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.shelf.add {
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.shelf:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.box {
		width: 24px;
		height: 24px;
		flex-shrink: 0;
		border: 1.5px solid var(--line-2);
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px var(--font-mono);
		color: var(--on-accent);
	}
	.box.on {
		border-color: var(--accent);
		background: var(--accent);
	}
	/* Waiting on the device to be sent: Index's "not stored yet", dashed, as
	   the band's chip (src/lib/styles/waiting.css). */
	.shelf.waits .box {
		border-style: var(--waiting-dash);
	}
	.shelf.waits .box.on {
		outline: var(--waiting-line);
		outline-offset: var(--waiting-outside);
	}
	.name {
		flex: 1;
		font: 500 16px var(--font-sans);
	}
	.n {
		font: 400 13px var(--font-mono);
		color: var(--text-2);
	}
	.new {
		display: flex;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.new input {
		flex: 1;
		min-width: 0;
		padding: 0 24px;
		border: 0;
		background: transparent;
		color: var(--text-1);
		caret-color: var(--accent);
		font: 500 16px var(--font-sans);
		outline: none;
	}
	.new button {
		padding: 0 24px;
		border: 0;
		border-left: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		cursor: pointer;
	}
	.new button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.tag-form {
		margin: 0 24px;
	}
	.field {
		display: flex;
		align-items: center;
		gap: 1ch;
		height: 52px;
		padding: 0 16px;
		border: var(--rule-strong);
		font: 500 16px var(--font-mono);
	}
	.field input {
		flex: 1;
		min-width: 0;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--text-1);
		caret-color: var(--accent);
		font: inherit;
	}
	.field input::placeholder {
		color: var(--text-2);
		font-weight: 400;
	}
	.sugg {
		list-style: none;
		margin: 0;
		padding: 0;
		border: var(--hairline);
		border-top: 0;
	}
	.sugg button {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 12px;
		height: 48px;
		padding: 0 16px;
		border: 0;
		border-bottom: var(--hairline);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		text-align: left;
		cursor: pointer;
	}
	.sugg li:last-child button {
		border-bottom: 0;
	}
	.sugg button:disabled {
		cursor: default;
	}
	.sugg .v {
		flex: 1;
		font: 500 15px var(--font-sans);
	}
	.dim {
		color: var(--text-2);
	}
	.msg {
		padding-top: 8px;
		font: var(--type-meta);
		color: var(--text-2);
	}
	.tag-groups {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 20px 24px;
	}
	.group {
		display: flex;
		gap: 14px;
		align-items: flex-start;
	}
	.ns {
		width: 80px;
		flex-shrink: 0;
		padding-top: 11px;
		font: 400 12px var(--font-mono);
		color: var(--text-2);
		letter-spacing: 0.04em;
	}
	.vals {
		flex: 1;
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		height: 38px;
		display: flex;
		align-items: center;
		gap: 10px;
		padding-left: 12px;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-sans);
	}
	/* A tag whose add waits on the device to be sent: dashed, as the shelf rows. */
	.chip.waits {
		border-style: var(--waiting-dash);
	}
	.chip button {
		align-self: stretch;
		display: flex;
		align-items: center;
		padding: 0 10px;
		border: 0;
		border-left: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-2);
		font: 500 12px var(--font-mono);
		cursor: pointer;
	}
	.chip button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
</style>
