<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, beforeNavigate, goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Band from '$lib/components/chrome/Band.svelte';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import { share } from '$lib/web/folder';
	import { size } from '$lib/web/folder-view';
	import {
		cancelSignIn,
		cloudNow,
		finishReturn,
		keepFile,
		keeping,
		showSignIn,
		signIn,
		undoCloudCopy,
		changeWay,
		type SignedIn
	} from '$lib/web/cloud/page';
	import { COMPANY, SERVICE_NAME, type CloudService } from '$lib/web/cloud/services';
	import { cloud, refreshCloud, serviceNow, settling } from '$lib/web/cloud/state.svelte';
	import { companyOf, downloadLine, lastsLine, upperName } from '$lib/web/cloud/view';

	/**
	 * The web edition's cloud storage, on every screen (doc/WEB-CLOUD.md):
	 * drawn by the layout in the web edition only, beside the folder's layer.
	 *
	 * - The sign-in sheet (SignIn-Tablet, SignIn-Phone): what the service will
	 *   see, before its window does. A computer opens a popup and this tab
	 *   waits behind it (Wait-Tablet); a phone goes by redirect and the answer
	 *   is taken up here when the tab comes back.
	 * - A sign-in that ended badly: refused, the popup blocked, failed (n7).
	 * - A copy into this browser: its progress, and the share running out.
	 * - The ▶ of a chapter in the cloud and not kept here (n5): downloaded and
	 *   kept first (Later-Open), or SIGN IN AGAIN asked when the sign-in ran out
	 *   and can't be renewed quietly (Later-SignIn), or the offline band. A
	 *   library that only browses never sees any of it.
	 */
	let { bands = true }: { bands?: boolean } = $props();

	let quota = $state<{ quota: number; usage: number } | null>(null);
	let online = $state(true);
	/** The service that didn't answer on the last ▶ or RESCAN (Err-Down). */
	let down = $state<CloudService | null>(null);

	type Hold = {
		to: URL;
		delta: number | null;
		whole: boolean;
		service: CloudService;
		id: string | null;
	};
	/** A ▶ held for its download (Later-Open). */
	let fetching = $state<(Hold & { done: number; total: number; failed: string }) | null>(null);
	/** A ▶ held for SIGN IN AGAIN (Later-SignIn). */
	let asking = $state<Hold | null>(null);
	let pass: string | null = null;

	const touch = () =>
		typeof matchMedia === 'function' && matchMedia('(pointer: coarse) and (hover: none)').matches;

	onMount(() => {
		online = navigator.onLine;
		const on = () => (online = true);
		const off = () => (online = false);
		addEventListener('online', on);
		addEventListener('offline', off);
		void share().then((s) => (quota = s));
		void (async () => {
			// A redirect's sign-in coming back (a phone, or SIGN IN IN THIS TAB).
			const r = await finishReturn();
			if (r) await signedIn(r.service, r.result, false);
			await refreshCloud();
			if (page.url.pathname.startsWith('/read/')) await holdWhole(page.url);
		})();
		return () => {
			removeEventListener('online', on);
			removeEventListener('offline', off);
		};
	});

	afterNavigate(() => void refreshCloud());

	// A first scan or a copy as it stands: asked again until it finishes, for
	// an hour at most (a stuck answer stops asking, it does not loop forever).
	$effect(() => {
		if (!settling(cloud.now)) return;
		const since = Date.now();
		const timer = setInterval(() => {
			if (Date.now() - since > 3_600_000) clearInterval(timer);
			else void refreshCloud();
		}, 1500);
		return () => clearInterval(timer);
	});

	// ---- signing in (n2) --------------------------------------------------------

	/** CONTINUE TO <COMPANY> →: the service's window, opened by this tap. */
	async function begin(service: CloudService, redirect: boolean) {
		cloud.asking = null;
		cloud.band = null;
		cloud.cancelled = null;
		cloud.signing = redirect ? null : service;
		const r = await signIn(service, { redirect });
		await signedIn(service, r, true);
	}

	/** How a sign-in ended: on to picking, or the band or row that says why not. */
	async function signedIn(service: CloudService, r: SignedIn, here: boolean) {
		if (cloud.signing === service) cloud.signing = null;
		if (r.ok) {
			await refreshCloud();
			// Signed in from GET STARTED or SETTINGS: on to picking what to read.
			if (here || !page.url.pathname.startsWith('/cloud/'))
				await goto(resolve('/cloud/[service]', { service }));
			return;
		}
		if (r.why === 'cancelled') cloud.cancelled = service;
		else cloud.band = { service, kind: r.why, message: r.message };
	}

	// ---- the ▶ (n5) ---------------------------------------------------------------

	const entryOf = (url: URL) => Number(url.pathname.split('/')[2]);
	const hasCloud = $derived(cloud.now.some((a) => a.present));

	beforeNavigate((nav) => {
		if (!nav.to || nav.willUnload || !nav.to.url.pathname.startsWith('/read/')) return;
		if (pass === nav.to.url.href) {
			pass = null;
			return;
		}
		if (!hasCloud) return;
		const to = nav.to.url;
		const delta = nav.type === 'popstate' ? (nav.delta ?? null) : null;
		nav.cancel();
		void hold({ to, delta, whole: false });
	});

	/** A whole load of a chapter in the cloud: held over the reader once the layout mounts. */
	async function holdWhole(url: URL) {
		if (!hasCloud) return;
		const a = await cloudNow(entryOf(url));
		if (a?.entry && !a.entry.kept) await hold({ to: url, delta: null, whole: true });
	}

	async function hold(h: { to: URL; delta: number | null; whole: boolean }) {
		const a = await cloudNow(entryOf(h.to));
		const e = a?.entry;
		// Not a cloud chapter, or kept here already: on it goes, and opens offline too.
		if (!e || e.kept) return onward({ ...h, service: 'drive', id: null });
		const held: Hold = { ...h, service: e.service, id: e.id };
		if (e.signIn !== 'ok') {
			asking = held;
			return;
		}
		if (!navigator.onLine) {
			online = false;
			return;
		}
		await fetchThenGo(held, e.size);
	}

	function go(to: URL, delta: number | null) {
		pass = to.href;
		if (delta !== null) history.go(delta);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the address the reader was going to, already resolved
		else void goto(to, { invalidateAll: true });
	}

	async function onward(h: Hold) {
		if (h.whole) await invalidateAll();
		else go(h.to, h.delta);
	}

	/** Downloads the chapter's file whole and keeps it, then opens it (Later-Open). */
	async function fetchThenGo(h: Hold, total: number) {
		if (!h.id) return onward(h);
		fetching = { ...h, done: 0, total, failed: '' };
		const timer = setInterval(async () => {
			const k = await keeping(h.service, h.id!);
			const s = k.keeping as { done: number; total: number } | null;
			if (s && fetching && fetching.id === h.id) fetching = { ...fetching, done: s.done };
		}, 400);
		try {
			const r = await keepFile(h.service, h.id);
			const s = r.keeping as { error: string | null; kind: string | null } | undefined;
			if (!fetching || fetching.id !== h.id) return;
			if (!r.ok || s?.error) {
				const kind = s?.kind ?? r.kind ?? 'failed';
				if (kind === 'signin') {
					fetching = null;
					asking = h;
					return;
				}
				if (kind === 'down') {
					fetching = null;
					down = h.service;
					return;
				}
				fetching = { ...fetching, failed: (s?.error ?? r.error ?? '').toUpperCase() };
				return;
			}
			fetching = null;
			await onward(h);
		} finally {
			clearInterval(timer);
		}
	}

	/** SIGN IN AGAIN AND READ →: the service's window by this tap, then the chapter. */
	async function signInAndRead() {
		const h = asking;
		asking = null;
		if (!h) return;
		const a = serviceNow(h.service);
		const r = await signIn(h.service, {
			redirect: touch(),
			hint: a?.account || undefined,
			back: h.to.pathname
		});
		if (cloud.signing === h.service) cloud.signing = null;
		await refreshCloud();
		if (r.ok) await fetchThenGo(h, (await cloudNow(entryOf(h.to)))?.entry?.size ?? 0);
		else if (r.why !== 'cancelled')
			cloud.band = { service: h.service, kind: r.why, message: r.message };
	}

	const signingName = $derived(cloud.signing ? companyOf(cloud.signing) : '');
	const asked = $derived(cloud.asking);
	const band = $derived(cloud.band);
	const offlineHere = $derived(!online && hasCloud);
	const copies = $derived(cloud.now.filter((a) => a.copy));
	const missing = $derived(cloud.now.find((a) => a.present && a.missing.length > 0) ?? null);
