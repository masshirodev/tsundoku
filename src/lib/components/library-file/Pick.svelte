<script lang="ts">
	/**
	 * A choice as a whole row: a switch on its right, or one of several with its
	 * ring on the left (boards C2 and C3b). The row is the button, so a finger has
	 * all of it; its name is the choice alone and its line is said after it.
	 */
	let {
		name,
		meta,
		on,
		as,
		onpress
	}: {
		name: string;
		meta: string;
		on: boolean;
		as: 'switch' | 'radio';
		onpress: () => void;
	} = $props();
	const id = $props.id();
</script>

<button
	type="button"
	class="r"
	class:sel={as === 'radio' && on}
	role={as}
	aria-checked={on}
	aria-labelledby="{id}-a"
	aria-describedby="{id}-b"
	onclick={onpress}
>
	{#if as === 'radio'}<span class="gl" class:ok={on} aria-hidden="true">{on ? '●' : '○'}</span>{/if}
	<span class="tx">
		<span class="a" id="{id}-a">{name}</span>
		<span class="b" id="{id}-b">{meta}</span>
	</span>
	{#if as === 'switch'}<span class="sx"><span class="sw" class:on></span></span>{/if}
</button>

<style>
	.r {
		display: flex;
		align-items: stretch;
		width: 100%;
		min-height: 64px;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: none;
		color: var(--text-1);
		text-align: left;
		cursor: pointer;
	}
	.r.sel {
		background: var(--accent-select);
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
	.tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 12px 20px;
	}
	.a {
		font: 500 16px/1.3 var(--font-sans);
	}
	.b {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	.sx {
		display: flex;
		align-items: center;
		padding: 0 20px;
		border-left: var(--hairline);
	}
	.sw {
		position: relative;
		flex-shrink: 0;
		box-sizing: border-box;
		width: 52px;
		height: 28px;
		border: 1px solid var(--line-2);
	}
	.sw::after {
		content: '';
		position: absolute;
		top: 3px;
		left: 3px;
		width: 20px;
		height: 20px;
		background: var(--text-2);
		transition: left var(--motion-fast) var(--ease);
	}
	.sw.on {
		background: var(--accent);
		border-color: var(--accent);
	}
	.sw.on::after {
		left: 27px;
		background: var(--on-accent);
	}
	@media (max-width: 599px) {
		.r {
			min-height: 56px;
		}
		.gl {
			width: 44px;
		}
		.tx {
			padding: 10px 12px;
		}
		.a {
			font-size: 15px;
		}
		.b {
			font-size: 12px;
		}
		.sx {
			padding: 0 12px;
		}
	}
</style>
