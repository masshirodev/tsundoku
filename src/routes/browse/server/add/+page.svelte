<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { backLink } from '$lib/back';
	import TopBar from '$lib/components/chrome/TopBar.svelte';
	import Band from '$lib/components/chrome/Band.svelte';
	import { askToAllow } from '$lib/web/own-network.svelte';
	import { m } from '$lib/paraglide/messages';
	import { num } from '$lib/i18n/format';
	import type { Checked } from '$lib/server/opds/add';
	import type { ActionData, PageData } from './$types';

	/**
	 * ADD A SERVER (doc/OPDS.md, "Adding a server"; the handoff's boards
	 * Add-Address to Add-Found, and the errors). One field, one press: in the
	 * web edition an address on the reader's own network is ALLOW AND CHECK →,
	 * the fetcher's window opening from that press and the check running by
	 * itself on yes. The three steps tick as they really finish. A sign-in is
	 * asked only when the server answered 401.
	 */
	let { data, form }: { data: PageData; form: ActionData } = $props();

	const web = $derived(data.edition === 'web');
	// The field is the reader's from here on: seeded once from the URL (`?address=`).
	// svelte-ignore state_referenced_locally
	let address = $state(data.address);
	// svelte-ignore state_referenced_locally
	let where = $state(data.where);
	// svelte-ignore state_referenced_locally
	let whereFor = $state(data.address);
	/** Step 01, in the web edition: idle, the window open, allowed, or why not. */
	let allow = $state<'idle' | 'asking' | 'allowed' | 'cancelled' | 'declined' | 'busy' | 'missing'>(
		'idle'
	);
	let checking = $state(false);
	let showWhere = $state(false);
	let way = $state<'basic' | 'key'>('basic');

	const checked = $derived<Checked | null>(
		form && 'checked' in form ? (form.checked ?? null) : null
	);
	const result = $derived(checked?.result ?? null);
	const refused = $derived(form && 'refused' in form ? form.refused : null);
	const stale = $derived(!!(form && 'stale' in form));
	const own = $derived(!!where && 'ownNetwork' in where && where.ownNetwork);
	/** The fetcher asks only in the web edition, and only for the reader's own network. */
	const asks = $derived(web && own);
	const host = $derived(where && 'host' in where ? where.host : address.trim());

	// The field says where the address is as it's typed: asked of the server, which knows the fetcher's rules.
	let timer: ReturnType<typeof setTimeout> | undefined;
	function typed() {
		clearTimeout(timer);
		allow = 'idle';
		const text = address;
		timer = setTimeout(async () => {
			if (!text.trim()) return void ((where = null), (whereFor = ''));
			const res = await fetch(`${resolve('/api/opds/where')}?address=${encodeURIComponent(text)}`);
			if (res.ok && text === address) {
				where = await res.json();
				whereFor = text;
			}
		}, 200);
	}

	/**
	 * ALLOW AND CHECK: the fetcher's ALLOW first, from this press, then the
	 * check. Anything but yes stops here and says why; the reader presses again.
	 */
	const checkFirst: SubmitFunction = async ({ formData, cancel }) => {
		if (whereFor !== address && address.trim()) {
			const res = await fetch(
				`${resolve('/api/opds/where')}?address=${encodeURIComponent(address)}`
			);
			if (res.ok) where = await res.json();
			whereFor = address;
		}
		if (asks && allow !== 'allowed' && where && 'host' in where) {
			const [h, port] = splitHost(where.host);
			allow = 'asking';
			const answer = await askToAllow(h, port);
			if (answer === 'no-fetcher') return void ((allow = 'missing'), cancel());
			if (!answer.allowed && answer.why !== 'not-local') {
				allow =
					answer.why === 'declined' ? 'declined' : answer.why === 'busy' ? 'busy' : 'cancelled';
				return cancel();
			}
			allow = 'allowed';
		}
		if (allow === 'allowed') formData.set('allowed', '1');
		checking = true;
		return async ({ update }) => {
			checking = false;
			await update({ reset: false });
		};
	};

	function splitHost(hp: string): [string, string | undefined] {
		const m6 = /^\[(.+)\](?::(\d+))?$/.exec(hp);
		if (m6) return [m6[1], m6[2]];
		const i = hp.lastIndexOf(':');
		return i > 0 && !hp.slice(0, i).includes(':')
			? [hp.slice(0, i), hp.slice(i + 1)]
			: [hp, undefined];
	}

	const serverName = $derived(
		result && 'server' in result && result.server
			? { komga: 'Komga', kavita: 'Kavita', 'calibre-web': 'Calibre-Web' }[result.server]
			: host
	);
	const scheme = $derived(result && 'scheme' in result ? result.scheme : null);

	type StepState = 'todo' | 'now' | 'done' | 'wrong';
	/** Each step's state and line, from where the press has got to. */
	const steps = $derived.by(() => {
		const s: { n: string; title: string; state: StepState; line: string }[] = [];
		if (web) {
			const line =
				allow === 'asking'
					? m.opds_add_step_allow_open()
					: allow === 'allowed' || (checked && form && 'allowed' in form && form.allowed)
						? m.own_network_allowed({ host })
						: allow === 'cancelled' || allow === 'declined'
							? m.opds_add_step_allow_cancelled()
							: allow === 'missing'
								? m.opds_add_step_allow_missing()
								: !own && address.trim()
									? m.opds_add_step_allow_internet()
									: m.opds_add_step_allow_idle({ host: host || 'nas.lan:25600' });
			const state: StepState =
				allow === 'asking'
					? 'now'
					: allow === 'allowed' ||
						  (checked && (!own || (form && 'allowed' in form && form.allowed)))
						? 'done'
						: allow === 'cancelled' || allow === 'declined' || allow === 'missing'
							? 'wrong'
							: 'todo';
			s.push({ n: '01', title: m.opds_add_step_allow(), state, line });
		}
		const waiting = allow === 'asking' || allow === 'cancelled' || allow === 'declined';
		const reached =
			result && result.kind !== 'no-answer' && result.kind !== 'refused'
				? m.opds_add_step_reach_done({
						scheme: (scheme ?? 'http').toUpperCase(),
						server: serverName.toUpperCase(),
						versions: result.kind === 'found' ? result.versions.join(m.opds_and()) : ''
					})
				: null;
		s.push({
			n: '02',
			title: m.opds_add_step_reach(),
			state: checking ? 'now' : reached ? 'done' : result ? 'wrong' : 'todo',
			line: waiting
				? m.opds_add_waits({ n: '01' })
				: reached
					? reached
					: result?.kind === 'no-answer'
						? m.opds_add_step_reach_none()
						: result?.kind === 'refused'
							? m.opds_add_step_reach_refused()
							: m.opds_add_step_reach_idle()
		});
		s.push({
			n: '03',
			title: m.opds_add_step_read(),
			state:
				result?.kind === 'found'
					? 'done'
					: result?.kind === 'sign-in' || result?.kind === 'not-opds'
						? 'wrong'
						: 'todo',
			line: waiting
				? m.opds_add_waits({ n: '02' })
				: result?.kind === 'found'
					? m.opds_add_step_read_done()
					: result?.kind === 'sign-in'
						? result.refused
							? m.opds_add_step_read_refused()
							: m.opds_add_step_read_signin()
						: result?.kind === 'not-opds'
							? m.opds_add_step_read_not()
							: m.opds_add_step_read_idle()
		});
		return s.map((x, i) => ({ ...x, n: String(i + 1).padStart(2, '0') }));
	});

	const foundLine = $derived.by(() => {
		if (result?.kind !== 'found') return '';
		return [
			result.libraries !== null
				? m.opds_libraries({ count: result.libraries, n: num(result.libraries) })
				: '',
			result.series !== null
				? m.opds_series_n({ count: result.series, n: num(result.series) })
				: '',
			result.search ? m.opds_search_word() : '',
			...result.tabs.map((t) => t.title.toUpperCase())
		]
			.filter(Boolean)
			.join(' · ');
	});
	const backHref = $derived(
		data.from === 'start'
			? resolve('/start')
			: data.from === 'settings'
				? resolve('/settings')
				: resolve('/browse')
	);
