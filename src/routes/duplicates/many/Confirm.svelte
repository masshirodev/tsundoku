<script lang="ts">
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { editionHere } from '$lib/web/room';
	import { sizeSaid, spaceGoes, thenGo } from '$lib/web/dupes-many-words';
	import { filesOfMany } from '$lib/web/words';

	/**
	 * What SETTLE is about to do, in numbers and facts, before anything is recorded
	 * (doc/DUPLICATE-BOOKS.md, "Many at once"). CANCEL comes first, so a remote's
	 * focus opens on it.
	 */
	let {
		open,
		books,
		copies,
		bytes,
		here,
		unknown,
		takes,
		busy,
		onclose,
		onshow,
		ongo
	}: {
		open: boolean;
		books: number;
		copies: number;
		bytes: number;
		/** Copies whose own files go with them. */
		here: number;
		/** Ticked rows with a language not known. */
		unknown: number;
		/** Books whose kept copy takes something over. */
		takes: number;
		busy: boolean;
		onclose: () => void;
		onshow: () => void;
		ongo: () => void;
	} = $props();
	const on = editionHere();
	const title = $derived(m.many_settle_ask({ count: books, n: num(books) }));
</script>

<Sheet {open} {onclose} label={title}>
	<div class="sheet-head">
		<h2>{title}</h2>
		<button type="button" class="x" aria-label={m.chrome_close()} onclick={onclose}>✕</button>
	</div>
	<div class="nums">
		<div><b>{num(books)}</b>{m.many_keep_one({ count: books, n: num(books) })}</div>
		<div><b>{num(copies)}</b>{m.many_copies_go_word({ count: copies, n: num(copies) })}</div>
		<div><b>{sizeSaid(bytes)}</b>{spaceGoes(on)}</div>
	</div>
	<dl>
		<div>
			<dt>{m.many_files()}</dt>
			<dd>
				{filesOfMany(on)}
				{#if on === 'web'}<i
						>{m.many_files_web_n({ here: num(here), folder: num(copies - here) })}</i
					>{/if}
			</dd>
		</div>
		<div class:fine={!unknown}>
			<dt>{m.many_language()}</dt>
			<dd>
				{unknown
					? m.many_lang_unknown({ count: unknown, n: num(unknown), all: num(books) })
					: m.many_lang_known()}
				{#if unknown}<button type="button" class="show" onclick={onshow}
						>{m.many_show_n({ n: num(unknown) })}</button
					>{/if}
			</dd>
		</div>
		<div>
			<dt>{m.many_kept()}</dt>
			<dd>
				{m.many_kept_say()}{#if takes}<i class="fine"
						>{m.many_books({ count: takes, n: num(takes) })}</i
					>{/if}
			</dd>
		</div>
		<div>
			<dt>{m.many_undo_label()}</dt>
			<dd>{m.many_undo_say()}<i>{thenGo(on)}</i></dd>
		</div>
	</dl>
	<div class="two">
		<button type="button" data-focus-start data-focus-mark="in" onclick={onclose} disabled={busy}
			>{m.chrome_cancel()}</button
		>
		<button type="button" class="ink" data-focus-mark="in" onclick={ongo} disabled={busy}
			>{busy ? m.chrome_working() : m.many_settle_n({ n: num(books) })}</button
		>
	</div>
</Sheet>

<style>
	button {
		font: inherit;
		color: inherit;
		background: none;
		border: 0;
		border-radius: 0;
		cursor: pointer;
	}
	.sheet-head {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
	}
	h2 {
		flex: 1;
		margin: 0;
		display: flex;
		align-items: center;
		padding: 12px var(--pad);
		font: 500 16px/1.3 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.x {
		width: 64px;
		border-left: var(--hairline);
		font: 400 20px/1 var(--font-mono);
	}
	.nums {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		border-bottom: var(--hairline);
	}
	.nums > div {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 18px var(--pad);
		font: 400 13px/1.35 var(--font-mono);
		color: var(--text-2);
	}
	.nums > div + div {
		border-left: var(--hairline);
	}
	.nums b {
		font: 500 34px/1.1 var(--font-sans);
		color: var(--text-1);
	}
	dl {
		margin: 0;
	}
	dl > div {
		display: grid;
		grid-template-columns: 176px minmax(0, 1fr);
		min-height: 52px;
		border-bottom: var(--hairline);
	}
	dt {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		border-right: var(--hairline);
		font: var(--type-label);
		letter-spacing: var(--tracking-label);
		color: var(--text-2);
	}
	dd {
		margin: 0;
		padding: 12px var(--pad);
		font: 400 14px/1.5 var(--font-mono);
	}
	dd i {
		display: block;
		font-style: normal;
		color: var(--text-2);
	}
	.show {
		display: block;
		min-height: 44px;
		margin-top: 8px;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		font: 500 13px/1.2 var(--font-mono);
	}
	.two {
		position: sticky;
		bottom: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		background: var(--surface-page);
	}
	.two button {
		min-height: 64px;
		font: 500 15px/1.25 var(--font-mono);
		letter-spacing: var(--tracking-label);
	}
	.ink,
	button:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	@media (max-width: 599px) {
		.nums > div {
			padding: 14px 10px 14px 16px;
			font-size: 12px;
		}
		.nums b {
			font-size: 24px;
		}
		dl > div {
			grid-template-columns: 100px minmax(0, 1fr);
		}
		dt {
			padding: 0 8px 0 16px;
			font-size: 12px;
		}
		dd {
			padding: 10px 14px;
			font-size: 13px;
		}
	}
	@media (pointer: none) and (min-width: 900px) {
		/* The remote's focus stays on the two answers, so all of it has to be in sight. */
		.x,
		dt,
		dl .fine {
			display: none;
		}
		.sheet-head {
			min-height: 48px;
		}
		h2 {
			font-size: 17px;
			padding: 8px 16px;
		}
		.nums > div {
			padding: 6px 6px 6px 16px;
			font-size: 15px;
		}
		.nums b {
			font-size: 22px;
		}
		dl > div {
			grid-template-columns: minmax(0, 1fr);
			min-height: 0;
		}
		dd {
			padding: 5px 16px;
			font-size: 15px;
			line-height: 1.25;
		}
		.show {
			min-height: 40px;
			margin-top: 4px;
			font-size: 15px;
		}
		.two {
			margin-top: auto;
		}
		.two button {
			min-height: 48px;
			font-size: 17px;
		}
	}
</style>
