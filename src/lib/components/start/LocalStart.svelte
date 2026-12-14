<script lang="ts">
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import { resolve } from '$app/paths';
	import ConnectServer from './ConnectServer.svelte';
	import { countLine, firstOpen, TRAIL, type StartView, type StepId } from '$lib/library/start';
	import { trail } from '$lib/start-trail.svelte';
	import { send } from '$lib/app/bridge';
	import { isTablet } from '$lib/app/servers';
	import { m } from '$lib/paraglide/messages';

	/**
	 * THIS PHONE's GET STARTED (doc/ONBOARDING.md, "This phone's own library";
	 * the handoff `android-local`, board 4): what LOCAL, the phone app's own
	 * library, shows while it is empty, and on /start. Two steps, a repository
	 * and then an extension; what reads and plays here; and the
	 * other way in, a computer's library, whose PAIR → opens the app's own
	 * pairing screens (#welcome) through the bridge.
	 *
	 * No SKIP and no folding: the design draws neither, and a phone that wants
	 * only a computer's library pairs one from the same screen.
	 */
	let { view }: { view: StartView } = $props();

	/** THIS PHONE or THIS TABLET, by the screen's short side, as LOCAL is named. */
	const tablet = isTablet();
	const open = $derived(firstOpen(view));

	/** Where a done step's quiet link goes, as on the computer's list. */
	const doneLink: Partial<Record<StepId, { label: () => string; href: string }>> = {
		repo: { label: m.start_done_link_repo, href: '/browse/extensions?tab=repos' },
		ext: { label: m.start_done_link_ext, href: '/browse' }
	};

	/** A step's link starts the way back on the screen it opens (StartTrail). */
	const go = (id: StepId) => () => trail.begin(id, []);

	/** PAIR →: the app's own first screen, which says this library stays. */
	const pair = () => send('welcome');
</script>