</script>

<svelte:head><title>add a server · browse · tsundoku</title></svelte:head>

<div class="screen">
	<TopBar sticky label={m.opds_add_title()}>
		{#snippet middle()}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- backHref is resolved where it is built -->
			<a class="cell back" href={backHref} aria-label={m.opds_back()} use:backLink>←</a>
			<div class="title">
				<span class="name">{m.opds_add_title()}</span>
				<span class="sub">{m.opds_add_in_browse()}</span>
			</div>
		{/snippet}
	</TopBar>

	{#if allow === 'missing'}
		<Band title={m.opds_add_no_fetcher()} detail={m.opds_add_no_fetcher_detail()} />
	{/if}

	<div class="body">
		<div class="intro">
			<h1>{m.opds_add_h()}</h1>
			<p>{m.opds_add_prose()}</p>
			<div class="facts">
				<div class="fact"><span>{m.opds_fact_kept()}</span><span>{m.opds_fact_kept_v()}</span></div>
				<div class="fact">
					<span>{m.opds_fact_signin()}</span><span>{m.opds_fact_signin_v()}</span>
				</div>
				<div class="fact">
					<span>{m.opds_fact_reached()}</span><span
						>{web ? m.opds_fact_reached_fetcher() : m.opds_fact_reached_self()}</span
					>
				</div>
			</div>
		</div>

		<div class="work">
			{#if result?.kind === 'found' && checked}
				<!-- FOUND: what the catalog holds, its name in tsundoku, ADD THE SERVER. -->
				<section class="found" aria-label={m.opds_found()}>
					<div class="found-head">
						<span class="lead">{m.opds_found()}</span>
						<span
							>{web && own
								? m.own_network_allowed({ host: checked.where.host })
								: web
									? m.opds_found_internet({ scheme: result.scheme.toUpperCase() })
									: m.opds_found_self()}</span
						>
					</div>
					<div class="found-body">
						<div class="found-name">{result.name}</div>
						<div class="mono">{foundLine}</div>
						<div class="kv">
							<span>{m.opds_catalog()}</span><span class="v">{result.catalog}</span>
						</div>
						<div class="mono">
							{result.pages === false
								? m.opds_files_only_line()
								: result.pages
									? m.opds_pages_line()
									: m.opds_pages_unknown()}
						</div>
						<div class="mono">
							{checked.signIn.kind === 'basic'
								? m.opds_signed_in_as({ who: checked.signIn.who })
								: checked.signIn.kind === 'key'
									? m.opds_signed_in_key({ last: checked.signIn.who })
									: checked.where.key
										? m.opds_signed_in_address()
										: m.opds_no_signin()}
						</div>
					</div>
					<form method="POST" action="?/add" class="add-form">
						<input type="hidden" name="ticket" value={checked.ticket} />
						<input type="hidden" name="from" value={data.from ?? ''} />
						<input type="hidden" name="address" value={address} />
						<label for="opds-name">{m.opds_name_label()}</label>
						<input id="opds-name" name="name" value={result.name} autocomplete="off" />
						<div class="note">{m.opds_name_note()}</div>
						<div class="acts">
							<button type="submit" class="primary">{m.opds_add_server()}</button>
							<a class="outline" href={resolve('/browse/server/add')} data-sveltekit-reload
								>{m.opds_check_another()}</a
							>
						</div>
						<div class="note">{m.opds_then_where()}</div>
					</form>
				</section>
			{:else}
				<form method="POST" action="?/check" use:enhance={checkFirst} class="ask">
					<input type="hidden" name="way" value={result?.kind === 'sign-in' ? way : ''} />
					<div class="field">
						<label for="opds-address">{m.opds_address()}</label>
						<input
							id="opds-address"
							name="address"
							bind:value={address}
							oninput={typed}
							placeholder={m.opds_address_placeholder()}
							autocomplete="off"
							autocapitalize="off"
							spellcheck="false"
							inputmode="url"
							required
						/>
					</div>
					{#if refused}
						<div class="where wrong" role="alert">
							<span aria-hidden="true">○</span>
							<span>{m.opds_address_refused({ why: refused })}</span>
						</div>
					{:else if stale}
						<div class="where wrong" role="alert">
							<span aria-hidden="true">○</span><span>{m.opds_stale()}</span>
						</div>
					{:else if where && 'host' in where && address.trim()}
						<div class="where" data-where={where.ownNetwork ? 'own' : 'internet'}>
							<span aria-hidden="true">●</span>
							<span
								>{where.ownNetwork
									? web
										? m.opds_where_own_web()
										: m.opds_where_own_self()
									: m.opds_where_internet()}{where.key ? ` · ${m.opds_where_key()}` : ''}</span
							>
						</div>
					{/if}

					{#if result?.kind === 'not-opds'}
						<section class="wrongbox" aria-label={m.opds_not_catalog()}>
							<div class="found-head">
								<span class="lead">{m.opds_not_catalog()}</span>
								<span>{m.opds_answered_page({ host })}</span>
							</div>
							<div class="found-body">
								<div class="h2">{m.opds_not_catalog_h()}</div>
								<p>
									{result.pageTitle
										? m.opds_not_catalog_titled({ title: result.pageTitle })
										: m.opds_not_catalog_untitled()}
								</p>
								<div class="kv">
									<span>{m.opds_try_port()}</span><span class="v">{m.opds_try_port_v()}</span>
								</div>
								<div class="kv"><span>{m.opds_try_url()}</span><span class="v"></span></div>
							</div>
						</section>
					{/if}

					{#if result?.kind === 'sign-in'}
						<!-- The server answered 401: the sign-in, by name and password or an API key. -->
						<section class="signin" aria-label={m.opds_signin_asks({ server: serverName })}>
							<div class="h2">{m.opds_signin_asks({ server: serverName })}</div>
							<div class="ways" role="tablist">
								<button
									type="button"
									role="tab"
									aria-selected={way === 'basic'}
									onclick={() => (way = 'basic')}>{m.opds_way_basic()}</button
								>
								<button
									type="button"
									role="tab"
									aria-selected={way === 'key'}
									onclick={() => (way = 'key')}>{m.opds_way_key()}</button
								>
							</div>
							{#if way === 'basic'}
								<div class="field">
									<label for="opds-user">{m.opds_user()}</label>
									<input
										id="opds-user"
										name="user"
										autocomplete="username"
										value={form && 'user' in form ? form.user : ''}
									/>
								</div>
								<div class="field">
									<label for="opds-password">{m.opds_password()}</label>
									<input
										id="opds-password"
										name="secret"
										type="password"
										autocomplete="current-password"
									/>
								</div>
							{:else}
								<div class="field">
									<label for="opds-key">{m.opds_way_key()}</label>
									<input id="opds-key" name="secret" type="password" autocomplete="off" />
								</div>
							{/if}
							{#if result.refused}
								<div class="where wrong" role="alert">
									<span aria-hidden="true">○</span>
									<span
										>{way === 'basic'
											? m.opds_signin_refused_basic({ server: serverName })
											: m.opds_signin_refused_key({ server: serverName })}</span
									>
								</div>
							{/if}
							<div class="acts">
								<button type="submit" class="primary" disabled={checking}
									>{m.opds_signin_check()}</button
								>
								{#if result.refused && way === 'basic'}
									<button type="button" class="outline" onclick={() => (way = 'key')}
										>{m.opds_use_key()}</button
									>
								{:else}
									<span class="note">{m.opds_signin_same({ server: serverName })}</span>
								{/if}
							</div>
							<div class="note">{web ? m.opds_signin_kept_web() : m.opds_signin_kept_self()}</div>
						</section>
					{:else}
						<div class="acts">
							{#if allow === 'asking'}
								<span class="asking">{m.own_network_answer_in_window()}</span>
								<span class="note">{m.own_network_only_you()}</span>
							{:else}
								<button type="submit" class="primary" disabled={checking || !address.trim()}
									>{result?.kind === 'not-opds' || result?.kind === 'no-answer'
										? m.opds_check_again()
										: asks
											? m.opds_allow_and_check()
											: m.opds_check()}</button
								>
								<span class="note" role="status"
									>{allow === 'cancelled'
										? m.own_network_cancelled()
										: allow === 'declined'
											? m.opds_add_declined()
											: allow === 'busy'
												? m.own_network_busy()
												: allow === 'missing'
													? m.opds_add_missing_note()
													: asks
														? m.opds_one_press()
														: ''}</span
								>
							{/if}
						</div>
					{/if}
				</form>

				<ol class="steps" aria-label={m.opds_steps()}>
					{#each steps as s (s.n)}
						<li class="step {s.state}" data-step={s.n}>
							<span class="n" aria-hidden="true">{s.state === 'done' ? '✓' : s.n}</span>
							<span class="text">
								<span class="t">{s.title}</span>
								<span class="l">{s.line}</span>
							</span>
						</li>
					{/each}
				</ol>
			{/if}

			<div class="where-fold">
				<button
					type="button"
					class="fold"
					aria-expanded={showWhere}
					aria-controls="opds-where"
					onclick={() => (showWhere = !showWhere)}
				>
					<span>{m.opds_where_is()}</span><span>{showWhere ? m.opds_hide() : m.opds_show()}</span>
				</button>
				{#if showWhere}
					<dl class="whereis" id="opds-where">
						<dt>KOMGA</dt>
						<dd>{m.opds_where_komga()}</dd>
						<dt>KAVITA</dt>
						<dd>{m.opds_where_kavita()}</dd>
						<dt>CALIBRE-WEB</dt>
						<dd>{m.opds_where_calibre()}</dd>
						<dt>{m.opds_where_other_t()}</dt>
						<dd>{m.opds_where_other()}</dd>
					</dl>
				{/if}
			</div>
		</div>
	</div>
</div>

<style>
	/* Transcribed from the boards (Add-Address, Add-SignIn, Add-Found): their literals; colours are tokens. */
	.screen {
		min-height: 100%;
		display: flex;
		flex-direction: column;
		background: var(--surface-page);
		color: var(--text-1);
	}
	.cell {
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-1);
		text-decoration: none;
	}
	.back {
		width: 64px;
		flex-shrink: 0;
		font: 500 18px/1.2 var(--font-mono);
	}
	.title {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 2px;
		padding: 0 20px;
		border-left: var(--hairline);
	}
	.name {
		font: 500 14px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.sub {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.body {
		display: flex;
		gap: 56px;
		padding: 32px 32px 48px;
	}
	.intro {
		flex: 0 0 340px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	h1 {
		margin: 0;
		font: 500 22px/1.25 var(--font-sans);
	}
	.intro p {
		margin: 0;
		font: 400 16px/1.55 var(--font-sans);
		color: var(--text-prose);
		max-width: 62ch;
	}
	.facts {
		margin-top: 8px;
		border: 1px solid var(--line-1);
	}
	.fact {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 16px;
		padding: 13px 16px;
		font: 400 14px/1.4 var(--font-mono);
		letter-spacing: 0.02em;
	}
	.fact + .fact {
		border-top: 1px solid var(--line-1);
	}
	.fact span:last-child {
		flex-shrink: 0;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
		text-align: right;
	}
	.work {
		flex: 1;
		min-width: 0;
		max-width: 720px;
		display: flex;
		flex-direction: column;
		gap: 22px;
	}
	.ask,
	.signin,
	.add-form {
		display: flex;
		flex-direction: column;
		gap: 22px;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	label,
	.add-form label {
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	input {
		height: 48px;
		box-sizing: border-box;
		padding: 0 14px;
		border: 1px solid var(--text-1);
		border-radius: 0;
		background: var(--surface-page);
		font: 400 16px/1.3 var(--font-mono);
		color: var(--text-1);
		width: 100%;
	}
	.where {
		display: flex;
		gap: 10px;
		align-items: baseline;
		margin-top: -14px;
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
	}
	/* Wrong is the ink rule and a hollow mark, never a new colour (note n6). */
	.where.wrong {
		box-shadow: inset 3px 0 0 var(--text-1);
		padding-left: 12px;
	}
	.acts {
		display: flex;
		gap: 12px;
		align-items: center;
		flex-wrap: wrap;
	}
	.primary,
	.outline {
		height: 48px;
		padding: 0 16px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: 0;
		font: var(--type-control);
		text-transform: uppercase;
		text-decoration: none;
		cursor: pointer;
	}
	.primary {
		background: var(--accent);
		color: var(--on-accent);
		border: 1px solid var(--accent);
	}
	.primary:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.outline {
		background: transparent;
		color: var(--text-1);
		border: 1px solid var(--text-1);
	}
	.note,
	.asking {
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.asking {
		height: 48px;
		display: inline-flex;
		align-items: center;
		padding: 0 16px;
		border: 1px solid var(--text-1);
		color: var(--text-1);
	}
	.steps {
		margin: 0;
		padding: 0;
		list-style: none;
		border: 1px solid var(--line-1);
	}
	.step {
		display: flex;
		align-items: center;
		min-height: 60px;
	}
	.step + .step {
		border-top: 1px solid var(--line-1);
	}
	.step .n {
		width: 30px;
		height: 30px;
		margin: 0 15px;
		flex-shrink: 0;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		font: 500 14px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		border: 1px solid var(--line-2);
		color: var(--text-2);
	}
	.step.done .n {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.step.now .n,
	.step.wrong .n {
		border-color: var(--text-1);
		color: var(--text-1);
	}
	.step.wrong {
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.step .text {
		flex: 1;
		min-width: 0;
		padding: 12px 16px 12px 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.step .t {
		font: 500 16px/1.3 var(--font-sans);
		color: var(--text-2);
	}
	.step.done .t,
	.step.now .t,
	.step.wrong .t {
		color: var(--text-1);
	}
	.step .l {
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.step.wrong .l,
	.step.now .l {
		color: var(--text-1);
	}
	.h2 {
		font: 500 18px/1.3 var(--font-sans);
	}
	.ways {
		display: flex;
		border: 1px solid var(--line-1);
	}
	.ways button {
		flex: 1;
		height: 44px;
		border: 0;
		background: none;
		color: var(--text-2);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.ways button + button {
		border-left: 1px solid var(--line-1);
	}
	.ways button[aria-selected='true'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.found,
	.wrongbox {
		border: 1px solid var(--line-1);
	}
	.wrongbox {
		box-shadow: inset 3px 0 0 var(--text-1);
	}
	.found-head {
		display: flex;
		gap: 12px;
		align-items: baseline;
		padding: 12px 16px;
		border-bottom: 1px solid var(--line-1);
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.lead {
		font-weight: 500;
		color: var(--text-1);
	}
	.found .lead {
		color: var(--accent);
	}
	.found-body {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 16px;
	}
	.found-body p {
		margin: 0;
		font: 400 16px/1.55 var(--font-sans);
		color: var(--text-prose);
	}
	.found-name {
		font: 500 22px/1.25 var(--font-sans);
	}
	.mono,
	.kv {
		font: 400 13px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.kv {
		display: flex;
		gap: 12px;
	}
	.kv .v {
		color: var(--text-1);
		overflow-wrap: anywhere;
	}
	.add-form {
		padding: 0 16px 16px;
		gap: 12px;
	}
	.where-fold {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.fold {
		display: flex;
		justify-content: space-between;
		align-items: center;
		width: 100%;
		height: 44px;
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-2);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		cursor: pointer;
	}
	.fold span:last-child {
		color: var(--text-2);
	}
	.whereis {
		margin: 0;
		display: grid;
		grid-template-columns: 140px 1fr;
		gap: 14px 24px;
	}
	.whereis dt {
		font: 500 13px/1.5 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.whereis dd {
		margin: 0;
		font: 400 15px/1.5 var(--font-sans);
		color: var(--text-prose);
	}
	@media (max-width: 1099px) {
		.body {
			flex-direction: column;
			gap: 22px;
			padding: 28px var(--pad) 0;
		}
		.work {
			padding-bottom: 40px;
		}
		.intro {
			flex: none;
		}
		.work {
			max-width: none;
		}
	}
	@media (max-width: 599px) {
		.facts {
			display: none;
		}
		.intro p {
			font-size: 15px;
		}
		.whereis {
			grid-template-columns: 1fr;
			gap: 4px;
		}
		.whereis dd {
			margin-bottom: 12px;
		}
	}
</style>
