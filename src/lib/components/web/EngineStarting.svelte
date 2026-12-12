<script lang="ts">
	import { onMount } from 'svelte';
	import { ENGINE_STARTING, engineStartingLine } from '$lib/waiting';
	import type { EngineWait } from '$lib/web/engine-state';

	/**
	 * The engine is starting, above what waits for it (handoff
	 * `web-edition-states`, the Engine boards): the band, with the step and the
	 * seconds so far, and the three-part meter under it. The first line is what
	 * a screen reader is told; the seconds and the meter are for the eye.
	 */
	let { wait }: { wait: EngineWait } = $props();

	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(timer);
	});
</script>

<div class="starting" data-engine-starting={wait.step}>
	<div class="band">
		<div role="status">{ENGINE_STARTING}</div>
		<div class="d" aria-hidden="true">{engineStartingLine(wait.step, now - wait.since)}</div>
	</div>
	<div class="meter" aria-hidden="true">
		{#each [1, 2, 3] as s (s)}<i class:done={s < wait.step} class:now={s === wait.step}></i>{/each}
	</div>
</div>

<style>
	/* Transcribed from the design: its literals; colours are tokens. */
	.starting {
		flex-shrink: 0;
	}
	.band {
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 3px;
		min-height: 48px;
		padding: 8px 0 8px var(--pad);
		border-bottom: var(--hairline);
		background: var(--surface-panel);
		font: 500 14px/1.2 var(--font-mono);
	}
	.band > div {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.d {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.meter {
		display: flex;
		gap: 2px;
		height: 3px;
		background: var(--surface-page);
	}
	.meter i {
		flex: 1;
		background: var(--line-1);
	}
	.meter i.done {
		background: var(--accent);
	}
	.meter i.now {
		background: var(--text-2);
	}
</style>
