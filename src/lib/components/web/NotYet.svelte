<script module lang="ts">
	/** Where the self-hosted app is installed from (doc/WEBSITE.md): what every not-yet row links to. */
	export const SELF_HOSTED = 'https://tsundoku.masshiro.pro';
</script>

<script lang="ts">
	import { m } from '$lib/paraglide/messages';

	/**
	 * What this edition can't do and the self-hosted app can (handoff
	 * `web-edition-states`, NotYetDownload and PhoneNotYet): a fact with a
	 * link, in the panel's own row. Not an error, so nothing is ruled, banded or
	 * coloured: a dim label, the line, a quieter second line, and the link cell.
	 *
	 * The words are the screen's. Which kind it is for, and when, is asked
	 * where the row is drawn, never here, so one kind's row can go without the
	 * others. `what` names the row for a test or a style (`data-not-yet`), in
	 * no language, since the label is translated.
	 */
	let { what, label, line, sub }: { what: string; label: string; line: string; sub?: string } =
		$props();
</script>

<div class="not-yet" data-not-yet={what}>
	<div class="in">
		<span class="k">{label}</span>
		<span class="v">
			<span class="a">{line}</span>
			{#if sub}<span class="b">{sub}</span>{/if}
		</span>
		<a class="cl" href={SELF_HOSTED} target="_blank" rel="noopener noreferrer external"
			><span class="wide">{m.not_yet_link()}</span><span class="narrow"
				>{m.not_yet_link_short()}</span
			></a
		>
	</div>
</div>

<style>
	/* Transcribed from the design: its literals; colours are tokens. The short
	   link is the row's own width's to choose, not the screen's: the panel
	   beside a list is 440px on a desktop. */
	.not-yet {
		flex-shrink: 0;
		container-type: inline-size;
		border-bottom: var(--hairline);
	}
	.in {
		display: flex;
		align-items: stretch;
		min-height: 64px;
	}
	.k {
		width: var(--label-w, 120px);
		min-width: min-content;
		flex-shrink: 0;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		padding-left: var(--pad);
		border-right: var(--hairline);
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: var(--tracking-label);
		/* The design's 40%, on the word alone: the rule beside it is the row's. */
		color: color-mix(in srgb, var(--text-2) 40%, transparent);
	}
	.v {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 10px 20px;
		color: var(--text-2);
	}
	.a {
		font: 500 15px/1.3 var(--font-mono);
	}
	.b {
		font: 400 13px/1.3 var(--font-mono);
	}
	.cl {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 0 22px;
		border-left: var(--hairline);
		font: 400 13px var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		text-decoration: none;
	}
	.narrow {
		display: none;
	}
	@container (max-width: 599px) {
		.k {
			width: var(--label-w, 84px);
		}
		.v {
			padding: 10px 14px;
		}
		.cl {
			padding: 0 14px;
		}
		.wide {
			display: none;
		}
		.narrow {
			display: inline;
		}
	}
</style>
