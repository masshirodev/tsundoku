<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import Banner from './Banner.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { pollWhileVisible } from '$lib/refresh';
	import { editionHere } from '$lib/web/room';
	import { going, sizeSaid, spaceSaid, wentSaid } from '$lib/web/dupes-many-words';
	import { postDupes } from '$lib/web/dupes-many.svelte';
	import type { MoveNow } from '$lib/server/dupes-many';

	/**
	 * The files of a batch of duplicates on their way out (doc/DUPLICATE-BOOKS.md,
	 * "The move"), as the library and the list both say it: how far it is, then once
	 * how it went. It asks only for the move while it runs, not for the screen again.
	 */
	let {
		move,
		inList = false
	}: {
		move: MoveNow | null;
		/** In the list itself, which shows what did not go as a page of its own. */
		inList?: boolean;
	} = $props();

	let asked = $state<MoveNow | null>(null);
	let gone = $state(false);
	const now = $derived(gone ? null : (asked ?? move));
	$effect(() => {
		// A new load is the newer word.
		void move;
		untrack(() => {
			asked = null;
			gone = false;
		});
	});

	$effect(() => {
		if (!now?.running) return;
		return pollWhileVisible(1500, async () => {
			const r = await fetch(resolve('/api/dupes'));
			if (!r.ok) return;
			const next = (await r.json()) as MoveNow | null;
			asked = next;
			// The books that went are still on the screen under this band.
			if (!next?.running) await invalidateAll();
		});
	});

	const on = editionHere();
	const notAll = $derived(!!now && now.refused.length + now.failed.length > 0);

	function clear() {
		gone = true;
		void postDupes({ seen: true });
	}
</script>

{#if now?.running}
	<Banner
		kind="progress"
		title={going(on)}
		detail={m.many_of({ n: num(now.done), all: num(now.total) })}
		progress={now.total ? now.done / now.total : 0}
		meta="{m.many_of({ n: sizeSaid(now.bytesDone), all: sizeSaid(now.bytes) })} · {on === 'web'
			? m.many_keep_tab()
			: m.many_can_leave()}"
		metaRight={inList ? m.many_undo_ended() : undefined}
	/>
{:else if now && notAll && !inList}
	<Banner
		kind="action"
		title={m.many_part({
			what: [
				...(now.refused.length
					? [m.many_came_back({ count: now.refused.length, n: num(now.refused.length) })]
					: []),
				...(now.failed.length ? [m.many_still_waiting({ n: num(now.failed.length) })] : [])
			].join(' · ')
		})}
		detail={m.many_done_books({ count: now.books, n: num(now.books) })}
		ondismiss={clear}
	>
		{#snippet action()}
			<a href={resolve('/duplicates/many')}>{m.many_see_which()}</a>
		{/snippet}
	</Banner>
{:else if now && !notAll}
	<Banner
		kind="action"
		title={wentSaid(on, now.gone)}
		detail="{m.many_done_books({ count: now.books, n: num(now.books) })}{now.bytesDone
			? ` · ${spaceSaid(on, now.bytesDone)}`
			: ''}"
		ondismiss={clear}
	/>
{/if}
