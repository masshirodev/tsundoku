<script lang="ts">
	import { onMount } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { backLink } from '$lib/back';
	import SectionLabel from '$lib/components/chrome/SectionLabel.svelte';
	import BrowseCloud from '$lib/components/web/BrowseCloud.svelte';
	import { share } from '$lib/web/folder';
	import { size } from '$lib/web/folder-view';
	import { readKept, type CloudKept } from '$lib/web/cloud/kept';
	import { pickSummary, type PickSummary } from '$lib/web/cloud/drive';
	import {
		bringIn,
		copyCloud,
		dropPick,
		keepPicks,
		openPicker,
		pageToken,
		scanCloud,
		signIn,
		signOut
	} from '$lib/web/cloud/page';
	import { SignInError } from '$lib/web/cloud/oauth';
	import { PICKS, SERVICE_NAME, type CloudService } from '$lib/web/cloud/services';
	import { cloud, refreshCloud } from '$lib/web/cloud/state.svelte';
	import { browseTotal, copyFits, defaultWay, upperName } from '$lib/web/cloud/view';
	import type { CloudWay } from '$lib/web/cloud/kept';

	/**
	 * A cloud service's screen (handoff `web-edition-cloud`, Drive-Pick,
	 * Drive-Back, Browse-Dropbox, Browse-OneDrive, Choice-Phone): picking what
	 * to read, then how to keep it, then READ. Google Drive picks in Google's
	 * own picker (owner's answer 1); Dropbox and OneDrive browse in
	 * tsundoku's look (answer 2, BrowseCloud.svelte). Either way the choice
	 * of COPY IN or READ FROM THE CLOUD is made once here (answer 3).
	 */
	let { data } = $props();
	const service = $derived(data.service as CloudService);

	let kept = $state<CloudKept | null>(null);
	let quota = $state<{ quota: number; usage: number } | null>(null);
	let way = $state<CloudWay | null>(null);
	let busy = $state(false);
	let failed = $state('');
	let touch = $state(false);

	onMount(() => {
		touch = matchMedia('(pointer: coarse) and (hover: none)').matches;
		void load();
		void share().then((s) => (quota = s));
	});

	async function load() {
		kept = await readKept(service);
	}

	const summary = $derived<PickSummary | null>(
		kept && service === 'drive' ? pickSummary(kept.picks, kept.names) : null
	);
	let browsed = $state({
		files: 0,
		bytes: 0,
		folders: 0,
		loose: 0,
		names: [] as string[],
		listing: false
	});
	/** What READ brings in: the files and their bytes, by the service's own way of choosing. */
	const total = $derived(
		service === 'drive'
			? { files: summary?.files ?? 0, bytes: summary?.bytes ?? 0 }
			: { files: browsed.files, bytes: browsed.bytes }
	);
	const fits = $derived(copyFits(total.bytes, quota));
	const chosenWay = $derived<CloudWay>(
		way ?? (fits ? defaultWay(touch, total.bytes, quota) : 'cloud')
	);
	const signedIn = $derived(!!kept?.token);

	/** OPEN GOOGLE'S PICKER →, ADD MORE, SELECT ITS FILES →: Google's window over this tab. */
	async function pick() {
		failed = '';
		busy = true;
		try {
			let token: string;
			try {
				token = await pageToken('drive');
			} catch (e) {
				if (!(e instanceof SignInError)) throw e;
				// An hour gone: renewed by this tap, without asking when Google can.
				const r = await signIn('drive', { quiet: true, hint: kept?.account || undefined });
				if (!r.ok) {
					cloud.asking = 'drive';
					return;
				}
				token = await pageToken('drive');
			}
			const answer = await openPicker(token);
			if (answer.action === 'picked') kept = await keepPicks(answer);
		} catch (e) {
			failed = String((e as Error)?.message ?? e).toUpperCase();
		} finally {
			busy = false;
		}
	}

	/** READ THE N FILES →: the files become the service's folder, the scan starts, a copy too when chosen. */
	async function read() {
		failed = '';
		busy = true;
		try {
			if (!(await bringIn(service, chosenWay))) {
				failed = m.cloud_read_failed();
				return;
			}
			const r = await scanCloud(service);
			if (!r.started) {
				failed = r.message ?? m.cloud_read_failed();
				return;
			}
			if (chosenWay === 'copy') await copyCloud(service);
			await refreshCloud();
			await goto(resolve('/'));
			await invalidateAll();
		} finally {
			busy = false;
		}
	}

	async function out() {
		await signOut(service);
		await refreshCloud();
		await goto(resolve('/settings'));
	}
