<script lang="ts">
	import { applyAction, enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { num } from '$lib/i18n/format';
	import type { Edition } from '$lib/library/start';
	import { m } from '$lib/paraglide/messages';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import type { MergePreview } from '$lib/server/library-file/opened';
	import { line, when } from './words';

	/**
	 * REPLACE THIS LIBRARY… asks first, with the real numbers (boards C5b, P4).
	 * Every number is of what this screen shows, and that is what is replaced: what
	 * SAVE IT FIRST would put in its file.
	 */
	let {
		open,
		onclose,
		merge,
		file,
		on,
		pictures,
		settings
	}: {
		open: boolean;
		onclose: () => void;
		merge: MergePreview;
		/** The file's series. */
		file: number;
		on: Edition;
		pictures: boolean;
		settings: boolean;
	} = $props();
	const r = $derived(merge.replace);
	const WEEK = 7 * 24 * 60 * 60 * 1000;
	let busy = $state(false);
</script>

<Sheet {open} {onclose} label={m.replace_title()}>
	<div data-replace-sheet>
		<div class="sh">{m.replace_title()}</div>
		<h2>{m.replace_head({ count: r.series, n: num(r.series), file: num(file) })}</h2>
		<div class="sb">
			<div class="callout">
				{r.removed > 0
					? m.replace_removed({ count: r.removed, n: num(r.removed) })
					: m.replace_removed_none()}
			</div>
			<div class="nt">
				{line(
					r.back > 0 && m.replace_back({ count: r.back, n: num(r.back) }),
					m.replace_log({ here: num(r.readings.here), file: num(r.readings.file) })
				)}
			</div>
			<div class="nt">
				{line(
					on === 'self' ? m.replace_files_self() : m.replace_files(),
					m.replace_copy({ when: when(Date.now() + WEEK) })
				)}
			</div>
			<div class="nt ink">{merge.saved ? m.replace_saved() : m.replace_save()}</div>
		</div>
		<form
			method="POST"
			action="?/open"
			class="acts"
			use:enhance={() => {
				busy = true;
				// Not `update()`: it puts the focus back on the page after its answer, and an
				// open that was quick has given it to its result's title by then.
				return async ({ result }) => {
					if (result.type === 'success') await refreshUnlessLeaving();
					else await applyAction(result);
					busy = false;
				};
			}}
		>
			<input type="hidden" name="mode" value="replace" />
			<input type="hidden" name="pictures" value={pictures ? 'yes' : 'no'} />
			<input type="hidden" name="settings" value={settings ? 'yes' : 'no'} />
			<button type="button" onclick={onclose}>{m.open_cancel()}</button>
			<a class:go={!merge.saved} href={resolve('/settings/save')}>{m.replace_save_go()}</a>
			<button type="submit" disabled={busy}>{m.replace_go()}</button>
		</form>
	</div>
</Sheet>

<style>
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
	.nt.ink {
		color: var(--text-1);
	}
	.acts {
		display: flex;
		border-top: var(--hairline);
	}
	.acts > button,
	.acts > a {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		height: 64px;
		padding: 0 10px;
		border: 0;
		border-radius: 0;
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		text-align: center;
		text-decoration: none;
		cursor: pointer;
	}
	.acts > * + a,
	.acts > a + button {
		border-left: var(--hairline);
	}
	.acts > .go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.acts > button:disabled {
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
		.acts > button,
		.acts > a {
			height: 56px;
			font-size: 13px;
		}
	}
</style>