<section class="ls" aria-label={tablet ? m.local_start_label_tablet() : m.local_start_label()}>
	<div class="cols">
		<div class="col">
			<SectionLabel index={1} text={m.start_head_local()} top={18}>
				{#snippet right()}{countLine(view)}{/snippet}
			</SectionLabel>
			<div class="head">
				<h1>{tablet ? m.local_start_title_tablet() : m.local_start_title()}</h1>
				<p>{m.local_start_lede()}</p>
			</div>
			<div class="steps">
				{#each view.steps as s (s.id)}
					{@const isOpen = s.state === 'todo' && open === s.id}
					{@const done = doneLink[s.id]}
					<div class="step {s.state}" class:open={isOpen} data-step={s.id}>
						<div class="row">
							<div class="box"><div class="num">{s.state === 'done' ? '✓' : s.n}</div></div>
							<div class="text">
								<div class="title">{s.title}</div>
								<div class="meta">{s.meta}</div>
							</div>
							{#if s.state === 'done' && done}
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- fixed app paths -->
								<a class="quiet" href={done.href}>{done.label()}</a>
							{/if}
						</div>
						{#if isOpen}
							<div class="body">
								{#if s.id === 'repo'}
									<p>{m.local_repo_body()}</p>
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a fixed app path -->
									<a class="btn" href={TRAIL.repo!.href} onclick={go('repo')}>{m.local_repo_go()}</a
									>
								{:else}
									<p>{m.start_ext_body()}</p>
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a fixed app path -->
									<a class="btn" href={TRAIL.ext!.href} onclick={go('ext')}>{m.start_ext_go()}</a>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</div>
			<div class="reads">
				<div class="lab">{m.local_reads_label()}</div>
				<div class="cells">
					<div class="cell">
						<span>{m.local_reads_manga()}</span><span class="yes">{m.local_reads_read()}</span>
					</div>
					<div class="cell">
						<span>{m.local_reads_novels()}</span><span class="yes">{m.local_reads_read()}</span>
					</div>
					<div class="cell">
						<span>{m.local_reads_anime()}</span><span class="yes">{m.local_reads_plays()}</span>
					</div>
				</div>
			</div>
			<ConnectServer edition="local" />
		</div>
		<div class="col computer">
			<!-- A library saved in another tsundoku (doc/LIBRARY-FILE.md; board P3). -->
			<SectionLabel index={2} text={m.local_file_label()}>
				{#snippet right()}{m.local_computer_optional()}{/snippet}
			</SectionLabel>
			<div class="file">
				<div class="text">
					<div class="title">{m.local_file_name()}</div>
					<div class="meta">{m.local_file_meta()}</div>
				</div>
				<a class="go" href={resolve('/import')}>{m.local_file_go()}</a>
			</div>
			<SectionLabel index={3} text={m.local_computer_label()}>
				{#snippet right()}{m.local_computer_optional()}{/snippet}
			</SectionLabel>
			<button type="button" class="pair" data-press="fill" onclick={pair}>
				<span class="plus" aria-hidden="true">+</span>
				<span class="text">
					<span class="title">{m.local_pair_title()}</span>
					<span class="meta">{m.local_pair_meta()}</span>
				</span>
				<span class="go">{m.local_pair_go()}</span>
			</button>
			<div class="meta after">{m.local_pair_after()}</div>
		</div>
	</div>
</section>

<style>
	/* The handoff's Local-Screen, state `empty`, transcribed. */
	.ls {
		padding-bottom: 24px;
		--ls-pad: 16px;
	}
	.cols {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		column-gap: 32px;
	}
	/* The second section sits under the first, 32 px down; side by side on a
	   landscape tablet, both start at the top. */
	.computer :global(.label) {
		padding-top: 32px;
	}
	.head {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px var(--ls-pad) 20px;
	}
	h1 {
		margin: 0;
		font: 500 22px/1.25 var(--font-sans);
	}
	.head p {
		margin: 0;
		max-width: 62ch;
		font: 400 15px/1.55 var(--font-sans);
		color: var(--text-prose);
	}
	.steps,
	.cells {
		margin: 0 var(--ls-pad);
		border: var(--hairline);
	}
	.step + .step {
		border-top: var(--hairline);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
	}
	.box {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.num {
		width: 32px;
		height: 32px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line-2);
		font: 500 14px var(--font-mono);
	}
	.open .num {
		border-color: var(--text-1);
	}
	.done .num {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--on-accent);
	}
	.blocked .row {
		opacity: 0.4;
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 14px 16px 14px 0;
	}
	.title {
		font: 500 17px/1.3 var(--font-sans);
	}
	.meta {
		font: 400 13px/1.45 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
		text-transform: uppercase;
	}
	.quiet {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 0 16px;
		border-left: var(--hairline);
		color: var(--text-2);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: none;
		white-space: nowrap;
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 0 16px 20px 56px;
	}
	.body p {
		margin: 0;
		font: 400 15px/1.55 var(--font-sans);
		color: var(--text-prose);
	}
	/* The screen's one primary action: the design system's 48 px primary button. */
	.btn {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		height: 48px;
		padding: 0 16px;
		background: var(--accent);
		border: 1px solid var(--accent);
		color: var(--on-accent);
		font: var(--type-control);
		text-decoration: none;
		white-space: nowrap;
	}
	.reads {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 20px var(--ls-pad) 0;
	}
	.reads .cells {
		margin: 0;
	}
	.lab {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.cell {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 13px 12px;
		font: 400 14px/1.4 var(--font-mono);
		letter-spacing: 0.02em;
	}
	.cell + .cell {
		border-top: var(--hairline);
	}
	.cell .yes {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--accent);
	}
	.file {
		display: flex;
		align-items: stretch;
		min-height: 72px;
		margin: 0 var(--ls-pad);
		border: var(--hairline);
	}
	.file .text {
		padding: 12px 14px;
	}
	.file .go {
		color: var(--accent);
		text-decoration: none;
	}
	.pair {
		all: unset;
		box-sizing: border-box;
		display: flex;
		align-items: stretch;
		min-height: 72px;
		margin: 0 var(--ls-pad);
		width: calc(100% - 2 * var(--ls-pad));
		border: var(--hairline);
		cursor: pointer;
	}
	.pair:focus-visible {
		box-shadow: var(--focus-ring);
	}
	.plus {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 18px var(--font-mono);
		color: var(--text-2);
	}
	.pair .text {
		padding: 12px 14px;
	}
	.go {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 0 16px;
		border-left: var(--hairline);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.after {
		padding: 12px var(--ls-pad) 0;
	}
	@media (min-width: 600px) {
		.ls {
			--ls-pad: 24px;
		}
	}
	@media (min-width: 600px) and (orientation: landscape) {
		.cols {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
		.computer > :global(.label:first-child) {
			padding-top: 18px;
		}
	}
</style>