</script>

{#if bands}
	{#if cloud.signing}
		<Band title={m.cloud_wait_title({ company: signingName })} detail={m.cloud_wait_detail()} wrap>
			{#snippet action()}
				<span class="two">
					<button type="button" onclick={showSignIn}>{m.cloud_show_again()}</button>
					<button
						type="button"
						onclick={() => {
							const s = cloud.signing;
							cancelSignIn();
							cloud.signing = null;
							cloud.cancelled = s;
						}}>{m.cloud_cancel()}</button
					>
				</span>
			{/snippet}
		</Band>
	{/if}
	{#if band}
		{#if band.kind === 'refused'}
			<Band
				title={m.cloud_refused_title({ name: upperName(band.service) })}
				detail={m.cloud_refused_detail({ company: companyOf(band.service) })}
				wrap
				ondismiss={() => (cloud.band = null)}
			>
				{#snippet action()}
					<button type="button" onclick={() => begin(band.service, touch())}
						>{m.cloud_try_again()}</button
					>
				{/snippet}
			</Band>
		{:else if band.kind === 'popup'}
			<Band
				title={m.cloud_popup_title({ company: companyOf(band.service) })}
				detail={m.cloud_popup_detail({
					host: typeof location === 'undefined' ? '' : location.host.toUpperCase(),
					company: companyOf(band.service)
				})}
				wrap
				ondismiss={() => (cloud.band = null)}
			>
				{#snippet action()}
					<span class="two">
						<button type="button" onclick={() => begin(band.service, true)}
							>{m.cloud_in_this_tab()}</button
						>
						<button type="button" onclick={() => begin(band.service, false)}
							>{m.cloud_try_again()}</button
						>
					</span>
				{/snippet}
			</Band>
		{:else}
			<Band
				title={m.cloud_failed_title({ name: upperName(band.service) })}
				detail={(band.message ?? '').toUpperCase()}
				wrap
				ondismiss={() => (cloud.band = null)}
			>
				{#snippet action()}
					<button type="button" onclick={() => begin(band.service, touch())}
						>{m.cloud_try_again()}</button
					>
				{/snippet}
			</Band>
		{/if}
	{/if}

	{#if offlineHere}
		<Band title={m.cloud_offline_title()} detail={m.cloud_offline_detail()} wrap />
	{:else if down}
		<Band
			title={m.cloud_down_title({ name: upperName(down) })}
			detail={m.cloud_down_detail()}
			wrap
			ondismiss={() => (down = null)}
		>
			{#snippet action()}
				<button type="button" onclick={() => (down = null)}>{m.cloud_try_again()}</button>
			{/snippet}
		</Band>
	{/if}

	{#if missing}
		<Band
			title={m.cloud_missing_title({
				path: missing.missing[0]!.replace(/^\//, '').toUpperCase(),
				name: upperName(missing.service)
			})}
			detail={m.cloud_missing_detail({ count: missing.series, n: num(missing.series) })}
			wrap
		>
			{#snippet action()}
				<a href={resolve('/cloud/[service]', { service: missing.service })}
					>{m.cloud_choose_again()}</a
				>
			{/snippet}
		</Band>
	{/if}

	{#each copies as a (a.service)}
		{@const c = a.copy!}
		{#if c.full}
			<Band
				title={m.folder_full_title()}
				detail={m.folder_full_detail({
					done: num(c.done),
					total: num(c.done + c.notCopied.length),
					used: size(c.bytesDone),
					quota: quota ? size(quota.quota) : '?',
					left: num(c.notCopied.length)
				})}
				wrap
			>
				{#snippet action()}
					<span class="two">
						<button
							type="button"
							onclick={async () => {
								await undoCloudCopy(a.service);
								await changeWay(a.service, 'cloud');
								await refreshCloud();
							}}>{m.folder_undo_all()}</button
						>
						<button
							type="button"
							onclick={async () => {
								// The rest read from the cloud, each kept once opened, as space allows.
								await changeWay(a.service, 'cloud');
								await refreshCloud();
							}}>{m.cloud_read_rest({ n: num(c.notCopied.length) })}</button
						>
					</span>
				{/snippet}
			</Band>
		{:else if c.error && c.finished}
			<Band title={m.folder_copy_failed({ why: c.error.toUpperCase() })} />
		{:else if !c.finished}
			<Band
				title={m.cloud_copying({
					name: upperName(a.service),
					done: num(c.done),
					total: num(c.total)
				})}
				detail={`${size(c.bytesDone)} / ${size(c.bytesTotal)}`}
			/>
		{/if}
	{/each}
{/if}

<!-- What the service will see, before its window does (SignIn-Tablet, SignIn-Phone). -->
<Sheet
	open={asked !== null}
	onclose={() => (cloud.asking = null)}
	label={asked ? m.cloud_sheet_kicker({ name: upperName(asked) }) : ''}
>
	{#if asked}
		{@const redirect = touch()}
		<div class="ask" data-cloud-sheet={asked}>
			<div class="k">
				{m.cloud_sheet_kicker({ name: upperName(asked) })} · {m.cloud_sheet_steps()}
			</div>
			<h2>
				{redirect
					? m.cloud_sheet_h_redirect({ company: COMPANY[asked] })
					: m.cloud_sheet_h_popup({ company: COMPANY[asked] })}
			</h2>
			<p>
				{redirect
					? m.cloud_sheet_p_redirect({ company: COMPANY[asked] })
					: asked === 'drive'
						? m.cloud_sheet_p_drive()
						: m.cloud_sheet_p_browse({ name: SERVICE_NAME[asked] })}
			</p>
			<dl class="facts">
				<div>
					<dt class="k">{m.cloud_fact_sees()}</dt>
					<dd>
						<span>{asked === 'drive' ? m.cloud_fact_sees_drive() : m.cloud_fact_sees_browse()}</span
						>
						<span class="k"
							>{asked === 'drive'
								? m.cloud_fact_sees_drive_k()
								: m.cloud_fact_sees_browse_k()}</span
						>
					</dd>
				</div>
				<div>
					<dt class="k">{m.cloud_fact_can()}</dt>
					<dd><span>{m.cloud_fact_can_v()}</span><span class="k">{m.cloud_fact_can_k()}</span></dd>
				</div>
				<div>
					<dt class="k">{m.cloud_fact_signin()}</dt>
					<dd><span>{m.cloud_fact_signin_v()}</span><span class="k">{lastsLine(asked)}</span></dd>
				</div>
				<div>
					<dt class="k">{m.cloud_fact_through()}</dt>
					<dd>
						<span>{m.cloud_fact_through_v()}</span><span class="k"
							>{m.cloud_fact_through_k({
								host: typeof location === 'undefined' ? '' : location.host.toUpperCase()
							})}</span
						>
					</dd>
				</div>
			</dl>
			<div class="k">{m.cloud_sheet_foot({ company: companyOf(asked) })}</div>
			<div class="acts">
				<button type="button" onclick={() => (cloud.asking = null)}>{m.cloud_cancel()}</button>
				<button type="button" class="go" data-cloud-continue onclick={() => begin(asked, redirect)}
					>{m.cloud_continue({ company: companyOf(asked) })}</button
				>
			</div>
		</div>
	{/if}
</Sheet>

<!-- The ▶ of a chapter in the cloud (Later-Open). -->
<Sheet
	open={fetching !== null}
	onclose={() => (fetching = null)}
	label={fetching ? m.cloud_downloading({ name: upperName(fetching.service) }) : ''}
>
	{#if fetching}
		<div class="ask" data-cloud-download>
			<div class="k">{m.cloud_downloading({ name: upperName(fetching.service) })}</div>
			<div class="bar" style:--done={fetching.total > 0 ? fetching.done / fetching.total : 0}></div>
			<div class="k">
				{fetching.failed ? fetching.failed : downloadLine(fetching.done, fetching.total)}
			</div>
			<div class="k">{m.cloud_download_kept()}</div>
			<div class="acts">
				<button type="button" onclick={() => (fetching = null)}>{m.cloud_cancel()}</button>
			</div>
		</div>
	{/if}
</Sheet>

<!-- The sign-in ran out and couldn't be renewed quietly: asked on the ▶ (Later-SignIn). -->
<Sheet
	open={asking !== null}
	onclose={() => (asking = null)}
	label={asking ? m.cloud_again_kicker({ name: upperName(asking.service) }) : ''}
>
	{#if asking}
		<div class="ask" data-cloud-again>
			<div class="k">{m.cloud_again_kicker({ name: upperName(asking.service) })}</div>
			<h2>{m.cloud_again_h({ company: COMPANY[asking.service] })}</h2>
			<p>{m.cloud_again_p({ company: COMPANY[asking.service] })}</p>
			<div class="k">{m.cloud_again_note()}</div>
			<div class="acts">
				<button type="button" onclick={() => (asking = null)}>{m.folder_not_now()}</button>
				<button type="button" class="go" onclick={signInAndRead}>{m.cloud_again_go()}</button>
			</div>
		</div>
	{/if}
</Sheet>

<style>
	.two {
		display: flex;
		gap: 0;
		height: 100%;
	}
	/* A narrow window: the two actions side by side would leave the band's
	   text no width at all, so they stack and the text keeps its line. */
	@media (max-width: 600px) {
		.two {
			flex-direction: column;
		}
		.two > :global(button) {
			flex: 1;
			min-height: var(--hit-min);
		}
		.two > :global(button + button) {
			border-top: var(--hairline);
		}
	}
	.k {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		letter-spacing: var(--tracking-label);
		text-transform: uppercase;
		color: var(--text-2);
	}
	.ask {
		padding: var(--pad);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.ask h2 {
		margin: 0;
		font-size: var(--type-title);
	}
	.ask p {
		margin: 0;
		max-width: 60ch;
	}
	/* Inside the sheet's padding: a block, framed, with a hairline between rows. */
	.facts {
		margin: 0;
		border: var(--hairline);
	}
	.facts > div {
		display: grid;
		grid-template-columns: 120px 1fr;
		gap: 12px;
		padding: 10px 12px;
	}
	.facts > div + div {
		border-top: var(--hairline);
	}
	.facts dd {
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.bar {
		height: 4px;
		background: var(--line-2);
		position: relative;
	}
	.bar::after {
		content: '';
		position: absolute;
		inset: 0;
		background: var(--accent);
		transform-origin: left;
		transform: scaleX(var(--done));
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		justify-content: flex-end;
		margin-top: 8px;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		font-family: var(--font-mono);
		text-transform: uppercase;
	}
	.acts button.go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	@media (max-width: 600px) {
		.facts > div {
			grid-template-columns: 96px 1fr;
		}
	}
</style>
