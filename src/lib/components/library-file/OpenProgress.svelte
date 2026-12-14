<script lang="ts">
	import { num } from '$lib/i18n/format';
	import type { Edition } from '$lib/library/start';
	import { m } from '$lib/paraglide/messages';
	import type { FileProgress } from '$lib/server/library-file/opened';
	import { size } from './words';

	/** The open as it runs (boards C6b, P3): the copy first, the file, then the series. */
	let {
		progress: p,
		on,
		running
	}: {
		progress: FileProgress;
		on: Edition;
		running: { label: string; progress: number } | null;
	} = $props();

	const STEPS = ['copy', 'read', 'write'] as const;
	const past = (s: (typeof STEPS)[number]) =>
		p.state === 'running' && STEPS.indexOf(p.step) > STEPS.indexOf(s);
	const pct = $derived(p.of > 0 ? Math.floor((p.done / p.of) * 100) : 0);
	const stay = $derived(
		on === 'self' ? m.open_can_leave() : on === 'web' ? m.open_keep_tab() : m.open_keep_app()
	);
</script>

<section class="pg" aria-label={m.open_opening()}>
	<div class="lab first">
		<span>00 — {p.state === 'waiting' ? m.open_waiting() : m.open_opening()}</span><span class="r"
			>{stay}</span
		>
	</div>
	<h2 class="h1" tabindex="-1" data-state-title>{m.open_opening_head()}</h2>
	{#if p.state === 'waiting'}
		<div class="blk spaced" role="status">
			<div class="r">
				<div class="tx">
					<div class="am">
						{m.open_waiting_head({
							what: running?.label ?? '',
							pct: num(Math.floor((running?.progress ?? 0) * 100))
						})}
					</div>
					<div class="b">{m.open_waiting_meta()}</div>
				</div>
			</div>
		</div>
	{:else}
		<div class="blk spaced">
			<div class="r">
				<div class="gl" class:ok={past('copy')} aria-hidden="true">{past('copy') ? '✓' : '○'}</div>
				<div class="tx"><div class="am">{m.open_step_copy()}</div></div>
				{#if past('copy')}<div class="cl">
						{p.copy !== null ? size(p.copy) : m.open_step_done()}
					</div>{/if}
			</div>
			<div class="r">
				<div class="gl" class:ok={past('read')} aria-hidden="true">{past('read') ? '✓' : '○'}</div>
				<div class="tx"><div class="am">{m.open_step_read()}</div></div>
				{#if past('read')}<div class="cl">{m.open_step_done()}</div>{/if}
			</div>
			<div class="r">
				<div class="gl" aria-hidden="true">○</div>
				<div class="tx">
					<div class="am">{m.open_step_write()}</div>
					<div
						class="prog"
						role="progressbar"
						aria-label={m.open_step_write()}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={pct}
					>
						<i style:width="{pct}%"></i>
					</div>
				</div>
				<div class="cl">{m.open_step_of({ n: num(p.done), total: num(p.of) })}</div>
			</div>
		</div>
	{/if}
	{#if on === 'self'}
		<p class="prose spaced">{m.open_closed_self()}</p>
	{:else}
		<div class="note">{on === 'web' ? m.open_closed_web() : m.open_closed_local()}</div>
	{/if}
</section>

<style>
	.h1 {
		margin: 0;
		font: 500 34px/1.2 var(--font-sans);
		outline: none;
	}
	.spaced {
		margin-top: 22px;
	}
	.prog {
		margin-top: 8px;
	}
	.gl {
		flex-shrink: 0;
		width: 56px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 16px var(--font-mono);
		color: var(--text-2);
	}
	.gl.ok {
		color: var(--accent);
	}
	@media (max-width: 599px) {
		.h1 {
			font-size: 24px;
		}
		.gl {
			width: 44px;
		}
	}
</style>
