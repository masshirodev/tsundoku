<script lang="ts">
	import BackToTop from '$lib/components/chrome/BackToTop.svelte';
	import { untrack } from 'svelte';
	import { refreshUnlessLeaving } from '$lib/refresh';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import { clock, dayMonth, n, refusalLines, sizeWords } from '$lib/import/backup-preview';
	import { FILE_LABEL } from '$lib/library-file/name';
	import type { LogEntry } from '$lib/server/import/log';
	import HiddenFold from '../HiddenFold.svelte';
	import { follow } from '$lib/components/library-file/follow';
	import LeftList from '$lib/components/library-file/LeftList.svelte';
	import UndoOpen from '$lib/components/library-file/UndoOpen.svelte';
	import { Installing } from '$lib/components/library-file/install.svelte';
	import { refusedWords } from '$lib/components/library-file/refused';
	import { atTime, line, savedWhere, series, size, when } from '$lib/components/library-file/words';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import { editionHere } from '$lib/web/room';

	/**
	 * The IMPORT LOG: every import of a backup and every scan, newest first,
	 * one running or waiting at the top with its bar. Counts follow reveal (the
	 * server counts through `series`), and what reveal leaves out is counted
	 * apart, in `HiddenFold`. An entry opens in place; a running one asks again
	 * every second.
	 */
	let { data } = $props();
	// `?open=backup:<id>` (or `scan:<id>`) opens that entry on arrival: GET
	// STARTED's 03, done by an import, links its entry here.
	// `?job=<scan job id>` opens the entry of that job, a
	// scan's or a backup's, which is all the library's band knows of it.
	const job = Number(page.url.searchParams.get('job'));
	// Read once, on arrival: later polls must not reopen what was closed.
	const ofJob = untrack(() =>
		data.entries.find((e) =>
			e.kind === 'scan' ? e.id === job : e.jobId !== null && e.jobId === job
		)
	);
	let open = $state<string | null>(
		page.url.searchParams.get('open') ?? (ofJob ? `${ofJob.kind}:${ofJob.id}` : null)
	);
	const key = (e: LogEntry) => `${e.kind}:${e.id}`;

	const WEEK = 7 * 24 * 60 * 60 * 1000;
	const recent = $derived(data.entries.filter((e) => e.at >= data.now - WEEK || live(e)));
	const earlier = $derived(data.entries.filter((e) => !(e.at >= data.now - WEEK || live(e))));

	function live(e: LogEntry): boolean {
		return e.kind === 'scan' ? e.running : e.state === 'running' || e.state === 'waiting';
	}

	$effect(() => {
		if (!data.entries.some(live)) return;
		return follow(refreshUnlessLeaving, 1000);
	});

	const appName = (app: string) => (app ? `${app.toUpperCase()} BACKUP` : 'A FILE');
	const fromWords = {
		desktop: 'FROM THIS DESKTOP',
		tablet: 'FROM A TABLET',
		phone: 'FROM A PHONE'
	};

	type FileEntry = Extract<LogEntry, { kind: 'file' }>;
	/** A library file's entry: `LIBRARY FILE · 212 SERIES`, never a backup. */
	function fileHead(e: FileEntry): { a: string; b: string; ruled: boolean } {
		const of = line(e.file.name, size(e.file.bytes), e.origin && fromOf(e.origin));
		if (e.state === 'refused')
			return {
				a: `${FILE_LABEL} · NOT READ`,
				b: line(of, when(e.at, true), m.refused_nothing()),
				ruled: true
			};
		if (e.state === 'waiting')
			return { a: `${FILE_LABEL} · WAITING`, b: 'STARTS WHEN THE RUNNING SCAN ENDS', ruled: false };
		if (e.state === 'running')
			return {
				a: `${FILE_LABEL} · ${m.open_opening()}`,
				b: m.open_band_of({ n: num(e.done), total: num(e.of) }),
				ruled: false
			};
		if (e.undone)
			return {
				a: `${FILE_LABEL} · ${m.open_undone_log({ when: atTime(e.undone.at) })}`,
				b: line(e.file.name, m.open_undone_log_meta({ when: when(e.undone.to, true) })),
				ruled: false
			};
		if (e.state === 'failed')
			return {
				a: `${FILE_LABEL} · STOPPED`,
				b: line(of, when(e.at, true), m.refused_nothing()),
				ruled: true
			};
		const left = e.left.filter((r) => !r.done).length;
		return {
			a: line(
				FILE_LABEL,
				series(e.series),
				// Into an empty library every one is new, which needs no saying.
				e.fresh < e.series && m.merge_log_new({ n: num(e.fresh) }),
				e.moved > 0 && m.merge_log_moved({ n: num(e.moved) })
			),
			b: line(of, when(e.at, true), left > 0 && `${num(left)} LEFT TO DO`),
			ruled: false
		};
	}
	const fromOf = (origin: string) => fromWords[origin as keyof typeof fromWords] ?? '';
	const installing = new Installing();
	function stopped(e: FileEntry): string {
		if (e.refusal) {
			const r = refusedWords(e.refusal, e.file, editionHere(), data.version);
			return line(r.a, r.b, r.c);
		}
		return line(
			e.failure === 'no-room'
				? m.refused_room_ran_out()
				: e.failure === 'changed'
					? m.stopped_changed()
					: e.failure === 'error' && m.stopped_error(),
			e.of > 0 && m.stopped_at({ n: num(e.done), total: num(e.of) })
		);
	}

	/** How many Works its folds took a series out of, when any. */
	const droppedWords = (e: Exclude<LogEntry, FileEntry>) =>
		e.dropped.length
			? ` · ${n(e.dropped.length)} ${e.dropped.length === 1 ? 'WORK' : 'WORKS'} DROPPED`
			: '';

	function head(e: LogEntry): { a: string; b: string; ruled: boolean } {
		if (e.kind === 'file') return fileHead(e);
		const when = `${dayMonth(e.at)}, ${clock(e.at)}`;
		if (e.kind === 'scan') {
			if (e.running)
				return {
					a: `SCAN · ${e.label || 'THE LIBRARY FOLDER'}`,
					b: `RUNNING · ${Math.floor(e.progress * 100)}%`,
					ruled: false
				};
			return {
				a: `SCAN · ${n(e.series)} SERIES`,
				b: `${when} · ${e.label || 'THE LIBRARY FOLDER'}${e.failedFiles ? ` · ${n(e.failedFiles)} ${e.failedFiles === 1 ? 'FILE' : 'FILES'} FAILED` : ''}${droppedWords(e)}`,
				ruled: false
			};
		}
		if (e.state === 'refused')
			return {
				a: `${appName(e.app)} · NOT READ`,
				b: `${when} · ${refusalLines(e.refusal).a} · NOTHING CHANGED`,
				ruled: true
			};
		if (e.state === 'waiting')
			return {
				a: `${appName(e.app)} · WAITING`,
				b: 'STARTS WHEN THE RUNNING SCAN ENDS',
				ruled: false
			};
		if (e.state === 'running')
			return {
				a: `${appName(e.app)} · IMPORTING`,
				b: `${n(e.seriesDone)} OF ${n(e.seriesTotal)} SERIES`,
				ruled: false
			};
		const parts = [
			when,
			`${n(e.counts.fresh)} NEW`,
			e.counts.merged ? `${n(e.counts.merged)} MERGED` : '',
			e.counts.noSource ? `${n(e.counts.noSource)} WITHOUT A SOURCE` : '',
			e.state === 'failed' ? 'STOPPED' : ''
		].filter(Boolean);
		return {
			a: `${appName(e.app)} · ${n(e.counts.fresh + e.counts.merged)} SERIES`,
			b: parts.join(' · ') + droppedWords(e),
			ruled: e.state === 'failed'
		};
	}
