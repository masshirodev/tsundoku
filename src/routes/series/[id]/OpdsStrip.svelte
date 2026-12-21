<script lang="ts">
	import { enhance } from '$app/forms';
	import { pollWhileVisible, refreshInBackground } from '$lib/refresh';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { LibraryOpds } from '$lib/server/opds/library';

	/**
	 * A server's series in the library (doc/OPDS.md, "In the library"): the
	 * server it reads from, and KEEP OFFLINE, which downloads every book the
	 * server serves so the series reads with the server away. While it runs,
	 * which book of how many, and CANCEL.
	 */
	let {
		opds,
		keeping
	}: {
		opds: LibraryOpds;
		keeping: { at: number; of: number } | null;
	} = $props();

	// Asked again while it runs and the tab is shown, never over a tap or the
	// screen's ←, a back step (`$lib/refresh`).
	$effect(() => {
		if (!keeping) return;
		return pollWhileVisible(1000, refreshInBackground);
	});
</script>

<div class="strip" data-opds-strip>
	<div class="text">
		<span class="t"
			>{opds.server
				? m.opds_lib_from({ name: opds.server.toUpperCase() })
				: m.opds_lib_gone()}</span
		>
		<span class="d"
			>{keeping
				? m.opds_lib_keeping({ at: num(keeping.at + 1), of: num(keeping.of) })
				: opds.keepable
					? m.opds_lib_kept({ n: num(opds.kept), of: num(opds.kept + opds.keepable) })
					: m.opds_lib_all_kept()}</span
		>
	</div>
	{#if keeping}
		<form method="POST" action="?/opdsKeepCancel" use:enhance>
			<button type="submit" class="go">{m.opds_cancel()}</button>
		</form>
	{:else if opds.keepable && opds.server}
		<form method="POST" action="?/opdsKeep" use:enhance>
			<button type="submit" class="go">{m.opds_keep_offline()}</button>
		</form>
	{/if}
</div>

<style>
	.strip {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
	}
	/* On a TV the list under it is framed inside the body's padding: the strip
	   takes the frame's sides and top, and the list's top rule is its bottom. */
	@media (pointer: none) and (min-width: 900px) {
		.strip {
			border: var(--hairline);
			border-bottom: 0;
		}
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 8px var(--pad);
	}
	.t {
		font: 500 13px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.d {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	form {
		display: flex;
	}
	.go {
		padding: 0 var(--pad);
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		cursor: pointer;
	}
</style>
