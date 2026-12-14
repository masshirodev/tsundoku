<script lang="ts">
	import { resolve } from '$app/paths';
	import { num } from '$lib/i18n/format';
	import type { Edition } from '$lib/library/start';
	import { m } from '$lib/paraglide/messages';
	import { refreshInBackground } from '$lib/refresh';
	import type { FileResult, NotYet, UndoSheet } from '$lib/server/library-file/opened';
	import Fail from './Fail.svelte';
	import { Installing } from './install.svelte';
	import { follow } from './follow';
	import LeftList from './LeftList.svelte';
	import UndoOpen from './UndoOpen.svelte';
	import { atTime, line, tookWords, when } from './words';

	/**
	 * A library file opened, undone, or stopped (boards C6, C6b, P3, T2): what can
	 * be read now, UNDO, and what is left to do here, which is asked of the library
	 * each time this is drawn.
	 */
	let { result, undo, on }: { result: FileResult; undo: UndoSheet | null; on: Edition } = $props();
	const e = $derived(result.entry);
	const s = $derived(result.standing);
	const installing = new Installing();

	// Its repositories are read just after it opened, and what they list turns the
	// row into INSTALL. Asked for a minute and no longer: one may never answer.
	const unread = $derived(e.left.some((r) => r.what === 'extensions' && r.unread));
	$effect(() => {
		if (!unread) return;
		return follow(refreshInBackground, 3_000, 20);
	});

	function notYet(n: NotYet): { a: string; b: string } {
		const c = { count: n.series, n: num(n.series), name: n.name };
		if (n.what === 'tracker')
			return { a: m.open_notyet_tracker({ name: n.name }), b: m.open_notyet_tracker_meta() };
		if (n.what === 'cloud')
			return {
				a: m.open_notyet_cloud(c),
				b:
					on === 'self'
						? m.open_notyet_cloud_self()
						: on === 'web'
							? m.open_notyet_cloud_web()
							: m.open_notyet_cloud_local()
			};
		if (n.what === 'folder')
			return {
				a: m.open_notyet_folder(c),
				b: on === 'self' ? m.open_notyet_folder_self() : m.open_notyet_files_local()
			};
		return { a: m.open_notyet_computer(c), b: m.open_notyet_computer_local() };
	}
	const waiting = $derived(result.notYet.reduce((a, n) => a + n.series, 0));
</script>