</script>

<svelte:head><title>{SERVICE_NAME[service]}</title></svelte:head>

<div class="cloud-page" data-cloud-page={service}>
	<header class="bar">
		<a class="back" href={resolve('/start')} use:backLink={{ back: m.name_back() }}
			><span class="arrow">←</span><span data-back-word>{m.name_get_started()}</span></a
		>
		<div class="who">
			{upperName(service)}{kept?.account ? ` · ${kept.account.toUpperCase()}` : ''}
		</div>
		{#if signedIn}<button type="button" class="out" onclick={out}>{m.cloud_sign_out()}</button>{/if}
	</header>

	<main class="body">
		{#if kept && !signedIn}
			<SectionLabel index={1} text={m.cloud_not_signed_in()} />
			<div class="pad">
				<p>{m.cloud_not_signed_in_p({ name: SERVICE_NAME[service] })}</p>
			</div>
		{:else if kept && PICKS[service] === 'browse'}
			<!-- Browse-Dropbox, Browse-OneDrive: the service's folders in tsundoku's look. -->
			<BrowseCloud {service} {kept} onchange={(b) => (browsed = b)} />
		{:else if summary && summary.groups.length === 0 && summary.empty.length === 0}
			<!-- Drive-Pick: what to do in Google's picker, said before it opens. -->
			<SectionLabel index={1} text={m.cloud_pick_label()} />
			<div class="pad intro" data-drive-pick>
				<h2>{m.cloud_pick_h()}</h2>
				<p>{m.cloud_pick_p_a()} <b>{m.cloud_pick_p_b()}</b>{m.cloud_pick_p_c()}</p>
				<ol class="steps">
					<li>
						<span class="n">1</span><span class="tx"
							><span class="a">{m.cloud_pick_1()}</span><span class="k">{m.cloud_pick_1_k()}</span
							></span
						>
					</li>
					<li>
						<span class="n">2</span><span class="tx"
							><span class="a">{m.cloud_pick_2()}</span><span class="k">{m.cloud_pick_2_k()}</span
							></span
						>
					</li>
					<li>
						<span class="n">3</span><span class="tx"
							><span class="a">{m.cloud_pick_3()}</span><span class="k">{m.cloud_pick_3_k()}</span
							></span
						>
					</li>
					<li class="more">
						<span class="n">+</span><span class="tx"
							><span class="a">{m.cloud_pick_more()}</span><span class="k"
								>{m.cloud_pick_more_k()}</span
							></span
						>
					</li>
				</ol>
				<div class="k">{m.cloud_pick_formats()}</div>
				<div class="k">{m.cloud_pick_why()}</div>
			</div>
		{:else if summary}
			<!-- Drive-Back: what came in, by folder. -->
			<SectionLabel index={1} text={m.cloud_picked_label()}>
				{#snippet right()}{m.cloud_picked_total({
						count: summary.files,
						n: num(summary.files),
						size: size(summary.bytes)
					})}{/snippet}
			</SectionLabel>
			<div class="pad">
				<div class="rows" data-drive-picked>
					{#each summary.groups as g (g.folder ?? '')}
						<div class="row">
							<div class="tx">
								<div class="a">{g.folder ?? m.cloud_loose_files()}</div>
								<div class="k">
									{g.folder
										? m.cloud_group_folder({ count: g.files, n: num(g.files), size: size(g.bytes) })
										: m.cloud_group_loose({
												// CBZ and EPUB always, as the line always said them; the rest when picked.
												files: ['CBZ', 'CBR', '7Z', 'CBT', 'PDF', 'EPUB']
													.filter((w) => w === 'CBZ' || w === 'EPUB' || g.formats[w])
													.map((w) => `${num(g.formats[w] ?? 0)} ${w}`)
													.join(' · '),
												size: size(g.bytes)
											})}
								</div>
							</div>
						</div>
					{/each}
					{#each summary.empty as e (e.id)}
						<div class="row" data-drive-empty>
							<div class="tx">
								<div class="a">{e.name}</div>
								<div class="k">{m.cloud_group_empty()}</div>
							</div>
							<button
								type="button"
								class="cell"
								disabled={busy}
								onclick={async () => {
									kept = await dropPick(e.id);
									await pick();
								}}>{m.cloud_select_files()}</button
							>
						</div>
					{/each}
				</div>
				{#if Object.keys(summary.notRead).length > 0}
					<div class="k note">
						{m.cloud_picked_not_read({
							list: Object.entries(summary.notRead)
								.map(([why, n]) => `${num(n ?? 0)} ${why.toUpperCase()}`)
								.join(' · ')
						})}
					</div>
				{/if}
			</div>
		{/if}

		{#if signedIn && total.files > 0}
			<SectionLabel index={2} text={m.cloud_keep_label()} top={32}>
				{#snippet right()}{m.cloud_keep_right()}{/snippet}
			</SectionLabel>
			<div class="pad">
				<div class="rows" role="radiogroup" aria-label={m.cloud_keep_label()}>
					<div class="row choice" class:off={!fits}>
						<button
							type="button"
							class="check"
							role="radio"
							aria-checked={chosenWay === 'copy'}
							disabled={!fits}
							onclick={() => (way = 'copy')}
							data-way="copy"
							><span class="box" class:on={chosenWay === 'copy'}
								>{chosenWay === 'copy' ? '✓' : ''}</span
							></button
						>
						<div class="tx">
							<div class="a">
								{touch ? m.cloud_way_copy_device() : m.cloud_way_copy()}{defaultWay(
									touch,
									total.bytes,
									quota
								) === 'copy'
									? m.cloud_way_default()
									: ''}
							</div>
							<div class="k">
								{quota
									? m.cloud_way_copy_share({
											size: size(total.bytes),
											quota: size(quota.quota),
											free: size(Math.max(0, quota.quota - quota.usage - total.bytes))
										})
									: m.folder_share_unknown()}
							</div>
							<div class="k">{m.cloud_way_copy_k()}</div>
						</div>
					</div>
					<div class="row choice">
						<button
							type="button"
							class="check"
							role="radio"
							aria-checked={chosenWay === 'cloud'}
							onclick={() => (way = 'cloud')}
							data-way="cloud"
							><span class="box" class:on={chosenWay === 'cloud'}
								>{chosenWay === 'cloud' ? '✓' : ''}</span
							></button
						>
						<div class="tx">
							<div class="a">
								{m.cloud_way_cloud({ name: SERVICE_NAME[service] })}{defaultWay(
									touch,
									total.bytes,
									quota
								) === 'cloud'
									? m.cloud_way_default()
									: ''}
							</div>
							<div class="k">{m.cloud_way_cloud_k()}</div>
							<div class="k">{m.cloud_way_cloud_k2()}</div>
						</div>
					</div>
				</div>
				<div class="k note">{m.cloud_way_note()}</div>
			</div>
		{/if}
		{#if failed}<div class="pad k failed" role="status">{failed}</div>{/if}
	</main>

	{#if signedIn && PICKS[service] === 'browse'}
		<!-- The bar pinned at the foot: the total, what it is, and the one primary action. -->
		<footer class="foot browse" data-browse-foot>
			<div class="sum">
				<div class="t">
					{browseTotal(browsed.folders, browsed.loose, browsed.bytes)}
				</div>
				{#if browsed.names.length > 0}<div class="k names">
						{browsed.names.map((n) => n.toUpperCase()).join(' · ')}
					</div>{/if}
			</div>
			<button
				type="button"
				class="go"
				disabled={busy || browsed.listing || total.files === 0}
				onclick={read}
				data-cloud-read
				>{m.cloud_read_them({
					count: browsed.folders + browsed.loose,
					n: num(browsed.folders + browsed.loose)
				})}</button
			>
		</footer>
	{:else if signedIn}
		<footer class="foot">
			{#if service === 'drive' && total.files === 0}
				<button type="button" class="go" disabled={busy} onclick={pick} data-open-picker
					>{m.cloud_open_picker()}</button
				>
			{:else}
				{#if service === 'drive'}
					<button type="button" disabled={busy} onclick={pick} data-open-picker
						>{m.cloud_add_more()}</button
					>
				{/if}
				<button
					type="button"
					class="go"
					disabled={busy || total.files === 0}
					onclick={read}
					data-cloud-read>{m.cloud_read_files({ count: total.files, n: num(total.files) })}</button
				>
			{/if}
		</footer>
	{:else if kept}
		<footer class="foot">
			<button type="button" class="go" onclick={() => (cloud.asking = service)}
				>{m.cloud_sign_in()}</button
			>
		</footer>
	{/if}
</div>

<style>
	/*
	 * The frame (Drive-Pick, Drive-Back): a 72px bar, the body, a 60px foot
	 * pinned. A failed save's band takes its room off the frame's foot, so on a
	 * short page the foot ends on the band rather than under it, with no scroll
	 * (border-box: the padding comes out of the 100dvh), and on a long one the
	 * body's last row scrolls clear of the lifted foot (doc/WAITING.md, "The
	 * stack covers nothing").
	 */
	.cloud-page {
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
		padding-bottom: var(--save-band-h, 0px);
	}
	.bar {
		flex-shrink: 0;
		display: flex;
		height: 72px;
		border-bottom: 1px solid var(--line-1);
	}
	.back {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 24px;
		border-right: 1px solid var(--line-1);
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
		text-decoration: none;
	}
	.arrow {
		font-size: 17px;
	}
	.who {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		padding: 0 18px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
	}
	.out {
		display: flex;
		align-items: center;
		padding: 0 24px;
		border: 0;
		border-left: 1px solid var(--line-1);
		background: transparent;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.body {
		flex: 1;
		max-width: 980px;
		width: 100%;
	}
	.pad {
		padding: 0 24px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.intro h2 {
		margin: 0;
		font: 500 22px/1.3 var(--font-sans);
	}
	.intro p {
		margin: 0;
		max-width: 62ch;
		color: var(--text-prose);
	}
	.steps {
		list-style: none;
		margin: 0;
		padding: 0;
		border: 1px solid var(--line-1);
	}
	.steps li {
		display: flex;
		align-items: stretch;
		min-height: 60px;
	}
	.steps li + li {
		border-top: 1px solid var(--line-1);
	}
	.steps .n {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: 1px solid var(--line-1);
		font: 500 14px/1 var(--font-mono);
	}
	.rows {
		border: 1px solid var(--line-1);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 60px;
	}
	.row + .row {
		border-top: 1px solid var(--line-1);
	}
	.row.choice {
		min-height: 64px;
	}
	.row.off .a {
		color: var(--text-2);
	}
	.tx {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 12px 16px;
	}
	.a {
		font: 500 16px/1.35 var(--font-sans);
		color: var(--text-1);
	}
	.k {
		font: 400 13px/1.4 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.note {
		font-size: 12px;
		line-height: 1.45;
	}
	.failed {
		color: var(--text-1);
		margin-top: 12px;
	}
	.cell {
		flex-shrink: 0;
		border: 0;
		border-left: 1px solid var(--line-1);
		padding: 0 20px;
		background: transparent;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.check {
		width: 56px;
		flex-shrink: 0;
		border: 0;
		border-right: 1px solid var(--line-1);
		background: transparent;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
	}
	.box {
		width: 22px;
		height: 22px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line-2);
		font: 500 14px/1 var(--font-mono);
	}
	.box.on {
		border: 0;
		background: var(--accent);
		color: var(--on-accent);
	}
	.foot {
		position: sticky;
		bottom: var(--save-band-h, 0px);
		display: flex;
		border-top: var(--rule-strong);
		background: var(--surface-page);
	}
	.foot button {
		flex: 1;
		height: 60px;
		border: 0;
		background: transparent;
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.foot button + button {
		border-left: 1px solid var(--line-1);
	}
	.foot button.go {
		background: var(--accent);
		color: var(--on-accent);
	}
	.foot button:disabled {
		opacity: 0.5;
	}
	/* Browse-Dropbox-Tablet: 72px, the total on the left, READ THEM → on the right. */
	.foot.browse {
		height: 72px;
		align-items: stretch;
	}
	.foot.browse .sum {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 0 24px;
	}
	.foot.browse .t {
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-1);
	}
	.foot.browse .names {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.foot.browse button {
		flex: none;
		height: auto;
		padding: 0 32px;
		border-left: 1px solid var(--line-1);
	}
	@media (max-width: 600px) {
		.back,
		.out {
			padding: 0 16px;
		}
		.bar {
			height: 60px;
		}
		.foot.browse {
			height: 64px;
		}
		.foot.browse .sum {
			padding: 0 16px;
			gap: 2px;
		}
		.foot.browse .names {
			font-size: 12px;
		}
		.foot.browse button {
			padding: 0 22px;
		}
		.pad {
			padding: 0 16px;
		}
	}
</style>
