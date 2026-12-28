<script lang="ts">
	import { resolve } from '$app/paths';
	import { num, upper } from '$lib/i18n/format';
	import { m } from '$lib/paraglide/messages';
	import type { LeftRow } from '$lib/server/library-file/opened';
	import { line } from './words';

	/**
	 * LEFT TO DO HERE (boards C6, P3): what a library file needs of this
	 * tsundoku. Whether a row is done is asked of the library each time this is
	 * drawn, so one done anywhere else is ticked here.
	 */
	let {
		rows,
		installing = null,
		oninstall
	}: {
		rows: LeftRow[];
		/** Packages being installed, and what became of those that did not (`Installing.said`). */
		installing?: { busy: boolean; failed: number; said: string } | null;
		oninstall: (pkgs: string[]) => void;
	} = $props();

	type Words = { a: string; b: string; act?: { label: string; href: string } };
	const from = 'from=settings';
	function words(r: LeftRow): Words {
		switch (r.what) {
			case 'repositories':
				return {
					a: m.open_left_repositories({ names: r.names.join(', ') }),
					b: r.done ? m.open_left_repositories_meta() : m.open_left_repositories_gone(),
					act: { label: m.open_left_extensions_go(), href: '/browse/extensions?tab=repos' }
				};
			case 'settings':
				return {
					a: m.open_left_settings(),
					b: m.open_left_settings_meta({ count: r.n, n: num(r.n) })
				};
			case 'extensions': {
				const names = upper(r.names.slice(0, 6).join(', ')) + (r.names.length > 6 ? ', …' : '');
				if (r.done) return { a: m.open_left_extensions_done(), b: names };
				const n = r.names.length;
				return {
					a: m.open_left_extensions({ count: n, n: num(n) }),
					b: line(
						names,
						m.open_left_extensions_meta({ count: r.series, n: num(r.series) }),
						r.unread ? m.open_left_unread() : r.install.length === 0 && m.open_found_nowhere()
					),
					act: {
						label: r.unread ? m.open_left_extensions_go() : m.open_left_repository_go(),
						href: '/browse/extensions?tab=repos'
					}
				};
			}
			case 'tracker':
				return {
					a: m.open_left_tracker({ name: r.name }),
					b: m.open_left_tracker_meta(),
					act: { label: m.open_left_tracker_go(), href: '/settings#s-catalogues' }
				};
			case 'server':
				return {
					a: m.open_left_server({ name: r.name }),
					b: m.open_left_server_meta({ count: r.series, n: num(r.series) }),
					// An address out of a file is anybody's text: the form it lands in
					// checks it as one typed.
					act: {
						label: m.open_left_server_go(),
						href: `/browse/server/add?${from}&address=${encodeURIComponent(r.address)}`
					}
				};
			case 'folder':
				return {
					a: m.open_left_folder({ name: r.name }),
					b: m.open_left_folder_meta({ count: r.series, n: num(r.series) }),
					act: { label: m.open_left_folder_go(), href: '/settings#s-library' }
				};
			case 'computer':
				return r.path !== null
					? {
							a: m.open_left_computer_self(),
							b: m.open_left_computer_self_meta({
								count: r.series,
								n: num(r.series),
								path: `${r.path}/Library`
							})
						}
					: {
							a: m.open_left_computer_web(),
							b: m.open_left_computer_web_meta({ count: r.series, n: num(r.series) }),
							act: { label: m.open_left_folder_go(), href: '/settings#s-library' }
						};
			default:
				return {
					a: m.open_left_cloud({ name: r.name }),
					b: m.open_left_cloud_meta({ count: r.series, n: num(r.series) }),
					act: { label: m.open_left_cloud_go(), href: '/settings#s-library' }
				};
		}
	}
	const key = (r: LeftRow) =>
		`${r.what} ${'name' in r ? r.name : ''}${'address' in r ? r.address : ''}`;
</script>

<div class="blk" data-left>
	{#each rows as r (key(r))}
		{@const w = words(r)}
		<div class="r" data-row={r.what} data-done={r.done}>
			<div class="gl" class:ok={r.done} aria-hidden="true">{r.done ? '✓' : '○'}</div>
			<div class="tx">
				<div class="a">{w.a}</div>
				<div class="b">
					{w.b}{r.what === 'extensions' && installing?.said ? ` · ${installing.said}` : ''}
				</div>
			</div>
			{#if r.done}
				<div class="cl">{m.open_step_done()}</div>
			{:else if r.what === 'extensions' && r.install.length > 0}
				<button
					type="button"
					class="ac fill"
					disabled={installing?.busy}
					onclick={() => oninstall(r.install)}
					>{installing?.busy
						? m.open_installing()
						: r.install.length > 1
							? m.open_install_all()
							: m.open_install()}</button
				>
			{:else if w.act}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- fixed app paths and a query -->
				<a class="ac" href={resolve('/') + w.act.href.slice(1)}>{w.act.label}</a>
			{/if}
		</div>
	{/each}
</div>

<style>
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
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	@media (max-width: 599px) {
		.gl {
			width: 44px;
		}
		/* The act under its row's words: SETTINGS › TRACKING → leaves them no room beside it. */
		.blk > .r {
			flex-wrap: wrap;
		}
		.blk > .r > .tx {
			flex: 1 1 calc(100% - 44px);
		}
		.blk > .r > .ac {
			flex: 1 1 100%;
			min-height: 48px;
			border-left: 0;
			border-top: var(--hairline);
		}
		.blk > .r > .cl {
			display: none;
		}
	}
</style>
