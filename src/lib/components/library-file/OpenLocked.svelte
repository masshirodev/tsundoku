<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';
	import FileCell from './FileCell.svelte';
	import { size } from './words';

	/**
	 * A locked file (board P5): its name and its size, and nothing else until the
	 * password is right. It goes in the form's body, and the server keeps it in
	 * memory alone.
	 */
	let {
		file,
		form
	}: { file: { name: string; bytes: number }; form: Record<string, unknown> | null } = $props();

	let trying = $state(false);
	let word = $state('');
	let field = $state<HTMLInputElement>();
	const wrong = $derived(!!form && 'wrong' in form && !trying);
	onMount(() => field?.focus({ preventScroll: true }));
</script>

<form
	method="POST"
	action="?/unlock"
	class="locked"
	use:enhance={() => {
		trying = true;
		return async ({ update }) => {
			await update({ reset: true });
			trying = false;
			word = '';
			field?.focus();
		};
	}}
>
	<section class="pg" aria-label={m.open_locked()}>
		<div class="lab first">
			<span>00 — {m.open_locked()}</span><span class="r">{m.open_locked_nothing()}</span>
		</div>
		<h2 class="h1">{m.open_locked_head()}</h2>
		<div class="cell">
			<FileCell name={file.name} meta={m.open_locked_meta({ size: size(file.bytes) })} />
		</div>
		<div class="fld">
			<label for="file-password">{m.open_locked_password()}</label>
			<input
				id="file-password"
				name="password"
				type="password"
				autocomplete="off"
				required
				maxlength="1000"
				aria-describedby="file-password-says"
				aria-invalid={wrong}
				readonly={trying}
				bind:value={word}
				bind:this={field}
			/>
		</div>
		<div id="file-password-says" role="status">
			{#if wrong}<div class="note says">{m.open_locked_wrong()}</div>{/if}
			{#if trying}<div class="note says">{m.open_locked_reading()}</div>{/if}
			<div class="note">{m.open_locked_reset()}</div>
		</div>
	</section>
	<div class="confirm">
		<div class="sum"></div>
		<a class="c" href={resolve('/import')}>{m.open_cancel()}</a>
		<button type="submit" class="c go" disabled={trying || word === ''}>{m.open_locked_go()}</button
		>
	</div>
</form>

<style>
	.locked {
		flex: 1;
		display: flex;
		flex-direction: column;
	}
	.h1 {
		margin: 0;
		font: 500 34px/1.2 var(--font-sans);
	}
	.cell {
		margin-top: 16px;
		max-width: 680px;
	}
	.fld {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 18px;
		max-width: 680px;
	}
	.fld label {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.fld input {
		box-sizing: border-box;
		width: 100%;
		height: 48px;
		padding: 0 14px;
		border: 1px solid var(--line-2);
		border-radius: 0;
		background: transparent;
		color: var(--text-1);
		font: 400 15px var(--font-mono);
		letter-spacing: 0.2em;
	}
	.fld input:focus {
		border-color: var(--text-1);
		outline: none;
	}
	.note.says {
		color: var(--text-1);
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	@media (max-width: 599px) {
		.h1 {
			font-size: 24px;
		}
		.confirm .sum {
			display: none;
		}
	}
</style>
