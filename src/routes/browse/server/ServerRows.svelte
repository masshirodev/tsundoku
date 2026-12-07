<script lang="ts">
	import { resolve } from '$app/paths';
	import { num } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { ServerRow } from '$lib/server/opds/views';

	/**
	 * BROWSE's 01 — YOUR SERVERS (doc/OPDS.md, "Where a server sits"; the
	 * board Browse-Desktop): each server a row like a source's, OPDS where a
	 * source has its icon, and + ADD A SERVER as the last row. Drawn even with
	 * none, so the way to add one is always here.
	 */
	let { servers }: { servers: ServerRow[] } = $props();
	const meta = (s: ServerRow) =>
		[
			'OPDS',
			s.where,
			s.ownNetwork ? m.opds_own_network() : null,
			s.failedAt !== null && (s.answeredAt === null || s.failedAt > s.answeredAt)
				? m.opds_not_answering()
				: null,
			s.seriesHere ? m.opds_series_here({ count: s.seriesHere, n: num(s.seriesHere) }) : null
		]
			.filter(Boolean)
			.join(' · ');
</script>

<div class="label first" id="servers">
	<span>01 — {m.opds_your_servers()}</span>
	<span>{servers.length ? `${num(servers.length)} · ${m.opds_read_from_server()}` : ''}</span>
</div>
<div class="rows servers">
	{#each servers as s (s.id)}
		<a
			class="row"
			href={resolve('/browse/server/[id]', { id: String(s.id) })}
			data-server-row={s.id}
		>
			<span class="main">
				<span class="icon" aria-hidden="true">OPDS</span>
				<span class="text">
					<span class="t">{s.name}</span>
					<span class="m">{meta(s)}</span>
				</span>
			</span>
			<span class="go" aria-hidden="true">→</span>
		</a>
	{/each}
	<a class="row add" href={resolve('/browse/server/add')}>
		<span class="main">
			<span class="icon plus" aria-hidden="true">+</span>
			<span class="text">
				<span class="t">{m.opds_add_a_server()}</span>
				<span class="m">{m.opds_kinds()}</span>
			</span>
		</span>
		<span class="go" aria-hidden="true">→</span>
	</a>
</div>

<style>
	/* BROWSE's own label and SourceRow's row, for a server: the same measures. */
	.label {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 24px var(--pad) 12px;
		font: 500 13px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.label.first {
		padding-top: 18px;
	}
	.rows {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		border-top: var(--hairline);
	}
	.row {
		display: flex;
		align-items: stretch;
		min-height: 64px;
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
	}
	.row:active {
		background: var(--surface-inverse);
		color: var(--text-inverse);
	}
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 10px var(--pad);
	}
	.icon {
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--line-2);
		font: 500 10px var(--font-mono);
		letter-spacing: 0.04em;
		color: var(--text-2);
	}
	.plus {
		border-style: dashed;
		font-size: 18px;
		color: var(--text-1);
	}
	.text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.t,
	.m {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.t {
		font: 500 16px/1.3 var(--font-sans);
	}
	.m {
		font: 400 13px/1.3 var(--font-mono);
		color: var(--text-2);
	}
	.row:active .m {
		color: inherit;
	}
	.add .t {
		font: 500 14px/1.3 var(--font-mono);
		letter-spacing: 0.04em;
	}
	.go {
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: 500 14px var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
	}
</style>