</script>

<!--
	The Works a job's folds took a series out of (doc/IMPORT-BACKUP.md, "The
	log"), drawn as REFUSED is: one line each, the Work a link while it still
	exists (the server checks its id with its created_at).
-->
{#snippet droppedRows(dropped: Exclude<LogEntry, FileEntry>['dropped'])}
	{#if dropped.length}
		<div class="kv">
			<div class="k">WORKS</div>
			<div class="dropped">
				{#each dropped as d, i (i)}
					<div>
						{#if d.workId !== null}
							<a href={resolve('/work/[id]', { id: String(d.workId) })}>{d.line}</a>
						{:else}
							{d.line}
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

<svelte:head><title>Import log · tsundoku</title></svelte:head>

<TopBar label="Import log">
	{#snippet middle()}
		<div class="bar-title">
			<h1 class="t">IMPORT LOG</h1>
			<div class="s">EVERY IMPORT AND SCAN, NEWEST FIRST</div>
		</div>
	{/snippet}
	{#snippet right()}
		<a class="cellx" href={resolve('/import')}>{m.start_file_go()}</a>
	{/snippet}
</TopBar>

<section class="pg" aria-label="Import log">
	{#if data.entries.length === 0}
		<div class="lab first"><span>NOTHING YET</span></div>
		<p class="prose">
			No file has come in and no scan has run. <b>OPEN A FILE</b> takes a library saved by another tsundoku,
			or a backup from a phone's app; RESCAN reads the library folder.
		</p>
	{/if}
	{#each [{ t: '01 — THIS WEEK', list: recent, first: true }, { t: recent.length ? '02 — EARLIER' : '01 — EARLIER', list: earlier, first: recent.length === 0 }] as group (group.t)}
		{#if group.list.length > 0}
			<div class="lab" class:first={group.first}>
				<span>{group.t}</span><span class="r">{n(group.list.length)}</span>
			</div>
			<div class="blk">
				{#each group.list as e (key(e))}
					{@const h = head(e)}
					{@const isOpen = open === key(e)}
					<div class="entry">
						<div class="r" class:ruled={h.ruled}>
							<div class="tx">
								<div class="am">{h.a}</div>
								<div class="b">{h.b}</div>
							</div>
							{#if e.kind === 'file' && e.undo}<div class="undo wide">
									<UndoOpen id={e.id} sheet={null} />
								</div>{/if}
							<button
								type="button"
								class="ac"
								class:inv={isOpen}
								aria-expanded={isOpen}
								onclick={() => (open = isOpen ? null : key(e))}
								>{isOpen ? 'CLOSE ↑' : 'OPEN ↓'}</button
							>
						</div>
						{#if live(e)}
							<div class="prog">
								<i
									style:width="{e.kind === 'scan'
										? Math.floor(e.progress * 100)
										: e.kind === 'file'
											? e.of > 0
												? Math.floor((e.done / e.of) * 100)
												: 0
											: e.seriesTotal > 0
												? Math.floor((e.seriesDone / e.seriesTotal) * 100)
												: 0}%"
								></i>
							</div>
						{/if}
						{#if isOpen}
							<div class="detail">
								{#if e.kind === 'file'}
									<div class="kv">
										<div class="k">FILE</div>
										<div>{line(e.file.name, size(e.file.bytes), savedWhere(e.file.from))}</div>
									</div>
									{#if e.refusal || e.failure}
										<div class="kv">
											<div class="k">WHY</div>
											<div>{stopped(e)}</div>
										</div>
									{/if}
									{#if e.left.length > 0}
										<div class="k">
											{line(
												m.open_left(),
												m.open_left_done({
													n: num(e.left.filter((r) => r.done).length),
													total: num(e.left.length)
												})
											)}
										</div>
										<LeftList
											rows={e.left}
											{installing}
											oninstall={(pkgs) => installing.install(pkgs)}
										/>
									{/if}
									{#if e.undo}<div class="note">
											{m.open_undo_until({ when: when(e.undo.until) })}
										</div>{/if}
									{#if e.state !== 'refused'}
										<div class="go">
											<a class="btn" href={resolve('/import/[id]', { id: String(e.id) })}
												>THE FULL RESULT →</a
											>
											{#if e.undo}<div class="undo narrow">
													<UndoOpen id={e.id} sheet={null} />
												</div>{/if}
										</div>
									{/if}
								{:else if e.kind === 'backup'}
									<div class="kv">
										<div class="k">FILE</div>
										<div>
											{e.fileName} · {sizeWords(e.fileBytes)}{e.origin
												? ` · ${fromWords[e.origin as keyof typeof fromWords] ?? ''}`
												: ''}
										</div>
									</div>
									{#if e.state === 'refused'}
										<div class="kv">
											<div class="k">WHY</div>
											<div>{e.refusal}</div>
										</div>
									{/if}
									{#if e.outcome.noSource?.length}
										<div class="kv">
											<!-- An LNReader file's sources are plugins. -->
											<div class="k">
												{e.app === 'lnreader' ? m.import_log_plugins() : 'EXTENSIONS'}
											</div>
											<div>
												NONE INSTALLED FOR {e.outcome.noSource
													.map((x) => x.name)
													.join(', ')
													.toUpperCase()}
											</div>
										</div>
									{/if}
									{#if e.outcome.shelves?.length || e.outcome.leftOut?.length}
										<div class="kv">
											<div class="k">SHELVES</div>
											<div>
												<!-- Parts joined, so no shelf left after the filter leaves no leading separator. -->
												{[
													...(e.outcome.shelves ?? []),
													...(e.outcome.leftOut?.length
														? [`${e.outcome.leftOut.join(', ')} LEFT OUT`]
														: [])
												]
													.join(' · ')
													.toUpperCase()}
											</div>
										</div>
									{/if}
									{#if e.outcome.refused?.length}
										<div class="kv">
											<div class="k">REFUSED</div>
											<div>
												{n(e.outcome.refused.length)} DAMAGED · {e.outcome.refused
													.map((t) => t || 'untitled')
													.join(', ')}
											</div>
										</div>
									{/if}
									{@render droppedRows(e.dropped)}
									{#if e.hidden}<HiddenFold hidden={e.hidden} />{/if}
									{#if e.state !== 'refused'}
										<div class="go">
											<a class="btn" href={resolve('/import/[id]', { id: String(e.id) })}
												>THE FULL RESULT →</a
											>
										</div>
									{/if}
								{:else}
									<div class="kv">
										<div class="k">READ</div>
										<div>{e.label || 'THE LIBRARY FOLDER'}</div>
									</div>
									<div class="kv">
										<div class="k">BROUGHT</div>
										<div>
											{n(e.series)} SERIES{e.failedFiles
												? ` · ${n(e.failedFiles)} ${e.failedFiles === 1 ? 'FILE' : 'FILES'} FAILED`
												: ''}
										</div>
									</div>
									{@render droppedRows(e.dropped)}
									{#if e.hidden}<HiddenFold hidden={e.hidden} />{/if}
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</div>
			{#if group.first}
				<div class="note">
					AN IMPORT RUNNING OR WAITING SITS AT THE TOP, WITH ITS BAR. COUNTS FOLLOW REVEAL.
				</div>
			{/if}
		{/if}
	{/each}
</section>

<BackToTop />

<style>
	.undo {
		display: flex;
	}
	.undo.narrow {
		display: none;
	}
	.undo.narrow :global(.ac) {
		height: 48px;
		padding: 0 20px;
		border: 1px solid var(--line-2);
		background: transparent;
		color: var(--text-1);
		font: 500 14px var(--font-mono);
		white-space: nowrap;
		cursor: pointer;
	}
	.detail {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 16px 20px 20px;
		border-top: var(--hairline);
		background: var(--surface-panel);
		font: 400 13px/1.45 var(--font-mono);
	}
	.kv {
		display: grid;
		grid-template-columns: 120px minmax(0, 1fr);
		gap: 12px;
		overflow-wrap: anywhere;
	}
	.dropped {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.dropped a {
		color: inherit;
		text-decoration: underline;
	}
	.go {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
	}
	@media (max-width: 599px) {
		.undo.wide {
			display: none;
		}
		.undo.narrow {
			display: flex;
		}
		.kv {
			grid-template-columns: minmax(0, 1fr);
			gap: 4px;
		}
	}
</style>
