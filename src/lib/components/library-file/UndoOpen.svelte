<script lang="ts">
	import { applyAction, enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { UndoSheet } from '$lib/server/library-file/opened';
	import { editionHere } from '$lib/web/room';
	import { takenOver } from '$lib/web/takeover';
	import { noAnswer, nobodyAnswered, notDone } from '$lib/web/words';
	import { atTime, line } from './words';

	/**
	 * UNDO THIS OPEN… and the sheet that asks first, with what goes (board C6b,
	 * P4). On the result and on the log's entry; the numbers are asked for when
	 * the sheet opens in the log, where several entries are drawn.
	 */
	let {
		id,
		sheet,
		small = false
	}: { id: number; sheet: UndoSheet | null; small?: boolean } = $props();

	let open = $state(false);
	let busy = $state(false);
	let failed = $state<string | null>(null);
	let asked = $state<UndoSheet | null>(null);
	const u = $derived(sheet ?? asked);

	async function ask() {
		failed = null;
		open = true;
		if (sheet) return;
		const res = await fetch(`/api/library-file/undo/${id}`).catch(() => null);
		if (res?.ok) asked = (await res.json()) as UndoSheet;
		// No answer (the relay's plain 503 in a tab) says nothing of the undo, so
		// it is not called gone.
		else if (nobodyAnswered(editionHere(), res)) failed = noAnswer(editionHere());
		else failed = m.undo_gone();
	}
</script>

<button type="button" class="ac" class:small onclick={ask}>{m.open_undo()}</button>

<Sheet {open} onclose={() => (open = false)} label={m.undo_title()}>
	<div class="undo" data-undo-sheet>
		<div class="sh">{m.undo_title()}</div>
		{#if u}
			<h2>{m.undo_head({ when: atTime(u.at) })}</h2>
			<div class="sb">
				<div class="callout">
					{line(
						u.series > 0
							? m.undo_series({ count: u.series, n: num(u.series) })
							: m.undo_series_none(),
						u.moved && m.undo_moved(),
						u.replaced && m.undo_replaced(),
						u.shelves > 0 && m.undo_shelves({ count: u.shelves, n: num(u.shelves) })
					)}
				</div>
				{#if u.read > 0}<div class="nt">
						{m.undo_read({ count: u.read, n: num(u.read), when: atTime(u.at) })}
					</div>{/if}
				{#if u.added > 0}<div class="nt">
						{m.undo_added({ count: u.added, n: num(u.added) })}
					</div>{/if}
				<div class="nt">{m.undo_rest()}</div>
				<div class="nt">{m.undo_stays()}</div>
				{#if failed}<div class="callout" role="alert">{failed}</div>{/if}
			</div>
		{:else if failed}
			<div class="sb"><div class="callout" role="alert">{failed}</div></div>
		{/if}
		<form
			method="POST"
			action="{resolve('/import/[id]', { id: String(id) })}?/undo"
			class="acts"
			use:enhance={() => {
				busy = true;
				failed = null;
				return async ({ result }) => {
					busy = false;
					if (result.type === 'success') {
						open = false;
						await refreshUnlessLeaving();
					} else if (result.type === 'failure' && takenOver(result.data)) {
						// Lost with the tab that ran the server (takeover.ts): the undo
						// may have run, so it is not denied, and the page under the
						// sheet is read again to show what it did.
						failed = notDone(editionHere(), 'undo');
						await refreshUnlessLeaving();
					} else if (result.type === 'failure')
						failed = result.data?.notUndone === 'gone' ? m.undo_gone() : m.undo_failed();
					else await applyAction(result);
				};
			}}
		>
			<button type="button" onclick={() => (open = false)}>{m.open_cancel()}</button>
			{#if u}<button type="submit" class="ink" disabled={busy}
					>{busy ? m.undo_undoing() : m.undo_confirm()}</button
				>{/if}
		</form>
	</div>
</Sheet>

<style>
	.ac.small {
		min-width: 0;
	}
	.sh {
		padding: 24px 24px 8px;
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	h2 {
		margin: 0;
		padding: 0 24px;
		font: 500 24px/1.3 var(--font-sans);
	}
	.sb {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 14px 24px 22px;
	}
	.callout {
		font: 500 13px/1.5 var(--font-mono);
	}
	.nt {
		font: 400 12px/1.5 var(--font-mono);
		color: var(--text-2);
	}
	.acts {
		display: flex;
		border-top: var(--hairline);
	}
	.acts button {
		flex: 1;
		height: 64px;
		padding: 0 10px;
		border: 0;
		border-radius: 0;
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.acts button + button {
		border-left: var(--hairline);
	}
	.acts .ink {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.acts .ink:disabled {
		opacity: 0.6;
		cursor: default;
	}
	@media (max-width: 599px) {
		.sh {
			padding: 20px 16px 8px;
		}
		h2 {
			padding: 0 16px;
			font-size: 21px;
		}
		.sb {
			padding: 12px 16px 18px;
		}
		.acts button {
			height: 56px;
			font-size: 13px;
		}
	}
</style>
