<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { ago } from '$lib/library/tracking';
	import { num } from '$lib/i18n/format';
	import { sizeName } from '$lib/opds/formats';
	import { m } from '$lib/paraglide/messages';
	import type { ServerRow } from '$lib/server/opds/views';

	/**
	 * SETTINGS › 05 — LIBRARY › SERVERS (doc/OPDS.md, "SETTINGS"; the boards
	 * Settings-Desktop, Settings-Remove-Desktop and Settings-Phone): each
	 * server's address (a key by its last four), how it last answered, its
	 * sign-in (a name, or a key's last four; never a password), CHANGE
	 * SIGN-IN or CHANGE ADDRESS checked with the server first, and REMOVE.
	 * KEPT OFFLINE says what the servers' books keep here.
	 */
	let {
		servers,
		kept,
		web,
		now,
		failed
	}: {
		servers: ServerRow[];
		kept: { books: number; bytes: number };
		web: boolean;
		now: number;
		/** What the server answered to a CHANGE it refused, by the row it was asked from. */
		failed: { server: number; result: { kind: string } } | null;
	} = $props();

	let changing = $state<number | null>(null);
	let way = $state<'basic' | 'key'>('basic');
	let removing = $state<ServerRow | null>(null);
	let takeOut = $state(false);

	const away = (s: ServerRow) =>
		s.failedAt !== null && (s.answeredAt === null || s.failedAt > s.answeredAt);
	/** ANSWERED 4 MIN AGO, or JUST NOW: `ago` is the amount alone. */
	const answered = (at: number) => {
		const a = ago(at, now);
		return a ? m.opds_answered({ when: a }) : m.opds_answered_now();
	};
	const lastAnswered = (at: number) => {
		const a = ago(at, now);
		return a ? m.opds_last_answered({ when: a }) : m.opds_last_answered_now();
	};
	const status = (s: ServerRow) =>
		[
			away(s)
				? s.answeredAt
					? `${m.opds_not_answering()} · ${lastAnswered(s.answeredAt)}`
					: m.opds_not_answering()
				: s.answeredAt
					? answered(s.answeredAt)
					: null,
			m.opds_series_in_library({ count: s.seriesHere, n: num(s.seriesHere) }),
			s.pages === true ? m.opds_pages_one_by_one() : s.pages === false ? m.opds_files_only() : null
		]
			.filter(Boolean)
			.join(' · ');
	const who = (s: ServerRow) =>
		[
			s.signIn.kind === 'basic'
				? m.opds_signed_in_who({ who: s.signIn.who })
				: s.signIn.kind === 'key'
					? m.opds_key_ends({ last: s.signIn.who })
					: s.keyEnds
						? m.opds_key_in_address({ last: s.keyEnds })
						: m.opds_no_signin(),
			web && s.ownNetwork ? m.opds_allowed_in_fetcher() : null
		]
			.filter(Boolean)
			.join(' · ');
	const refusedLine = (s: ServerRow) => {
		if (failed?.server !== s.id) return null;
		const k = failed.result.kind;
		return k === 'sign-in'
			? m.opds_change_refused({ name: s.name.toUpperCase() })
			: k === 'not-opds'
				? m.opds_not_catalog()
				: k === 'refused-address'
					? m.opds_change_unreadable()
					: m.opds_change_no_answer({ name: s.name.toUpperCase() });
	};
	const keep =
		() =>
		({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
</script>

<div class="servers" id="servers">
	<div class="sub">
		<span>{m.opds_servers()}</span>
		<span>{web ? m.opds_kept_browser() : m.opds_kept_library()}</span>
	</div>
	{#each servers as s (s.id)}
		<div class="server" data-server={s.id}>
			<div class="name">{s.name}</div>
			<div class="addr">{s.catalog}</div>
			<div class="meta">{status(s)}</div>
			<div class="meta">{who(s)}</div>
			{#if refusedLine(s)}<div class="meta wrong" role="alert">{refusedLine(s)}</div>{/if}
			{#if changing === s.id}
				{#if s.keyEnds}
					<form method="POST" action="?/opdsAddress" use:enhance={() => keep()} class="change">
						<input type="hidden" name="server" value={s.id} />
						<label for="opds-addr-{s.id}">{m.opds_address()}</label>
						<input id="opds-addr-{s.id}" name="address" autocomplete="off" required />
						<div class="acts">
							<button type="submit" class="go">{m.opds_check_and_save()}</button>
							<button type="button" onclick={() => (changing = null)}>{m.opds_cancel()}</button>
						</div>
						<div class="meta">{m.opds_checked_first({ name: s.name })}</div>
					</form>
				{:else}
					<form method="POST" action="?/opdsSignIn" use:enhance={() => keep()} class="change">
						<input type="hidden" name="server" value={s.id} />
						<input type="hidden" name="way" value={way} />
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
							<label for="opds-user-{s.id}">{m.opds_user()}</label>
							<input id="opds-user-{s.id}" name="user" autocomplete="username" />
							<label for="opds-pass-{s.id}">{m.opds_password()}</label>
							<input
								id="opds-pass-{s.id}"
								name="secret"
								type="password"
								autocomplete="current-password"
							/>
						{:else}
							<label for="opds-key-{s.id}">{m.opds_way_key()}</label>
							<input id="opds-key-{s.id}" name="secret" type="password" autocomplete="off" />
						{/if}
						<div class="acts">
							<button type="submit" class="go">{m.opds_check_and_save()}</button>
							<button type="button" onclick={() => (changing = null)}>{m.opds_cancel()}</button>
						</div>
						<div class="meta">{m.opds_checked_first({ name: s.name })}</div>
					</form>
				{/if}
			{:else}
				<div class="links">
					<button type="button" class="link" onclick={() => (changing = s.id)}
						>{s.keyEnds ? m.opds_change_address() : m.opds_change_signin()}</button
					>
					<span aria-hidden="true">·</span>
					<button
						type="button"
						class="link"
						aria-label={m.opds_remove_label({ name: s.name })}
						onclick={() => ((removing = s), (takeOut = false))}>{m.opds_remove()}</button
					>
				</div>
			{/if}
		</div>
	{/each}
	<a class="add" href="{resolve('/browse/server/add')}?from=settings">
		<span>{m.opds_add_a_server()}</span><span class="dim">{m.opds_kinds()} →</span>
	</a>
	{#if kept.books > 0}
		<div class="server kept">
			<div class="sub"><span>{m.opds_kept_offline()}</span></div>
			<div class="meta">
				{m.opds_kept_books({ count: kept.books, n: num(kept.books) })} · {sizeName(kept.bytes)}
			</div>
		</div>
	{/if}
</div>

<Sheet
	open={removing !== null}
	onclose={() => (removing = null)}
	label={removing ? m.opds_remove_title({ name: removing.name }) : ''}
>
	{#if removing}
		<form
			method="POST"
			action="?/opdsRemove"
			class="rm"
			use:enhance={() =>
				async ({ update }) => {
					removing = null;
					await update();
				}}
		>
			<input type="hidden" name="server" value={removing.id} />
			<div class="k">{m.opds_remove_a_server()}</div>
			<div class="h">{m.opds_remove_title({ name: removing.name })}</div>
			<label class="opt">
				<input
					type="radio"
					name="takeOut"
					value="0"
					checked={!takeOut}
					onchange={() => (takeOut = false)}
				/>
				<span>
					<span class="t"
						>{m.opds_remove_keep({ count: removing.seriesHere, n: num(removing.seriesHere) })}</span
					>
					<span class="p">{m.opds_remove_keep_p()}</span>
				</span>
			</label>
			<label class="opt">
				<input
					type="radio"
					name="takeOut"
					value="1"
					checked={takeOut}
					onchange={() => (takeOut = true)}
				/>
				<span>
					<span class="t">{m.opds_remove_out()}</span>
					<span class="p">{m.opds_remove_out_p({ name: removing.name })}</span>
				</span>
			</label>
			<div class="acts">
				<button type="button" onclick={() => (removing = null)}>{m.opds_keep_server()}</button>
				<button type="submit" class="go">{m.opds_remove_named({ name: removing.name })}</button>
			</div>
			<div class="meta">{web ? m.opds_remove_note_web() : m.opds_remove_note_self()}</div>
		</form>
	{/if}
</Sheet>

<style>
	.servers {
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.sub {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 16px var(--pad);
		border-bottom: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
	}
	/* KEPT OFFLINE's name is inside its own row, which has the padding and the line. */
	.kept .sub {
		padding: 0;
		border-bottom: 0;
	}
	.sub span:last-child {
		color: var(--text-2);
		text-align: right;
	}
	.server {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 14px var(--pad);
		border-bottom: var(--hairline);
	}
	.name {
		font: 500 16px/1.3 var(--font-sans);
	}
	.addr {
		font: 400 13px/1.35 var(--font-mono);
		overflow-wrap: anywhere;
	}
	.meta {
		font: 400 12px/1.35 var(--font-mono);
		letter-spacing: 0.02em;
		color: var(--text-2);
	}
	.meta.wrong {
		color: var(--text-1);
		box-shadow: inset 3px 0 0 var(--text-1);
		padding-left: 10px;
	}
	.links {
		display: flex;
		gap: 8px;
		margin-top: 4px;
		font: 500 13px var(--font-mono);
		color: var(--text-2);
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.change {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 8px;
		max-width: 480px;
	}
	.change label {
		font: 500 12px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.change input {
		height: 44px;
		box-sizing: border-box;
		padding: 0 12px;
		border: 1px solid var(--text-1);
		border-radius: 0;
		background: var(--surface-page);
		font: 400 15px var(--font-mono);
		color: var(--text-1);
	}
	.ways {
		display: flex;
		border: 1px solid var(--line-1);
	}
	.ways button {
		flex: 1;
		height: 40px;
		border: 0;
		background: none;
		color: var(--text-2);
		font: 500 12px var(--font-mono);
		letter-spacing: 0.04em;
		cursor: pointer;
	}
	.ways button[aria-selected='true'] {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.acts {
		display: flex;
		gap: 8px;
	}
	.acts button {
		min-height: var(--hit-min);
		padding: 0 16px;
		border: var(--hairline);
		background: var(--surface-page);
		color: var(--text-1);
		font: 500 13px var(--font-mono);
		text-transform: uppercase;
		cursor: pointer;
	}
	.acts button.go {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.add {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 16px var(--pad);
		border-bottom: var(--hairline);
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-1);
		text-decoration: none;
	}
	.dim {
		color: var(--text-2);
		text-align: right;
	}
	.rm {
		padding: var(--pad);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.k {
		font: 500 12px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.h {
		font: 500 20px/1.3 var(--font-sans);
	}
	.opt {
		display: flex;
		gap: 10px;
		padding: 10px;
		border: var(--hairline);
		cursor: pointer;
	}
	.opt > span {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.t {
		font: 500 13px var(--font-mono);
		letter-spacing: 0.04em;
	}
	.p {
		color: var(--text-2);
		font: 400 14px/1.45 var(--font-sans);
	}
	.acts:has(.go) {
		justify-content: flex-end;
	}
</style>