{#if e.state === 'failed'}
	<section class="pg" aria-label={m.stopped_head()}>
		<div class="lab first">
			<span>00 — {m.stopped_head()}</span><span class="r">{m.refused_nothing()}</span>
		</div>
		<h2 class="h1" tabindex="-1" data-state-title>{m.stopped_title()}</h2>
		<div class="spaced">
			<Fail
				a={e.failure === 'no-room'
					? on === 'local'
						? m.refused_room_phone()
						: m.refused_room()
					: e.failure === 'not-empty'
						? m.open_not_empty()
						: m.stopped_head()}
				b={line(
					e.failure === 'no-room'
						? m.refused_room_ran_out()
						: e.failure === 'not-empty'
							? m.open_not_empty_meta()
							: e.failure === 'changed'
								? m.stopped_changed()
								: e.failure === 'error' && m.stopped_error(),
					e.of > 0 &&
						e.failure !== 'not-empty' &&
						m.stopped_at({ n: num(e.done), total: num(e.of) }),
					e.failure !== 'not-empty' && m.refused_nothing()
				)}
				c={e.failure === 'no-room' ? m.refused_room_do() : ''}
			>
				{#snippet acts()}
					{#if result.again}
						<form method="POST" action="?/again">
							<button type="submit" class="btn primary">{m.stopped_again()}</button>
						</form>
					{/if}
					<a class="btn" href={resolve('/import')}>{m.open_another()}</a>
				{/snippet}
			</Fail>
		</div>
	</section>
{:else if e.undone}
	<section class="pg" aria-label={m.open_undone()}>
		<div class="lab first"><span>00 — {m.open_undone()}</span></div>
		<h2 class="h1" tabindex="-1" data-state-title>
			{m.open_undone_head({ when: atTime(e.undone.to) })}
		</h2>
		<div class="blk spaced">
			<div class="r">
				<div class="tx">
					<div class="am">{m.open_undone_meta({ when: atTime(e.undone.at) })}</div>
					<div class="b">{m.undo_stays()}</div>
				</div>
			</div>
		</div>
		<div class="ends">
			<a class="btn primary lg" href={resolve('/')}>{m.open_library_go()}</a>
			<a class="btn lg" href={resolve('/import')}>{m.open_another()}</a>
		</div>
	</section>
{:else}
	<section class="pg" aria-label={m.open_opened()}>
		<div class="lab first">
			<span>00 — {m.open_opened()}</span><span class="r"
				>{line(when(e.at, true), result.took !== null && tookWords(result.took))}</span
			>
		</div>
		<h2 class="h1" tabindex="-1" data-state-title>
			{m.open_opened_head({ count: e.series, n: num(e.series) })}
		</h2>
		<div class="nums" aria-label={m.open_opened()}>
			<div>
				<div class="v acc">{num(s.now)}</div>
				<div class="t">{m.open_stands_now()}</div>
			</div>
			<div>
				<div class="v">{num(s.extension)}</div>
				<div class="t">{m.open_stands_extension()}</div>
			</div>
			<div>
				<div class="v">{num(s.files)}</div>
				<div class="t">{m.open_stands_files()}</div>
			</div>
			<div>
				<div class="v">{num(s['not-yet'])}</div>
				<div class="t">{m.open_notyet()}</div>
			</div>
		</div>
		{#if e.undo}
			<div class="blk under">
				<div class="r">
					<div class="tx">
						<div class="am">{m.open_kept({ when: atTime(e.undo.at) })}</div>
						<div class="b">{m.open_kept_meta({ when: when(e.undo.until) })}</div>
					</div>
					<UndoOpen id={e.id} sheet={undo} />
				</div>
			</div>
		{/if}

		{#if e.left.length > 0}
			<div class="lab">
				<span>01 — {m.open_left()}</span><span class="r"
					>{m.open_left_done({
						n: num(e.left.filter((r) => r.done).length),
						total: num(e.left.length)
					})}</span
				>
			</div>
			<LeftList rows={e.left} {installing} oninstall={(pkgs) => installing.install(pkgs)} />
			<div class="note">{m.open_left_note()}</div>
		{/if}

		{#if result.notYet.length > 0}
			<div class="lab">
				<span>{e.left.length > 0 ? '02' : '01'} — {m.open_notyet()}</span>{#if waiting > 0}<span
						class="r">{num(waiting)}</span
					>{/if}
			</div>
			<div class="blk">
				{#each result.notYet as n (`${n.what} ${n.name}`)}
					<div class="r">
						<div class="tx">
							<div class="a">{notYet(n).a}</div>
							<div class="b">{notYet(n).b}</div>
						</div>
						{#if n.series > 0}<div class="cl wide">{m.open_notyet_lost()}</div>{/if}
					</div>
				{/each}
			</div>
		{/if}

		<div class="lab">
			<span
				>{String(1 + Number(e.left.length > 0) + Number(result.notYet.length > 0)).padStart(2, '0')} —
				{m.open_downloads()}</span
			>
		</div>
		<p class="prose">{m.open_downloads_body()}</p>
		<div class="ends">
			<a class="btn primary lg" href={resolve('/')}>{m.open_library_go()}</a>
		</div>
	</section>
{/if}

<style>
	.h1 {
		margin: 0;
		font: 500 34px/1.2 var(--font-sans);
		outline: none;
	}
	.spaced {
		margin-top: 24px;
	}
	.blk.under {
		border-top: 0;
	}
	.ends {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		margin-top: 40px;
	}
	@media (max-width: 599px) {
		.h1 {
			font-size: 24px;
		}
		.ends .btn {
			width: 100%;
		}
	}
</style>
