<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { registerBack } from '$lib/focus';
	import Sheet from '$lib/components/chrome/Sheet.svelte';
	import { topics } from '$lib/help/topics';
	import {
		DEVICE_KEYS,
		VALUES,
		deviceChanged,
		valueDef,
		type Json,
		type ValueId
	} from '$lib/settings/catalog';
	import { deviceValues } from '$lib/settings/stamped';
	import { readLocal } from '$lib/settings/local';
	import { m } from '$lib/paraglide/messages';
	import { num, upper } from '$lib/i18n/format';
	import { getLocale } from '$lib/paraglide/runtime';
	import { pageOrigin, withInUse } from './servers-in-use';
	import { hasBridge, onPush, send } from '$lib/app/bridge';
	import {
		forgetServer,
		isTablet,
		localFree,
		localMeta,
		localSpace,
		parseServers,
		readServers,
		serversLine as lineOf,
		shownOf,
		type AppServer
	} from '$lib/app/servers';
	import { tv } from '$lib/device.svelte';
	import ReminderRow from '$lib/components/library-file/ReminderRow.svelte';
	import type { Reminder } from '$lib/library-file/reminder';

	/**
	 * MORE (doc/SETTINGS.md, "Getting there"): the desktop sidebar's foot as a
	 * sheet, so the tablet's and phone's bar grows by one cell, not four.
	 */
	let {
		open,
		onclose,
		queued,
		start = null,
		lastImport = null,
		initial = 'more',
		onselect = null,
		reminder = null
	}: {
		open: boolean;
		/**
		 * What the sheet opens on: MORE's rows, or SERVERS straight away (the
		 * library bar's server cell, where OK opens SERVERS). Read when it opens.
		 */
		initial?: 'more' | 'servers';
		onclose: () => void;
		queued: number | null;
		/** GET STARTED's count, while it isn't finished: its row comes first (doc/ONBOARDING.md). */
		start?: { done: number; total: number } | null;
		/** When the last backup came in: IMPORT LOG's row says LAST 2 NOV. */
		lastImport?: number | null;
		/**
		 * SELECT, where the library's bar has no room for it: a phone under
		 * 420 px with the server cell (doc/ANDROID.md, "The bar's server
		 * cell"). Null draws no row; the row shows only under 420 px, where
		 * the bar hides its own SELECT.
		 */
		onselect?: (() => void) | null;
		/** The reminder to save the library, where it can be lost: MORE's first row (doc/LIBRARY-FILE.md). */
		reminder?: Reminder | null;
	} = $props();

	/** 2 NOV, in the device's language. */
	const day = (at: number) => {
		const d = new Date(at);
		const month = d.toLocaleDateString(getLocale(), { month: 'short' }).replace(/\.$/, '');
		// Day first, as the design writes it, whatever order the language prefers.
		return upper(`${d.getDate()} ${month}`);
	};

	// ---- SERVERS (doc/ANDROID.md, "Servers") ----
	/*
	 * The Android app's list of servers, read from its bridge (PairingBridge.kt):
	 * MORE's last row, SERVERS, a server's options and FORGET, all inside
	 * this one sheet, which on a TV is the 420 px panel the
	 * design draws them in. A page without the bridge (a computer, a browser)
	 * never draws any of it, and nothing is drawn until the
	 * bridge has answered, so the first paint cannot flash a row. Every call
	 * goes through the app's client (src/lib/app/bridge.ts), which answers
	 * later on the message transport: the list read on mount is what an
	 * opening draws at once, and each opening reads it again behind that.
	 *
	 * On the phone and tablet app the list has LOCAL first, THIS PHONE
	 * (src/lib/app/servers.ts; doc/ANDROID.md, "This phone's own library"):
	 * never probed, its row saying what it holds, its options its own, and no
	 * FORGET.
	 */
	type Server = AppServer;
	/** THIS PHONE or THIS TABLET, by the screen's short side, read once: it does not turn with the screen. */
	const tablet = isTablet();
	/** Null: no bridge, or not asked yet. */
	let servers = $state<Server[] | null>(null);
	type View = 'more' | 'servers' | 'options' | 'forget';
	let view = $state<View>('more');
	/** The server the options and FORGET are about. */
	let chosen = $state<Server | null>(null);
	/** What each probe said: CHECKING until it answers. */
	let answers = $state<Record<string, 'checking' | 'ok' | 'no'>>({});
	/**
	 * Opened on SERVERS by the bar's cell: BACK from the list then closes the
	 * sheet, and focus goes back to the cell, rather than climbing to MORE's
	 * rows nobody asked for (TV-Servers' calls, "BACK").
	 */
	let direct = $state(false);
	/** FORGET is not pressable for its first 0.6 s, so a held OK can't fall through. */
	let armed = $state(false);

	/** The list, or null with no bridge, an APK with no list, or no answer in time. */
	async function read(): Promise<Server[] | null> {
		const answer = await readServers();
		if (answer === null) return null;
		const list = parseServers(answer);
		// In use is this page's own server, not the bridge's newest opened,
		// which right after a switch is the one just left (servers-in-use.ts).
		// An answer that is not a list of servers is read as none.
		return list ? withInUse(list, pageOrigin()) : [];
	}

	/**
	 * The newest question wins, as the library's `refreshTvServers` does: a
	 * read counts only while it is the last one asked, the sheet is in the
	 * same opening, and the view is the one it was asked from. Anything else
	 * is an answer to a question nobody is asking any more, and is dropped.
	 */
	let serverRead = 0;
	/** Bumped on every open and close, so an answer knows which opening it was for. */
	let opening = 0;
	let alive = true;
	async function refresh(): Promise<Server[] | null | undefined> {
		const at = ++serverRead;
		const was = { opening, view };
		const list = await read();
		if (!alive || at !== serverRead || was.opening !== opening || was.view !== view)
			return undefined;
		// A list in hand is not taken away by a read that got no answer: rows
		// that are drawn stay drawn. With none, null is the truth (no bridge).
		if (list === null && servers) return undefined;
		servers = list;
		return list;
	}

	onMount(() => {
		void refresh();
		return () => {
			alive = false;
			offProbe?.();
		};
	});

	/** SERIES TO LINK's count, from the layout: its row shows while there are any. */
	const toLink = $derived(Number(page.data.toLink ?? 0));
	/** HIGHLIGHTS' count, from the layout: its row shows while there are any. */
	const highlights = $derived(Number(page.data.highlights ?? 0));

	// `read` has already set `inUse` on the page's own server (withInUse); the
	// row's line names it (serversLine, src/lib/app/servers.ts).
	/**
	 * Where SERVERS' mark lands: the first one not in use, the one most likely
	 * come for; with only one server, + ADD A SERVER. Said in the markup too
	 * (`data-focus-start`), because a sheet opened on SERVERS starts its scope
	 * a frame after it opens (focusScope), after `land` has run.
	 */
	const arrival = $derived(servers?.find((s) => !s.inUse)?.origin ?? null);
	const serversLine = $derived(servers ? lineOf(servers, tablet) : '');

	/** Focus a thing in the pane once it is drawn: each view says where the mark lands. */
	async function land(selector: string) {
		await tick();
		// The document, not the pane: MORE's own rows are not in it.
		const el = document.querySelector<HTMLElement>(`[role="dialog"] ${selector}`);
		el?.focus();
	}

	/** The probes' answers, heard while this sheet is mounted (a push, not a reply). */
	let offProbe: (() => void) | undefined;
	/**
	 * Probe every row that has no answer yet: all of them as SERVERS opens,
	 * and a row a later read added. The answers come as pushes, each landing
	 * on its own row whatever order they arrive in.
	 */
	function probeAll(fresh: boolean) {
		if (!servers || !hasBridge()) return;
		const next: Record<string, 'checking' | 'ok' | 'no'> = fresh ? {} : { ...answers };
		// LOCAL is never probed: it is in the app, and its row says what it holds instead.
		const asking = servers.filter((s) => !s.local && (fresh || !(s.origin in next)));
		for (const s of asking) next[s.origin] = 'checking';
		answers = next;
		offProbe ??= onPush('probe', ({ origin, ok }) => {
			if (origin in answers) answers = { ...answers, [origin]: ok ? 'ok' : 'no' };
		});
		for (const s of asking) send('probe', s.origin);
	}

	/** SERVERS drawn from [list], the mark on the first one not in use, else + ADD A SERVER. */
	function showServers(list: Server[]) {
		view = 'servers';
		probeAll(true);
		const other = list.find((s) => !s.inUse);
		void land(other ? `[data-server="${CSS.escape(other.origin)}"]` : '[data-server-add]');
	}

	/**
	 * SERVERS. The list read last is drawn at once, so the sheet's first paint
	 * is already SERVERS and the mark lands where it always did; it is read
	 * again behind it (RENAME and FORGET happen on the app's own screens) and
	 * the rows follow the answer. With nothing read yet, the sheet waits for
	 * the answer, and opens SERVERS only if it is still the opening and the
	 * view that asked. True when SERVERS opened.
	 */
	async function openServers(): Promise<boolean> {
		if (servers) {
			showServers(servers);
			const list = await refresh();
			if (list && view === 'servers') probeAll(false);
			return true;
		}
		const list = await refresh();
		// No bridge (or an APK with no list, or no answer): there is no SERVERS to open.
		if (!list || !open) return false;
		showServers(list);
		return true;
	}

	/** FREE SPACE →: ON THIS PHONE, on the screen in use (every edition has the route). */
	async function freeSpace() {
		onclose();
		await goto(resolve('/settings/phone'));
	}

	function choose(s: Server) {
		if (s.inUse) {
			onclose();
			return;
		}
		send('open', s.origin);
	}

	function options(s: Server) {
		chosen = s;
		view = 'options';
		void land('[data-act="open"]');
	}

	let armTimer: ReturnType<typeof setTimeout> | undefined;
	function confirmForget() {
		view = 'forget';
		armed = false;
		clearTimeout(armTimer);
		armTimer = setTimeout(() => (armed = true), 600);
		void land('[data-act="keep"]');
	}

	/** A FORGET is out: a second one is never sent while it is (see `forget`). */
	let forgetting = false;
	async function forget() {
		const s = chosen;
		if (!armed || forgetting || !s || !hasBridge()) return;
		// Disarmed before the call: a second press of the same FORGET (a double
		// tap, a second OK) before the next server's page commits would come
		// from a page this one has just made unknown. `forgetting` holds while
		// the answer is out, since BACK and FORGET again would re-arm it.
		armed = false;
		forgetting = true;
		const was = { opening, view };
		const answer = parseServers(await forgetServer(s.origin));
		forgetting = false;
		const here = alive && open && was.opening === opening && view === was.view;
		if (!answer) {
			// Refused (the bridge answers ""), or no answer: nothing was
			// forgotten, so nothing changes, and FORGET can be pressed again
			// if it is still the question on screen.
			if (here) armed = true;
			return;
		}
		// The forget happened, whatever the sheet did meanwhile: the list is
		// the app's answer, and where the device goes next follows from it, in
		// this order (FORGET, then `open` or `welcome`, which the app still
		// answers from this page now that its server is unknown).
		const left = withInUse(answer, pageOrigin());
		servers = left;
		serverRead++;
		if (left.length === 0) {
			// The last one: the welcome screen, as a TV that never paired.
			send('welcome');
			return;
		}
		if (s.inUse) {
			// The one in use: the next that answers, else the next by when it
			// was last opened, whose nothing-answers screen then offers the rest.
			// LOCAL always answers, and is first: a phone forgetting the
			// computer it was in goes to its own library.
			const next = left.find((x) => x.local || answers[x.origin] === 'ok') ?? left[0];
			send('open', next.origin);
			return;
		}
		if (!here) return;
		chosen = null;
		view = 'servers';
		const other = left.find((x) => !x.inUse);
		void land(other ? `[data-server="${CSS.escape(other.origin)}"]` : '[data-server-add]');
	}

	/** BACK climbs the views before it closes the sheet: FORGET, options, the list, MORE. */
	function backStep(): boolean {
		if (!open || view === 'more') return false;
		if (view === 'forget') {
			view = 'options';
			void land('[data-act="forget"]');
		} else if (view === 'options') {
			const at = chosen;
			view = 'servers';
			void land(at ? `[data-server="${CSS.escape(at.origin)}"]` : '[data-server-add]');
		} else if (direct) {
			// The sheet's own Escape closes it, and its scope gives focus back to the cell.
			return false;
		} else {
			view = 'more';
			void land('[data-more-servers]');
		}
		return true;
	}
	onMount(() => registerBack(backStep));

	// A sheet that closes opens again on MORE (or on SERVERS, when its opener
	// asks), not where it was left. `pre`, so the first paint is already the
	// view asked for.
	$effect.pre(() => {
		if (!open) {
			opening++;
			view = 'more';
			chosen = null;
			direct = false;
			return;
		}
		untrack(() => {
			opening++;
			// Read on every opening: the app can rename or forget one between two
			// (RENAME is its own screen), and the row's line names the one in use.
			if (initial === 'servers' && view === 'more') {
				// `direct` is said at once when the list is in hand, so BACK
				// from SERVERS closes the sheet from its first paint.
				direct = !!servers;
				const at = opening;
				void openServers().then((opened) => {
					if (at === opening) direct = opened;
				});
			} else void refresh();
		});
	});

	/** OPENED: TODAY, YESTERDAY, 3 DAYS AGO; NEVER for one added and not opened. */
	function openedAgo(at: number): string {
		if (!at) return m.tv_servers_opened_never();
		const days = Math.max(0, Math.floor((Date.now() - at) / 86_400_000));
		if (days === 0) return m.tv_servers_opened_today();
		if (days === 1) return m.tv_servers_opened_yesterday();
		return m.tv_servers_opened_days({ count: days, n: num(days) });
	}
	const hostOf = (origin: string) => origin.replace(/^https?:\/\//i, '');

	/**
	 * RESCAN (doc/LIBRARY.md, "RESCAN asks first"): the desktop sidebar's
	 * form is the one way in, and this row only presses it. MORE closes first,
	 * so the question is the only sheet open (two sheets would both take one
	 * Escape) and focus is back on the bar's MORE cell when the question opens:
	 * that cell is where CANCEL then returns it. The form is in the layout on
	 * every device, drawn only on the desktop, and its own handler decides:
	 * the question, CANCEL focused, or joining a scan already running.
	 */
	async function rescan() {
		onclose();
		await tick();
		document.querySelector<HTMLFormElement>('form[data-rescan]')?.requestSubmit();
	}

	let changed = $state(0);
	onMount(() => {
		const store = Object.fromEntries(
			DEVICE_KEYS.flatMap((k) => {
				const v = readLocal<Json | undefined>(k, undefined);
				return v === undefined ? [] : [[k, v]];
			})
		);
		const ids = (Object.keys(VALUES) as ValueId[]).filter((id) => valueDef(id).where === 'device');
		changed = deviceChanged(deviceValues(ids, store));
	});
</script>

<Sheet {open} {onclose} label={m.more_label()}>
	{#if view === 'more'}
		<div class="head sheet-head">
			<div class="title">{m.more_title()}</div>
			<button
				type="button"
				class="x"
				aria-label={m.chrome_close()}
				data-focus-mark="in"
				onclick={onclose}>✕</button
			>
		</div>
		{#if reminder}<ReminderRow {reminder} sheet />{/if}
		{#if onselect}
			<button
				type="button"
				class="row select-row"
				data-focus-mark="in"
				data-more-select
				onclick={onselect}><span>SELECT</span><span class="n"></span></button
			>
		{/if}
		{#if start}
			<a class="row start" data-focus-mark="in" href={resolve('/start')}
				><span>{m.name_get_started()}</span><span class="n">{start.done} / {start.total} →</span></a
			>
		{/if}
		{#if toLink > 0}
			<!-- The links review, as in the desktop's sidebar. -->
			<a class="row" data-focus-mark="in" href={resolve('/links')}
				><span>{m.name_to_link()} →</span><span class="n">{num(toLink)}</span></a
			>
		{/if}
		<a class="row" data-focus-mark="in" href={resolve('/history')}
			><span>{m.name_history()} →</span><span class="n"></span></a
		>
		{#if highlights > 0}
			<!-- HIGHLIGHTS after HISTORY: as in the sidebar, absent at zero. -->
			<a class="row" data-focus-mark="in" href={resolve('/highlights')}
				><span>{m.name_highlights()} →</span><span class="n">{num(highlights)}</span></a
			>
		{/if}
		<!-- Three groups, as the sidebar's foot: where to go, the library's
		     upkeep, the app. An ink rule closes the first two. -->
		<a class="row group-end" data-focus-mark="in" href={resolve('/downloads')}
			><span>{m.name_downloads()} →</span><span class="n"
				>{queued ? m.more_queued({ n: num(queued) }) : ''}</span
			></a
		>
		<!-- RESCAN: the sidebar's own form, asked through the same question, beside
		     IMPORT LOG as in the sidebar. No arrow: it asks, it does not go anywhere. -->
		<button type="button" class="row" data-focus-mark="in" data-more-rescan onclick={rescan}
			><span>{m.nav_rescan()}</span><span class="n"></span></button
		>
		<!-- IMPORT LOG: live, with when the last import came in. -->
		<a class="row group-end" data-focus-mark="in" href={resolve('/import/log')}
			><span>{m.name_import_log()} →</span><span class="n"
				>{lastImport ? m.more_import_last({ date: day(lastImport) }) : ''}</span
			></a
		>
		<!-- HELP, then SETTINGS last, as in the sidebar; HELP counts its topics (doc/HELP.md). -->
		<a class="row" data-focus-mark="in" href={resolve('/help')}
			><span>{m.name_help()} →</span><span class="n"
				>{m.more_topics({ count: topics().length, n: num(topics().length) })}</span
			></a
		>
		<a class="row" data-focus-mark="in" href={resolve('/settings')}
			><span>{m.name_settings()} →</span><span class="n"
				>{changed ? m.more_changed({ count: changed, n: num(changed) }) : ''}</span
			></a
		>
		{#if servers}
			<!-- The TV app's last row, the only way to a second server. -->
			<button
				type="button"
				class="row"
				data-focus-mark="in"
				data-more-servers
				onclick={() => void openServers()}
				><span>{m.tv_servers_title()} →</span><span class="n">{serversLine}</span></button
			>
		{/if}
		<div class="foot"></div>
	{:else}
		<div class="pane">
			{#if view === 'servers' && servers}
				<!-- SERVERS -->
				<div class="p-head"><b>{m.tv_servers_title()}</b><span>{num(servers.length)}</span></div>
				{#each servers as s (s.origin)}
					{@const a = s.local ? 'local' : (answers[s.origin] ?? 'checking')}
					<button
						type="button"
						class="srv"
						data-focus-mark="in"
						data-focus-start={s.origin === arrival ? '' : undefined}
						data-server={s.origin}
						onclick={() => choose(s)}
						oncontextmenu={(e) => {
							e.preventDefault();
							options(s);
						}}
					>
						<!-- LOCAL (THIS PHONE) has no probe: ✓ in use, else nothing, and
						     what it holds where a computer has its address. -->
						<div class="g" class:acc={s.inUse} class:t2={!s.inUse && a !== 'ok'}>
							{s.inUse ? '✓' : a === 'ok' ? '●' : a === 'no' ? '○' : ''}
						</div>
						<div class="b">
							<div class="n">
								<span>{shownOf(s, tablet)}</span><span class="st" class:acc={s.inUse}
									>{s.inUse
										? m.tv_servers_in_use()
										: a === 'local'
											? ''
											: a === 'ok'
												? m.tv_servers_answers()
												: a === 'no'
													? m.tv_servers_no_answer()
													: m.tv_servers_checking()}</span
								>
							</div>
							<div class="meta">{s.local ? localMeta(s) : hostOf(s.origin)}</div>
						</div>
					</button>
				{/each}
				<button
					type="button"
					class="srv add"
					data-focus-mark="in"
					data-focus-start={arrival === null ? '' : undefined}
					data-server-add
					onclick={() => send('addServer')}
					><div class="g">+</div>
					<div class="b">{m.tv_servers_add()}</div></button
				>
				{#if tv.current}
					<div class="p-foot hints">
						<span><span class="key">OK</span>{m.tv_servers_hint_open()}</span>
						<span><span class="key">MENU</span>{m.tv_servers_hint_options()}</span>
						<span><span class="key">BACK</span>{m.tv_servers_hint_close()}</span>
					</div>
				{:else}
					<!-- A touch screen has no keys to name: a tap opens, a hold is the options. -->
					<div class="p-foot hints touch">{m.servers_hint_touch()}</div>
				{/if}
			{:else if view === 'options' && chosen?.local}
				<!-- LOCAL's options: what it holds, not whether it answers, and no FORGET. -->
				{@const here = chosen}
				<div class="p-head">
					<b>{upper(shownOf(here, tablet))}</b><span>{m.tv_servers_options()}</span>
				</div>
				<div class="p-row">
					<div class="k">{m.local_where()}</div>
					<div class="v">{tablet ? m.local_on_tablet() : m.local_on_phone()}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.tv_servers_its_name()}</div>
					<div class="v">{here.tvName.trim() || m.local_not_renamed()}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.local_its_own()}</div>
					<div class="v">{localMeta(here)}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.local_space()}</div>
					<div class="v">{localSpace(here)}</div>
				</div>
				{#if localFree(here, tablet)}
					<div class="meta wrap p-note" data-free>{localFree(here, tablet)}</div>
				{/if}
				<button
					type="button"
					class="p-act first"
					data-focus-mark="in"
					data-act="open"
					onclick={() => choose(here)}>{m.tv_servers_open()} <span>→</span></button
				>
				<button
					type="button"
					class="p-act"
					data-focus-mark="in"
					data-act="rename"
					onclick={() => send('renameServer', here.origin)}>{m.tv_servers_rename()}</button
				>
				<!-- FREE SPACE is ON THIS PHONE: what the app keeps of every computer's
				     series, and where it is removed (doc/OFFLINE.md, "Kept on the phone"). -->
				<button type="button" class="p-act" data-focus-mark="in" data-act="free" onclick={freeSpace}
					>{m.local_free_space()} <span>→</span></button
				>
				<div class="meta wrap p-note" data-no-forget>
					{tablet ? m.local_no_forget_tablet() : m.local_no_forget_phone()}
				</div>
				{#if tv.current}
					<div class="p-foot hints">
						<span><span class="key">BACK</span>{m.tv_servers_hint_list()}</span>
					</div>
				{/if}
			{:else if view === 'options' && chosen}
				{@const a = answers[chosen.origin] ?? 'checking'}
				<!-- A server's options -->
				<div class="p-head"><b>{upper(chosen.shown)}</b><span>{m.tv_servers_options()}</span></div>
				<div class="p-row">
					<div class="k">{m.tv_servers_address()}</div>
					<div class="v addr">{hostOf(chosen.origin)}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.tv_servers_its_name()}</div>
					<div class="v">{chosen.name || m.tv_servers_unnamed()}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.tv_servers_opened()}</div>
					<div class="v">{openedAgo(chosen.opened)}</div>
				</div>
				<div class="p-row">
					<div class="k">{m.tv_servers_now()}</div>
					<div class="v">
						{a === 'ok'
							? `● ${m.tv_servers_answers()}`
							: a === 'no'
								? `○ ${m.tv_servers_no_answer()}`
								: m.tv_servers_checking()}
					</div>
				</div>
				<button
					type="button"
					class="p-act first"
					data-focus-mark="in"
					data-act="open"
					onclick={() => chosen && choose(chosen)}>{m.tv_servers_open()} <span>→</span></button
				>
				<button
					type="button"
					class="p-act"
					data-focus-mark="in"
					data-act="rename"
					onclick={() => chosen && send('renameServer', chosen.origin)}
					>{m.tv_servers_rename()}</button
				>
				<button
					type="button"
					class="p-act"
					data-focus-mark="in"
					data-act="forget"
					onclick={confirmForget}>{m.tv_servers_forget()}</button
				>
				<div class="p-foot hints">
					<span><span class="key">BACK</span>{m.tv_servers_hint_list()}</span>
				</div>
			{:else if view === 'forget' && chosen}
				<!-- FORGET -->
				<div class="p-head">
					<b>{m.tv_servers_forget_title({ name: upper(chosen.shown) })}</b><span></span>
				</div>
				<div class="prose">
					<p>{m.tv_servers_forget_prose({ address: hostOf(chosen.origin) })}</p>
					<div class="meta wrap">{m.tv_servers_forget_devices()}</div>
				</div>
				<button
					type="button"
					class="p-act first"
					data-focus-mark="in"
					data-act="keep"
					onclick={() => armed && backStep()}>{m.tv_servers_keep()}</button
				>
				<button
					type="button"
					class="p-act"
					data-focus-mark="in"
					data-act="confirm"
					disabled={!armed}
					onclick={forget}>{m.tv_servers_forget_name({ name: upper(chosen.shown) })}</button
				>
				<div class="p-foot hints">
					<span
						><span class="key">↓</span><span class="key">OK</span
						>{m.tv_servers_hint_forgets()}</span
					>
					<span><span class="key">BACK</span>{m.tv_servers_hint_keeps()}</span>
				</div>
			{/if}
		</div>
	{/if}
</Sheet>

<style>
	.head {
		display: flex;
		align-items: stretch;
		height: 56px;
		border-bottom: var(--hairline);
	}
	.title {
		flex: 1;
		display: flex;
		align-items: center;
		padding: 0 var(--pad);
		font: 500 13px var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.x {
		width: 56px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 0;
		border-left: var(--hairline);
		background: none;
		color: var(--text-1);
		font: 500 18px var(--font-mono);
		cursor: pointer;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-height: 64px;
		padding: 0 var(--pad);
		border-bottom: var(--hairline);
		color: var(--text-1);
		text-decoration: none;
		font: 500 15px var(--font-mono);
	}
	.row.group-end {
		border-bottom: var(--rule-strong);
	}
	.row.start .n {
		color: var(--accent);
		font-weight: 500;
	}
	.n {
		font-weight: 400;
		color: var(--text-2);
	}
	.foot {
		height: 16px;
	}
	button.row {
		width: 100%;
		border: 0;
		border-bottom: var(--hairline);
		background: none;
		text-align: left;
		cursor: pointer;
	}
	/* SELECT's row stands in for the bar's cell only where the bar hides it. */
	.row.select-row {
		display: none;
	}
	@media (max-width: 419px) {
		.row.select-row {
			display: flex;
		}
	}

	/*
	 * SERVERS, its options and FORGET: the design's panel at its
	 * own measurements (tv.css's .p-head, .p-row, .p-act, .srv and .hints),
	 * transcribed rather than rounded: the colours are the tokens, the lengths
	 * are hand-set and pinned by tests/tv-servers.e2e.ts.
	 */
	.pane {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.p-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: 56px;
		padding: 0 22px;
		border-bottom: var(--hairline);
		font: 500 15px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
		flex-shrink: 0;
	}
	.p-head b {
		font-weight: 500;
		color: var(--text-1);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.srv {
		display: flex;
		align-items: stretch;
		width: 100%;
		min-height: 72px;
		padding: 0;
		border: 0;
		border-bottom: var(--hairline);
		background: none;
		color: var(--text-1);
		text-align: left;
		font: inherit;
		cursor: pointer;
		flex-shrink: 0;
	}
	.srv > .g {
		width: 56px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-right: var(--hairline);
		font: 500 18px var(--font-mono);
	}
	.srv > .b {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		padding: 0 18px;
	}
	.srv .n {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
	}
	.srv .n > span:first-child {
		font: 500 20px/1.3 var(--font-sans);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}
	.srv .st {
		font: 500 14px/1 var(--font-mono);
		letter-spacing: 0.04em;
		white-space: nowrap;
		flex-shrink: 0;
		color: var(--text-2);
	}
	.srv .meta,
	.meta {
		font: 400 15px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.srv.add > .b {
		font: 500 17px/1.2 var(--font-mono);
		letter-spacing: 0.02em;
	}
	.srv .st.acc,
	.g.acc {
		color: var(--accent);
	}
	.g.t2 {
		color: var(--text-2);
	}
	.p-row {
		display: flex;
		align-items: stretch;
		min-height: 56px;
		border-bottom: var(--hairline);
		flex-shrink: 0;
	}
	.p-row > .k {
		width: 116px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding-left: 22px;
		border-right: var(--hairline);
		font: 500 15px/1.2 var(--font-mono);
		letter-spacing: 0.06em;
		color: var(--text-2);
	}
	.p-row > .v {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 0 18px;
		font: 500 17px/1.2 var(--font-mono);
		white-space: nowrap;
		overflow: hidden;
	}
	.p-row > .v.addr {
		font: 400 15px/1.3 var(--font-mono);
		color: var(--text-1);
	}
	.p-act {
		display: flex;
		align-items: center;
		justify-content: space-between;
		width: 100%;
		min-height: 56px;
		padding: 0 22px;
		border: 0;
		border-bottom: var(--hairline);
		background: none;
		color: var(--text-1);
		text-align: left;
		font: 500 17px/1.2 var(--font-mono);
		letter-spacing: 0.02em;
		cursor: pointer;
		flex-shrink: 0;
	}
	.p-act:disabled {
		cursor: default;
	}
	/* A line under a row or an action: SPACE's free bytes, LOCAL's missing FORGET. */
	.p-note {
		padding: 12px 22px 0;
	}
	.hints.touch {
		padding-bottom: 14px;
	}
	.p-row + .p-act.first {
		margin-top: 20px;
	}
	.p-act.first {
		border-top: var(--hairline);
	}
	.prose {
		padding: 20px 22px 22px;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.prose p {
		margin: 0;
		font: 400 18px/1.5 var(--font-sans);
		color: var(--text-prose);
	}
	.meta.wrap {
		white-space: normal;
		line-height: 1.5;
	}
	.p-foot {
		margin-top: auto;
		padding: 14px 22px 0;
	}
	.hints {
		display: flex;
		flex-wrap: wrap;
		gap: 10px 22px;
		font: 400 15px/1.3 var(--font-mono);
		color: var(--text-2);
		white-space: nowrap;
	}
	.key {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 26px;
		height: 24px;
		padding: 0 6px;
		margin-right: 8px;
		border: 1px solid var(--line-2);
		color: var(--text-1);
		font: 500 13px/1 var(--font-mono);
	}
</style>
