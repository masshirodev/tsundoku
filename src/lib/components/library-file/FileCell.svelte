<script lang="ts">
	/** The file as a thing: `.TSU`, its name, and one line on it (board C2's `.file`). */
	let { name, meta }: { name: string; meta: string } = $props();
</script>

<div class="file">
	<div class="ext" aria-hidden="true">.TSU</div>
	<div class="nm">
		<div class="a">{name}</div>
		<div class="b">{meta}</div>
	</div>
</div>

<style>
	.file {
		display: flex;
		align-items: stretch;
		border: 1px solid var(--text-1);
	}
	.ext {
		width: 64px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		border-right: 1px solid var(--text-1);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.nm {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 5px;
		padding: 14px 18px;
	}
	.a {
		font: 500 15px/1.3 var(--font-mono);
		overflow-wrap: anywhere;
	}
	.b {
		font: 400 13px/1.4 var(--font-mono);
		color: var(--text-2);
	}
	@media (max-width: 599px) {
		.ext {
			width: 48px;
		}
		.a {
			font-size: 13px;
		}
		.b {
			font-size: 12px;
		}
	}
</style>
